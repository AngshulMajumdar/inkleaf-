// Thin wrapper around window.InkleafNative (present only inside the Android app).
import { b64 } from './crypto.js';

export const NATIVE = window.InkleafNative || null;
let seq = 1;
const waits = new Map();
window.__nativeCb = (id, status) => { const w = waits.get(id); if (w) { waits.delete(id); w(status); } };
window.__nativeDone = (id) => { const w = waits.get(id); if (w) { waits.delete(id); w(NATIVE.takeResult(String(id))); } };
const wait = () => { const id = seq++; return [id, new Promise((r) => waits.set(id, r))]; };

const ok = (r) => { if (r !== 'ok') throw new Error(String(r).replace(/^error: /, '')); };

// Save a file to Downloads/Inkleaf; mode 'save' | 'share' (opens share sheet) | 'view' (opens in another app)
export async function saveFile(blob, name, mode = 'save') {
  ok(NATIVE.start(name, blob.type || 'application/octet-stream'));
  const CH = 3 * 256 * 1024; // multiple of 3, so every chunk is standalone base64
  for (let i = 0; i < blob.size; i += CH) ok(NATIVE.chunk(b64.from(await blob.slice(i, i + CH).arrayBuffer())));
  const r = NATIVE.end(mode);
  if (r === 'noapp') throw new Error('No app on this tablet can open this file type');
  ok(r);
}

// HTTP without browser CORS limits (used for WebDAV). Falls back to fetch in a browser.
export async function http(method, url, headers = {}, body = null) {
  if (!NATIVE) {
    const res = await fetch(url, { method, headers, body });
    return { status: res.status, body: new Uint8Array(await res.arrayBuffer()) };
  }
  const [id, p] = wait();
  const bodyB64 = body ? b64.from(body instanceof Uint8Array ? body : new TextEncoder().encode(body)) : '';
  ok(NATIVE.http(String(id), method, url, JSON.stringify(headers), bodyB64));
  const r = JSON.parse(await p);
  if (r.error) throw new Error(r.error);
  return { status: r.status, body: r.body ? b64.to(r.body) : new Uint8Array(0) };
}

export const bioAvailable = () => !!(NATIVE && NATIVE.bioStatus() === 'yes');
export async function bioAuth(title) {
  const [id, p] = wait();
  ok(NATIVE.bioAuth(String(id), title));
  return (await p) === 'ok';
}
export const seal = (s) => { const r = NATIVE.seal(s); if (r.startsWith('error')) throw new Error(r); return r; };
export const unseal = (s) => { const r = NATIVE.unseal(s); return r && !r.startsWith('error') && r !== 'denied' ? r : null; };
export const pinShortcut = (id, title, pngB64) => NATIVE.pinNote(id, title, pngB64);
export function takeNote() {
  const n = NATIVE && NATIVE.takeNote();
  return n && /^[a-z0-9]{6,40}$/.test(n) ? n : null;
}
