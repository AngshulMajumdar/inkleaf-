// Cleans notes that come from outside this device (backups, shared .inkleaf notes, sync), so a damaged or hostile
// file can't break the app, load things from the internet, or plant junk records. Unknown fields are dropped.
import { DRAW_TOOLS } from './ink.js';

const COLOR = /^#[0-9a-f]{3,8}$/i;
const THUMB = /^data:image\/(png|jpeg|webp);base64,[a-z0-9+/=]+$/i;
const ID = (v) => typeof v === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(v); // ids end up in file names and URLs
const str = (v, max = 100000) => (typeof v === 'string' ? v.slice(0, max) : '');
const time = (v, fallback) => { const t = typeof v === 'number' ? v : Date.parse(v); return Number.isFinite(t) && t > 0 ? t : fallback; };
const num = (v, d, lo = -1e6, hi = 1e6) => { const x = +v; return Number.isFinite(x) ? Math.min(hi, Math.max(lo, x)) : d; };

export function cleanStroke(s) {
  if (!s || typeof s !== 'object' || !Array.isArray(s.p) || s.p.length < 3) return null;
  const p = s.p.slice(0, s.p.length - (s.p.length % 3)).map(Number);
  if (!p.every(Number.isFinite)) return null;
  const out = { t: DRAW_TOOLS.includes(s.t) ? s.t : 'pen', c: COLOR.test(s.c) ? s.c : '#000000', w: num(s.w, 2, 0.1, 200), p };
  if (s.g != null) out.g = String(s.g);
  return out;
}
export const cleanStrokes = (list) => (Array.isArray(list) ? list.map(cleanStroke).filter(Boolean) : []);

const BOX_KINDS = ['text', 'sticker', 'image', 'file'];
function cleanBox(b) {
  if (!b || typeof b !== 'object' || !ID(b.id) || !BOX_KINDS.includes(b.kind)) return null;
  const out = { id: b.id, kind: b.kind, x: num(b.x, 0), y: num(b.y, 0) };
  if (b.pg != null) out.pg = String(b.pg);
  for (const k of ['w', 'h', 'rot']) if (b[k] != null) out[k] = num(b[k], 0);
  if (b.kind === 'text') out.html = str(b.html);
  if (b.kind === 'sticker') out.emoji = str(b.emoji, 16);
  if (b.kind === 'image' || b.kind === 'file') { if (ID(b.blob)) out.blob = b.blob; out.name = str(b.name, 300); out.mime = str(b.mime, 120); if (b.size != null) out.size = num(b.size, 0, 0, 1e12); }
  return out;
}
function cleanPage(p) {
  if (!p || typeof p !== 'object' || !ID(p.id)) return null;
  const out = { id: p.id, tpl: typeof p.tpl === 'string' && /^[a-z0-9-]{1,30}$/.test(p.tpl) ? p.tpl : 'plain', h: num(p.h, 1414, 100, 20000) };
  if (ID(p.bg)) out.bg = p.bg;
  if (COLOR.test(p.color)) out.color = p.color;
  if (p.w != null) out.w = num(p.w, 1000, 100, 20000);
  return out;
}

export function cleanNote(n) {
  if (!n || typeof n !== 'object' || !ID(n.id)) return null;
  const t = Date.now();
  const out = {
    id: n.id, title: str(n.title, 1000), folderId: ID(n.folderId) ? n.folderId : null, favorite: !!n.favorite,
    created: time(n.created, t), updated: time(n.updated, t), deleted: n.deleted ? time(n.deleted, t) : null,
    layout: n.layout === 'pages' ? 'pages' : 'scroll', paper: typeof n.paper === 'string' && /^[a-z0-9-]{1,30}$/.test(n.paper) ? n.paper : 'plain',
    paperColor: COLOR.test(n.paperColor) ? n.paperColor : '#ffffff', mode: n.mode === 'pen' ? 'pen' : n.mode === 'text' ? 'text' : undefined,
    blobs: Array.isArray(n.blobs) ? n.blobs.filter(ID) : [], locked: false,
  };
  if (out.mode === undefined) delete out.mode;
  if (n.pinned) out.pinned = true;
  if (n.locked && n.enc && typeof n.enc === 'object' && typeof n.enc.salt === 'string' && typeof n.enc.iv === 'string' && n.enc.ct) {
    out.locked = true; out.enc = { salt: n.enc.salt, iv: n.enc.iv, ct: n.enc.ct };
    if (n.pages !== undefined) delete out.pages;
    return out;
  }
  out.html = str(n.html, 20e6); out.text = str(n.text, 20e6); out.inkText = str(n.inkText, 1e6);
  out.ink = cleanStrokes(n.ink);
  out.boxes = Array.isArray(n.boxes) ? n.boxes.map(cleanBox).filter(Boolean) : [];
  if (out.layout === 'pages') { out.pages = Array.isArray(n.pages) ? n.pages.map(cleanPage).filter(Boolean) : []; }
  if (THUMB.test(n.thumb || '')) out.thumb = n.thumb;
  return out;
}
export function cleanFolder(f) {
  if (!f || typeof f !== 'object' || !ID(f.id)) return null;
  const t = Date.now();
  return { id: f.id, name: str(f.name, 200) || 'Folder', created: time(f.created, t), ...(f.updated ? { updated: time(f.updated, t) } : {}) };
}
