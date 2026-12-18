// IndexedDB storage: notes, folders, blobs (images, audio, PDF pages), meta.
const DB_NAME = 'inkleaf';
const DB_VERSION = 1;
let dbp = null;

function open() {
  if (dbp) return dbp;
  dbp = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('notes')) {
        const s = db.createObjectStore('notes', { keyPath: 'id' });
        s.createIndex('updated', 'updated');
      }
      if (!db.objectStoreNames.contains('folders')) db.createObjectStore('folders', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('blobs')) db.createObjectStore('blobs', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta', { keyPath: 'key' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbp;
}

function wrap(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function store(name, mode = 'readonly') {
  const db = await open();
  return db.transaction(name, mode).objectStore(name);
}

export const uid = () =>
  Date.now().toString(36) + Math.random().toString(36).slice(2, 10);

// Attachments are stored as bytes, not Blob objects: Safari refuses Blobs in IndexedDB in Private Browsing and in some
// WebKit builds ("Error preparing Blob/File data"). Records written as Blobs by earlier versions still read fine.
const unbuf = (r) => {
  if (!r || !r.buf) return r;
  const { buf, ...rest } = r;
  return { ...rest, data: new Blob([r.data], { type: r.type || '' }) };
};

export const db = {
  async all(name) { const r = await wrap((await store(name)).getAll()); return name === 'blobs' ? r.map(unbuf) : r; },
  async get(name, key) { const r = await wrap((await store(name)).get(key)); return name === 'blobs' ? unbuf(r) : r; },
  async put(name, value) {
    if (name === 'blobs' && value && value.data instanceof Blob) value = { ...value, data: await value.data.arrayBuffer(), buf: 1 };
    return wrap((await store(name, 'readwrite')).put(value));
  },
  async del(name, key) { return wrap((await store(name, 'readwrite')).delete(key)); },
  async keys(name) { return wrap((await store(name)).getAllKeys()); },
  async meta(key) { const r = await this.get('meta', key); return r ? r.value : undefined; },
  async setMeta(key, value) { return this.put('meta', { key, value }); },
  async persist() {
    try { if (navigator.storage && navigator.storage.persist) return await navigator.storage.persist(); } catch (e) {}
    return false;
  },
};

// Blob helpers. A blob record is {id, type, data: Blob} or, for locked notes, {id, type, enc:{salt,iv,ct}}.
export async function saveBlob(blob, id = uid()) {
  await db.put('blobs', { id, type: blob.type, data: blob });
  return id;
}
