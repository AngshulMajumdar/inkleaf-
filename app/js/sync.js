// Two-way sync with any WebDAV folder (Nextcloud, Synology, pCloud, Koofr, Yandex Disk…).
// Layout in the chosen folder (no sub-folders, so no MKCOL needed):
//   inkleaf.json     manifest: note versions, tombstones, attachment types, folders, lock record
//   n-<id>.json      one note (locked notes stay encrypted)
//   b-<id>           one attachment / image / PDF page, raw bytes (encrypted bytes for locked notes)
import { http } from './native.js';
import { b64 } from './crypto.js';

const enc = new TextEncoder(), dec = new TextDecoder();

export class Dav {
  constructor({ url, user, pass }) {
    this.base = url.trim().replace(/\/?$/, '/');
    const bytes = enc.encode(`${user}:${pass}`);
    this.auth = 'Basic ' + b64.from(bytes);
  }
  async req(method, name, body, type) {
    const h = { Authorization: this.auth };
    if (type) h['Content-Type'] = type;
    return http(method, this.base + name, h, body);
  }
  async get(name) { return this.req('GET', name); }
  async put(name, body, type = 'application/octet-stream') {
    const r = await this.req('PUT', name, body, type);
    if (r.status < 200 || r.status >= 300) throw new Error(`Upload of ${name} failed (${r.status})`);
  }
  async del(name) { try { await this.req('DELETE', name); } catch (_) {} }
}

const noteOut = (n) => (n.enc ? { ...n, enc: { ...n.enc, ct: b64.from(n.enc.ct) } } : n);
const noteIn = (n) => (n.enc && typeof n.enc.ct === 'string' ? { ...n, enc: { ...n.enc, ct: b64.to(n.enc.ct) } } : n);

/**
 * env: { dav, db, S, openId, purgeLocal(notes), onProgress(msg) }
 * returns { up, down, removed }
 */
export async function syncNow(env) {
  const { dav, db, S, openId } = env;
  const stat = { up: 0, down: 0, removed: 0 };
  const r = await dav.get('inkleaf.json');
  if (r.status === 401 || r.status === 403) throw new Error('The WebDAV server refused the login');
  if (r.status !== 200 && r.status !== 404) throw new Error(`WebDAV server answered ${r.status}. Check the folder address.`);
  const remote = r.status === 200 ? JSON.parse(dec.decode(r.body)) : {};
  remote.v = 1;
  remote.notes = remote.notes || {}; remote.tomb = remote.tomb || {}; remote.blobs = remote.blobs || {};
  remote.folders = remote.folders || []; remote.ftomb = remote.ftomb || {};
  const tomb = (await db.meta('tomb')) || {};
  const ftomb = (await db.meta('ftomb')) || {};

  const ids = new Set([...Object.keys(remote.notes), ...Object.keys(remote.tomb), ...S.notes.map((n) => n.id), ...Object.keys(tomb)]);
  for (const id of ids) {
    if (id === openId) continue;
    const L = S.notes.find((n) => n.id === id);
    const Lt = L ? L.updated : 0, R = remote.notes[id] || 0, RT = remote.tomb[id] || 0, LT = tomb[id] || 0;
    if (RT && RT >= Lt && RT >= R) {
      if (L) { await env.purgeLocal([L]); stat.removed++; }
      tomb[id] = Math.max(LT, RT);
      continue;
    }
    if (LT && LT >= R && LT >= Lt) {
      if (remote.notes[id]) { delete remote.notes[id]; await dav.del(`n-${id}.json`); }
      remote.tomb[id] = LT;
      continue;
    }
    if (R > Lt) {
      env.onProgress && env.onProgress(`Downloading notes… ${++stat.down}`);
      const g = await dav.get(`n-${id}.json`);
      if (g.status !== 200) { stat.down--; continue; }
      const note = noteIn(JSON.parse(dec.decode(g.body)));
      for (const bid of note.blobs || []) {
        if (await db.get('blobs', bid)) continue;
        const meta = remote.blobs[bid];
        const gb = await dav.get(`b-${bid}`);
        if (gb.status !== 200 || !meta) continue;
        if (meta.enc) await db.put('blobs', { id: bid, type: meta.type, enc: { ...meta.enc, ct: gb.body } });
        else await db.put('blobs', { id: bid, type: meta.type, data: new Blob([gb.body], { type: meta.type }) });
      }
      await db.put('notes', note);
      if (L) Object.keys(L).forEach((k) => delete L[k]), Object.assign(L, note); else S.notes.push(note);
    } else if (Lt > R && L) {
      env.onProgress && env.onProgress(`Uploading notes… ${++stat.up}`);
      for (const bid of L.blobs || []) {
        if (remote.blobs[bid]) continue;
        const b = await db.get('blobs', bid);
        if (!b) continue;
        if (b.enc) { await dav.put(`b-${bid}`, b.enc.ct); remote.blobs[bid] = { type: b.type, enc: { salt: b.enc.salt, iv: b.enc.iv } }; }
        else { await dav.put(`b-${bid}`, new Uint8Array(await b.data.arrayBuffer())); remote.blobs[bid] = { type: b.type, enc: null }; }
      }
      await dav.put(`n-${id}.json`, enc.encode(JSON.stringify(noteOut(L))), 'application/json');
      remote.notes[id] = Lt;
    }
  }

  // folders: union, newest wins, deletions win over older versions
  for (const [id, t] of Object.entries(remote.ftomb)) ftomb[id] = Math.max(ftomb[id] || 0, t);
  for (const [id, t] of Object.entries(ftomb)) remote.ftomb[id] = t;
  const byId = new Map();
  for (const f of [...remote.folders, ...S.folders]) {
    const t = f.updated || f.created || 0;
    if (ftomb[f.id] && ftomb[f.id] >= t) continue;
    const ex = byId.get(f.id);
    if (!ex || (ex.updated || ex.created || 0) < t) byId.set(f.id, f);
  }
  const merged = [...byId.values()];
  for (const f of S.folders.filter((x) => !byId.has(x.id))) await db.del('folders', f.id);
  for (const f of merged) await db.put('folders', f);
  S.folders.splice(0, S.folders.length, ...merged);
  remote.folders = merged;

  if (!S.lock && remote.lock) { S.lock = remote.lock; await db.setMeta('lock', S.lock); }
  if (S.lock && !remote.lock) remote.lock = S.lock;

  remote.updated = Date.now();
  await dav.put('inkleaf.json', enc.encode(JSON.stringify(remote)), 'application/json');
  await db.setMeta('tomb', tomb);
  await db.setMeta('ftomb', ftomb);
  return stat;
}
