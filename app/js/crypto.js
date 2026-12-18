// PIN-based encryption for locked notes: PBKDF2-SHA256 -> AES-GCM-256.
const enc = new TextEncoder();
const dec = new TextDecoder();
const ITER = 210000;
const CHECK = 'inkleaf-lock-ok';
const keyCache = new Map(); // salt(b64) -> CryptoKey

export const b64 = {
  from(buf) {
    const bytes = new Uint8Array(buf);
    let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(s);
  },
  to(str) {
    const bin = atob(str);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  },
};

export async function deriveKey(pin, saltB64) {
  const base = await crypto.subtle.importKey('raw', enc.encode(pin), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt: b64.to(saltB64), iterations: ITER, hash: 'SHA-256' },
    base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

export async function encryptBytes(key, saltB64, bytes) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, bytes);
  return { salt: saltB64, iv: b64.from(iv), ct: new Uint8Array(ct) };
}

export async function decryptBytes(key, rec) {
  const ct = rec.ct instanceof Uint8Array || rec.ct instanceof ArrayBuffer ? rec.ct : b64.to(rec.ct);
  return new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: b64.to(rec.iv) }, key, ct));
}

export const encryptJSON = (key, salt, obj) => encryptBytes(key, salt, enc.encode(JSON.stringify(obj)));
export const decryptJSON = async (key, rec) => JSON.parse(dec.decode(await decryptBytes(key, rec)));

// Create a new PIN record {salt, check}
export async function makeLock(pin) {
  const salt = b64.from(crypto.getRandomValues(new Uint8Array(16)));
  const key = await deriveKey(pin, salt);
  const check = await encryptBytes(key, salt, enc.encode(CHECK));
  keyCache.set(salt, key);
  return { salt, check: { iv: check.iv, ct: b64.from(check.ct) } };
}

// Returns the key if the PIN matches the lock record, otherwise null.
export async function tryPin(pin, lock) {
  try {
    const key = await deriveKey(pin, lock.salt);
    const out = dec.decode(await decryptBytes(key, { iv: lock.check.iv, ct: lock.check.ct }));
    if (out !== CHECK) return null;
    keyCache.set(lock.salt, key);
    return key;
  } catch (e) { return null; }
}

// For notes carrying a different salt (imported from another device): verify by decrypting the note itself.
export async function tryPinOnRecord(pin, rec) {
  try {
    const key = await deriveKey(pin, rec.salt);
    await decryptBytes(key, rec);
    keyCache.set(rec.salt, key);
    return key;
  } catch (e) { return null; }
}

export const cachedKey = (salt) => keyCache.get(salt) || null;
export const forgetKeys = () => keyCache.clear();
