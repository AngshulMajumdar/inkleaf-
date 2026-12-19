import { db, uid, saveBlob } from './db.js';
import * as C from './crypto.js';
import { Ink, DOC_W, DRAW_TOOLS, drawStroke, bbox } from './ink.js';
import { Pages } from './pages.js';
import { Boxes, STICKERS, htmlText } from './boxes.js';
import { TEMPLATES, PAGE_SIZES, templateSVG } from './templates.js';
import * as AI from './ai.js';
import { Dav, syncNow } from './sync.js';
import * as N from './native.js';
import { TextEditor, sanitize } from './editor.js';
import { cleanNote, cleanFolder } from './clean.js';
import { processImage, Recorder, fmtDur } from './media.js';
import { pdfToImages, renderNote, renderPages, canvasesToPDF } from './pdfio.js';
import { $, $$, h, esc, icon, toast, modal, prompt, confirm, pinPad, sheet, PALETTE, HL_PALETTE } from './ui.js';

const PAPERS = { plain: 'Plain', lined: 'Lined', grid: 'Grid', dots: 'Dotted' };
const PAPER_COLORS = { '#ffffff': 'White', '#fdf8ec': 'Cream', '#eef5f1': 'Mint', '#202124': 'Dark' };
const TRASH_DAYS = 30;
const RELOCK_MS = 5 * 60 * 1000;

const S = {
  notes: [], folders: [], lock: null,
  view: { kind: 'all' }, search: '',
  settings: { sort: 'updated', layout: 'grid', penOnly: false, theme: 'system', penSeen: false, twoUp: false, autoShape: false, sideButton: 'eraser',
    newLayout: Math.min(screen.width, screen.height) >= 600 ? 'pages' : 'scroll', ai: { key: '', model: 'claude-sonnet-5-5', index: true }, dav: null, bioSealed: null },
  selecting: false, selected: new Set(),
};
let cur = null; // open note: { note, key, salt, dirty, thumbDirty, isNew }

// ---------------------------------------------------------------- history layers (Android back button)
const layers = [];
// backs = script-driven history.back() calls not yet answered by popstate, so a double press can't run past the
// app's first history entry (which would leave the page or close the app).
let backs = 0;
function pushLayer(close) { layers.push(close); history.pushState({ l: layers.length }, ''); }
function popLayer() { if (layers.length > backs) { backs++; history.back(); } }
window.addEventListener('popstate', () => { if (backs) backs--; const c = layers.pop(); if (c) c(); });
// Android back button (called by the app shell): close the top layer. Script-driven history.back() is used because
// WebView's own back skips entries added without a user gesture (e.g. a note opened from a home-screen shortcut).
window.__inkleafBack = () => { if (layers.length > backs) { backs++; history.back(); return true; } return backs > 0; };
history.replaceState({ l: 0 }, '');

// ---------------------------------------------------------------- helpers
const now = () => Date.now();
const fmtDate = (t) => {
  const d = new Date(t), n = new Date();
  if (!Number.isFinite(d.getTime())) return '';
  if (d.toDateString() === n.toDateString()) return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return d.toLocaleDateString([], { day: 'numeric', month: 'short', year: d.getFullYear() === n.getFullYear() ? undefined : 'numeric' });
};
function busy(on, text = 'Working…') { $('#busyText').textContent = text; $('#busy').classList.toggle('show', on); }
// Inside the Android app, window.InkleafNative saves to Downloads/Inkleaf and opens the share sheet.
const NATIVE = N.NATIVE;
const WINDOWS = !!(NATIVE && NATIVE.platform && NATIVE.platform() === 'windows'); // Windows app shell
const nativeSave = (blob, name, share) => N.saveFile(blob, name, share ? 'share' : 'save');
async function download(blob, name) {
  if (NATIVE) { await nativeSave(blob, name, false); return; }
  const a = h('a', { href: URL.createObjectURL(blob), download: name });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 30000);
}
async function shareOrDownload(files) {
  if (NATIVE) {
    if (files.length === 1) { await nativeSave(files[0], files[0].name, true); toast('Saved to Downloads/Inkleaf'); return; }
    for (const f of files) await nativeSave(f, f.name, false);
    toast(`Saved ${files.length} files to Downloads/Inkleaf`);
    return;
  }
  if (navigator.canShare && navigator.canShare({ files })) {
    try { await navigator.share({ files }); return; } catch (e) { if (e.name === 'AbortError') return; }
  }
  for (const f of files) await download(f, f.name);
}
const safeName = (s) => {
  let n = String(s || '').replace(/[^\p{L}\p{M}\p{N} ._-]+/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 60).replace(/[. ]+$/, '').replace(/^[. ]+/, '');
  if (/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(n)) n = '_' + n; // reserved device names on Windows
  return n || 'Note';
};
async function saveSettings() { await db.setMeta('settings', S.settings); }
function applyTheme() {
  const t = S.settings.theme;
  document.documentElement.dataset.theme = t === 'system' ? (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light') : t;
}
function pickFile(input) {
  return new Promise((res) => {
    input.value = '';
    input.onchange = () => res(input.files && input.files[0] ? input.files[0] : null);
    input.click();
  });
}

// ---------------------------------------------------------------- locking
async function ensurePin() {
  if (S.lock) return true;
  const ok = await pinPad({ title: 'Create a PIN', subtitle: 'This PIN locks and encrypts your locked notes. If you forget it, locked notes cannot be recovered.', confirmTwice: true,
    check: async (pin) => { S.lock = await C.makeLock(pin); await db.setMeta('lock', S.lock); return true; } });
  return !!ok;
}
// Get a key for an encrypted record (asks for the PIN if needed)
async function keyFor(rec, title = 'Enter PIN') {
  const salt = rec ? rec.salt : S.lock.salt;
  const k = C.cachedKey(salt);
  if (k) return k;
  if (S.lock && salt === S.lock.salt && S.settings.bioSealed && N.bioAvailable()) {
    try {
      if (await N.bioAuth('Unlock locked note')) {
        const pin = N.unseal(S.settings.bioSealed);
        const key = pin && (await C.tryPin(pin, S.lock));
        if (key) return key;
        toast('Fingerprint unlock needs setting up again. Use your PIN.');
      }
    } catch (e) { console.warn(e); }
  }
  return pinPad({ title, check: (pin) => (S.lock && salt === S.lock.salt ? C.tryPin(pin, S.lock) : C.tryPinOnRecord(pin, rec)) });
}
async function currentKey(title) {
  if (!(await ensurePin())) return null;
  return keyFor(null, title);
}
async function encryptBlobs(ids, key, salt) {
  for (const id of ids) {
    const r = await db.get('blobs', id);
    if (!r || r.enc) continue;
    const bytes = new Uint8Array(await r.data.arrayBuffer());
    await db.put('blobs', { id, type: r.type, enc: await C.encryptBytes(key, salt, bytes) });
  }
}
async function decryptBlobs(ids, key) {
  for (const id of ids) {
    const r = await db.get('blobs', id);
    if (!r || !r.enc) continue;
    const bytes = await C.decryptBytes(key, r.enc);
    await db.put('blobs', { id, type: r.type, data: new Blob([bytes], { type: r.type }) });
  }
}
async function lockNote(note) {
  const key = await currentKey('Enter PIN to lock');
  if (!key) return false;
  const salt = S.lock.salt;
  const content = { html: note.html || '', ink: note.ink || [], text: note.text || '', boxes: note.boxes || [], pages: note.pages, inkText: note.inkText || '' };
  note.enc = await C.encryptJSON(key, salt, content);
  // locked notes keep nothing readable outside the encrypted record (no previews, no search text)
  for (const k of ['html', 'ink', 'text', 'thumb', 'boxes', 'pages', 'inkText']) delete note[k];
  note.locked = true;
  await encryptBlobs(note.blobs || [], key, salt);
  await db.put('notes', note);
  return true;
}
async function unlockNote(note) {
  const key = await keyFor(note.enc, 'Enter PIN to unlock');
  if (!key) return false;
  const c = await C.decryptJSON(key, note.enc);
  Object.assign(note, c);
  delete note.enc;
  note.locked = false;
  await decryptBlobs(note.blobs || [], key);
  await db.put('notes', note);
  return true;
}
let relockTimer = 0;
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) scheduleSync(2000);
  if (document.hidden) {
    saveNow();
    relockTimer = setTimeout(() => {
      if (cur && cur.note.locked) { cur.lockClosed = true; popLayer(); }
      C.forgetKeys();
    }, RELOCK_MS);
  } else clearTimeout(relockTimer);
});

// ---------------------------------------------------------------- list view
function visibleNotes() {
  const v = S.view;
  let list = S.notes.filter((n) => (v.kind === 'trash' ? n.deleted : !n.deleted));
  if (v.kind === 'fav') list = list.filter((n) => n.favorite);
  if (v.kind === 'locked') list = list.filter((n) => n.locked);
  if (v.kind === 'folder') list = list.filter((n) => n.folderId === v.id);
  const q = S.search.trim().toLowerCase();
  if (q) list = list.filter((n) => (n.title || '').toLowerCase().includes(q) || (!n.locked && ((n.text || '') + '\n' + (n.inkText || '')).toLowerCase().includes(q)));
  const by = S.settings.sort;
  list.sort((a, b) => by === 'title' ? (a.title || '').localeCompare(b.title || '') : by === 'created' ? b.created - a.created : b.updated - a.updated);
  if (by !== 'title' && v.kind !== 'trash') list.sort((a, b) => (b.favorite ? 1 : 0) - (a.favorite ? 1 : 0) || 0);
  return list;
}
function viewTitle() {
  const v = S.view;
  if (v.kind === 'fav') return 'Favourites';
  if (v.kind === 'locked') return 'Locked notes';
  if (v.kind === 'trash') return 'Recently deleted';
  if (v.kind === 'folder') { const f = S.folders.find((x) => x.id === v.id); return f ? f.name : 'Folder'; }
  return 'All notes';
}
function renderList() {
  $('#listTitle').textContent = viewTitle();
  const list = visibleNotes();
  const grid = $('#notesGrid');
  grid.className = 'grid ' + (S.settings.layout === 'list' ? 'as-list' : 'as-grid');
  grid.replaceChildren(...list.map(card));
  $('#listCount').textContent = S.view.kind === 'trash' && list.length ? `Notes are deleted forever after ${TRASH_DAYS} days` : list.length ? `${list.length} note${list.length > 1 ? 's' : ''}` : '';
  const empty = $('#emptyState');
  empty.classList.toggle('show', !list.length);
  empty.innerHTML = S.search ? `${icon('search', 48)}<p>No matching notes</p>` : S.view.kind === 'trash' ? `${icon('trash', 48)}<p>Nothing in Recently deleted</p>` : `${icon('notes', 48)}<p>No notes yet</p><small>Tap + to write or draw</small>`;
  $('#fab').style.display = S.view.kind === 'trash' || S.selecting ? 'none' : '';
  renderSelection();
}
function card(n) {
  const folder = n.folderId && S.folders.find((f) => f.id === n.folderId);
  const el = h('article', { class: 'card' + (S.selected.has(n.id) ? ' selected' : '') + (n.locked ? ' locked' : ''), 'data-id': n.id });
  const preview = h('div', { class: 'card-prev' + (n.paperColor === '#202124' && n.thumb ? ' dark' : '') });
  if (n.locked) preview.innerHTML = `<div class="lock-prev">${icon('lock', 34)}</div>`;
  else if (n.thumb && /^data:image\//.test(n.thumb)) preview.append(h('img', { src: n.thumb, alt: '', loading: 'lazy' }));
  else preview.append(h('div', { class: 'snippet' }, (n.text || n.inkText || '').slice(0, 220) || ' '));
  el.append(preview, h('div', { class: 'card-meta' },
    h('div', { class: 'card-title' }, n.title || (n.locked ? 'Locked note' : (n.text || '').split('\n')[0].slice(0, 40) || 'Untitled')),
    h('div', { class: 'card-sub' },
      n.favorite ? h('span', { class: 'fav', html: icon('star', 13) }) : null,
      n.locked ? h('span', { html: icon('lock', 13) }) : null,
      S.view.kind === 'trash' ? `${Math.min(TRASH_DAYS, Math.max(0, TRASH_DAYS - Math.floor((now() - n.deleted) / 864e5)))} days left` : fmtDate(n.updated),
      folder && S.view.kind !== 'folder' ? h('span', { class: 'card-folder' }, folder.name) : null)));
  el.append(h('span', { class: 'card-check', html: icon('check', 16) }));
  // tap / long-press
  let timer = 0, long = false, sx = 0, sy = 0;
  el.addEventListener('pointerdown', (e) => { long = false; sx = e.clientX; sy = e.clientY; timer = setTimeout(() => { long = true; startSelect(n.id); if (navigator.vibrate) navigator.vibrate(15); }, 480); });
  el.addEventListener('pointermove', (e) => { if (Math.abs(e.clientX - sx) + Math.abs(e.clientY - sy) > 10) clearTimeout(timer); });
  ['pointerup', 'pointercancel', 'pointerleave'].forEach((t) => el.addEventListener(t, () => clearTimeout(timer)));
  el.addEventListener('contextmenu', (e) => e.preventDefault());
  el.addEventListener('click', () => {
    if (long) return;
    if (S.selecting) toggleSel(n.id);
    else if (S.view.kind === 'trash') trashItemMenu(n);
    else openNote(n.id);
  });
  return el;
}
async function trashItemMenu(n) {
  const v = await sheet(n.title || 'Deleted note', [{ label: 'Restore', icon: 'restore', value: 'restore' }, { label: 'Delete forever', icon: 'trash', value: 'del', danger: true }]);
  if (v === 'restore') { n.deleted = null; await db.put('notes', n); toast('Restored'); }
  if (v === 'del' && (await confirm('Delete forever?', 'This note cannot be recovered.', 'Delete', true))) await purge([n]);
  renderList();
}

// ----- selection mode
function startSelect(id) {
  if (!S.selecting) { S.selecting = true; S.selected.clear(); pushLayer(() => { S.selecting = false; S.selected.clear(); renderList(); }); }
  if (id) toggleSel(id); else renderList();
}
function toggleSel(id) { S.selected.has(id) ? S.selected.delete(id) : S.selected.add(id); if (!S.selected.size) popLayer(); else renderList(); }
function renderSelection() {
  document.body.classList.toggle('selecting', S.selecting);
  $('#selCount').textContent = `${S.selected.size} selected`;
  const bar = $('#selActions');
  const btn = (ic, label, fn, danger) => h('button', { class: danger ? 'danger' : '', onclick: fn }, h('span', { html: icon(ic) }), h('small', {}, label));
  const sel = () => S.notes.filter((n) => S.selected.has(n.id));
  if (S.view.kind === 'trash') {
    bar.replaceChildren(
      btn('restore', 'Restore', async () => { for (const n of sel()) { n.deleted = null; await db.put('notes', n); } popLayer(); toast('Restored'); }),
      btn('trash', 'Delete', async () => { if (await confirm('Delete forever?', `${S.selected.size} note(s) will be removed for good.`, 'Delete', true)) { await purge(sel()); popLayer(); } }, true));
  } else {
    bar.replaceChildren(
      btn('move', 'Move', async () => { const f = await chooseFolder(); if (f !== undefined) { for (const n of sel()) { n.folderId = f; await db.put('notes', n); } popLayer(); toast('Moved'); } }),
      btn('star', 'Favourite', async () => { const all = sel().every((n) => n.favorite); for (const n of sel()) { n.favorite = !all; await db.put('notes', n); } popLayer(); }),
      btn('lock', 'Lock', async () => {
        const list = sel(); const lockAll = !list.every((n) => n.locked);
        for (const n of list) { if (lockAll && !n.locked) { if (!(await lockNote(n))) break; } else if (!lockAll && n.locked) { if (!(await unlockNote(n))) break; } }
        popLayer();
      }),
      btn('trash', 'Delete', async () => { for (const n of sel()) { n.deleted = now(); await db.put('notes', n); } toast(`Moved to Recently deleted`); popLayer(); }, true));
  }
}
async function purge(list, { tomb = true } = {}) {
  const tombs = tomb ? (await db.meta('tomb')) || {} : null;
  for (const n of list) {
    if (tombs) tombs[n.id] = now();
    await db.del('notes', n.id);
    S.notes = S.notes.filter((x) => x.id !== n.id);
    // attachments can be shared (sync conflict copies, duplicates): keep any another note still uses
    for (const b of n.blobs || []) if (!S.notes.some((x) => (x.blobs || []).includes(b))) await db.del('blobs', b);
  }
  if (tombs) { await db.setMeta('tomb', tombs); scheduleSync(); }
}

// ----- folders
async function chooseFolder() {
  const items = [{ label: 'No folder', icon: 'notes', value: '__none' }, ...S.folders.map((f) => ({ label: f.name, icon: 'folder', value: f.id })), '-', { label: 'New folder…', icon: 'plus', value: '__new' }];
  const v = await sheet('Move to', items);
  if (v == null) return undefined;
  if (v === '__none') return null;
  if (v === '__new') { const f = await newFolder(); return f ? f.id : undefined; }
  return v;
}
async function newFolder() {
  const name = await prompt('New folder', '', 'Folder name');
  if (!name) return null;
  const f = { id: uid(), name, created: now() };
  await db.put('folders', f); S.folders.push(f);
  renderDrawer();
  return f;
}
async function folderMenu(f) {
  const v = await sheet(f.name, [{ label: 'Rename', icon: 'pen', value: 'ren' }, { label: 'Delete folder', icon: 'trash', value: 'del', danger: true }]);
  if (v === 'ren') { const name = await prompt('Rename folder', f.name); if (name) { f.name = name; f.updated = now(); await db.put('folders', f); scheduleSync(); } }
  if (v === 'del' && (await confirm('Delete folder?', 'Notes in it are kept and moved out of the folder.', 'Delete', true))) {
    for (const n of S.notes.filter((n) => n.folderId === f.id)) { n.folderId = null; await db.put('notes', n); }
    await db.del('folders', f.id); S.folders = S.folders.filter((x) => x.id !== f.id);
    const ft = (await db.meta('ftomb')) || {}; ft[f.id] = now(); await db.setMeta('ftomb', ft); scheduleSync();
    if (S.view.kind === 'folder' && S.view.id === f.id) S.view = { kind: 'all' };
  }
  renderDrawer(); renderList();
}

// ----- drawer
function renderDrawer() {
  const count = (fn) => S.notes.filter((n) => !n.deleted && fn(n)).length;
  const item = (kind, ic, label, n, id) => {
    const active = S.view.kind === kind && (kind !== 'folder' || S.view.id === id);
    const b = h('button', { class: 'dr-item' + (active ? ' active' : ''), onclick: () => { S.view = { kind, id }; S.search = ''; closeDrawer(); renderList(); } },
      h('span', { html: icon(ic) }), h('span', { class: 'lbl' }, label), h('span', { class: 'cnt' }, n == null ? '' : String(n)));
    if (kind === 'folder') {
      b.append(h('span', { class: 'dr-more', html: icon('more', 18), onclick: (e) => { e.stopPropagation(); folderMenu(S.folders.find((f) => f.id === id)); } }));
    }
    return b;
  };
  $('#drawerList').replaceChildren(
    item('all', 'notes', 'All notes', count(() => true)),
    item('fav', 'star', 'Favourites', count((n) => n.favorite)),
    item('locked', 'lock', 'Locked notes', count((n) => n.locked)),
    item('trash', 'trash', 'Recently deleted', S.notes.filter((n) => n.deleted).length),
    h('div', { class: 'dr-sep' }, h('span', {}, 'Folders'), h('button', { class: 'icon-btn sm', 'aria-label': 'New folder', html: icon('plus', 18), onclick: newFolder })),
    ...S.folders.sort((a, b) => a.name.localeCompare(b.name)).map((f) => item('folder', 'folder', f.name, count((n) => n.folderId === f.id), f.id)),
    h('div', { class: 'dr-sep' }),
    h('button', { class: 'dr-item', onclick: () => { closeDrawer(); importPdf(); } }, h('span', { html: icon('pdf') }), h('span', { class: 'lbl' }, 'Import PDF')),
    h('button', { class: 'dr-item', onclick: () => { closeDrawer(); S.settings.dav ? runSync(true) : syncSetup(); } }, h('span', { html: icon('restore') }), h('span', { class: 'lbl' }, S.settings.dav ? 'Sync now' : 'Set up sync'),
      h('span', { class: 'cnt', id: 'syncStatus' }, S.lastSync ? fmtDate(S.lastSync) : '')),
  );
}
function openDrawer() { renderDrawer(); document.body.classList.add('drawer-open'); pushLayer(() => document.body.classList.remove('drawer-open')); }
function closeDrawer() { if (document.body.classList.contains('drawer-open')) popLayer(); }

// ---------------------------------------------------------------- editor
const editor = new TextEditor($('#editor'), { onChange: () => markDirty(), onFigureTap: figureTap });
const isPages = () => !!(cur && cur.note.layout === 'pages');
const pages = new Pages({
  doc: $('#doc'), scroller: $('#scroller'),
  onPageMenu: (pg) => pageMenu(pg), onAddPage: (after) => addPage(after),
  resolveBlob: (id) => blobURL(id),
});
const pagesView = pages;
const boxes = new Boxes({
  layerFor: (pg) => (pg == null ? $('#doc .doc-boxes') : pages.boxLayer(pg)),
  onChange: () => markDirty(), resolveBlob: (id) => blobURL(id),
  onOpenFile: (b) => openAttachment(b), editable: () => mode === 'text',
});
const ink = new Ink({
  canvas: $('#inkCanvas'), scroller: $('#scroller'),
  getSegments: () => {
    if (isPages()) return pages.segments();
    const r = $('#doc').getBoundingClientRect();
    return [{ pg: null, left: r.left, top: r.top, width: r.width, height: r.height }];
  },
  onChange: () => { markDirty(); updateDocHeight(); },
  onSelection: showLassoBar,
  onZoom: (ratio, cx, cy) => setZoom(zoom * ratio, cx, cy),
  onShape: (kind) => toast(kind[0].toUpperCase() + kind.slice(1), 900),
  hitTest: (e) => {
    if (!isPages()) return false;
    const t = document.elementsFromPoint(e.clientX, e.clientY).find((el) => el.matches && el.matches('.add-page, .sheet-menu'));
    if (t) { t.click(); return true; }
    return false;
  },
  onPenDetected: () => {
    if (!S.settings.penSeen) {
      S.settings.penSeen = true; S.settings.penOnly = true; ink.penOnly = true; saveSettings();
      toast('Stylus detected: fingers now scroll and zoom, the pen draws. Change this in pen settings.', 4000);
    }
  },
});
editor.onPasteImage = (f) => insertImageFile(f);
let zoom = 1;
let mode = 'text';

function docBaseWidth() { return Math.min($('#scroller').clientWidth, 560); }
function layoutDoc() {
  if (isPages()) {
    pages.spreadAllowed = S.settings.twoUp === true;
    pages.layout(zoom);
  } else {
    const w = Math.round(docBaseWidth() * zoom);
    $('#doc').style.width = w + 'px';
    $('#doc').style.height = '';
    updateDocHeight();
  }
  ink.invalidate();
  const chip = $('#zoomChip');
  chip.textContent = Math.round(zoom * 100) + '%';
  chip.classList.toggle('show', Math.abs(zoom - 1) > 0.01);
}
function setZoom(z, cx, cy) {
  const sc = $('#scroller');
  const r0 = $('#doc').getBoundingClientRect();
  const ax = (cx - r0.left) / r0.width, ay = (cy - r0.top) / r0.width;
  zoom = Math.max(0.5, Math.min(4, z));
  layoutDoc();
  const r1 = $('#doc').getBoundingClientRect();
  sc.scrollLeft += r1.left + ax * r1.width - cx;
  sc.scrollTop += r1.top + ay * r1.width - cy;
}
function updateDocHeight() {
  if (isPages()) return;
  const sc = $('#scroller');
  const s = $('#doc').getBoundingClientRect().width / DOC_W;
  const boxBottom = Math.max(0, ...boxes.list.filter((b) => b.pg == null).map((b) => (b.y + (b.h || 200)) * s));
  $('#doc').style.minHeight = Math.max(sc.clientHeight, ink.maxY() * s + sc.clientHeight * 0.7, boxBottom + sc.clientHeight * 0.4) + 'px';
}
new ResizeObserver(() => { if (cur) layoutDoc(); }).observe($('#scroller'));

function setPaper(paper, color) {
  const d = $('#doc');
  if (isPages()) {
    d.className = 'sheets';
    d.style.removeProperty('--paper');
    pages.color = color; pages.repaint();
  } else {
    d.className = `page paper-${paper}` + (color === '#202124' ? ' dark' : '');
    d.style.setProperty('--paper', color);
  }
  $('#inkCanvas').classList.toggle('blend', color !== '#202124');
}

async function blobURL(id) {
  const r = await db.get('blobs', id);
  if (!r) throw new Error('missing');
  if (r.enc) {
    const key = C.cachedKey(r.enc.salt);
    if (!key) throw new Error('locked');
    return URL.createObjectURL(new Blob([await C.decryptBytes(key, r.enc)], { type: r.type }));
  }
  return URL.createObjectURL(r.data);
}
async function blobData(id) {
  const r = await db.get('blobs', id);
  if (!r) throw new Error('This attachment is missing');
  if (r.enc) return new Blob([await C.decryptBytes(C.cachedKey(r.enc.salt), r.enc)], { type: r.type });
  return r.data;
}
async function storeMedia(blob) {
  const id = uid();
  if (cur && cur.note.locked && cur.key) {
    const bytes = new Uint8Array(await blob.arrayBuffer());
    await db.put('blobs', { id, type: blob.type, enc: await C.encryptBytes(cur.key, cur.salt, bytes) });
  } else await saveBlob(blob, id);
  return id;
}

const newPage = (from) => ({ id: uid(), tpl: from ? from.tpl : 'lined', h: from && !from.bg ? from.h : 1414, color: from && !from.bg ? from.color : undefined });
async function newNote(extra = {}) {
  const t = now();
  const layout = extra.layout || S.settings.newLayout || 'scroll';
  const note = { id: uid(), title: '', folderId: S.view.kind === 'folder' ? S.view.id : null, favorite: false, locked: false, deleted: null, created: t, updated: t,
    layout, paper: 'plain', paperColor: '#ffffff', html: '<p><br></p>', ink: [], text: '', blobs: [], boxes: [],
    pages: layout === 'pages' ? [{ id: uid(), tpl: S.settings.lastTpl || 'lined', h: 1414 }] : undefined, ...extra };
  await db.put('notes', note);
  S.notes.push(note);
  return note;
}

async function openNote(id, { isNew = false, startMode } = {}) {
  const note = S.notes.find((n) => n.id === id);
  if (!note) return;
  if (cur) { if (cur.note.id === id) return; popLayer(); for (let i = 0; i < 60 && cur; i++) await new Promise((r) => setTimeout(r, 50)); }
  let content = note, key = null, salt = null;
  if (note.locked) {
    key = await keyFor(note.enc, 'Enter PIN to open');
    if (!key) return;
    salt = note.enc.salt;
    try { content = await C.decryptJSON(key, note.enc); } catch (e) { toast('Could not decrypt this note'); return; }
  }
  cur = { note, key, salt, dirty: false, thumbDirty: isNew, isNew, pages: content.pages ? content.pages.map((p) => ({ ...p })) : null };
  $('#titleInput').value = note.title || '';
  zoom = 1;
  $('#listView').classList.remove('active');
  $('#editorView').classList.add('active');
  // Back works from the moment the editor shows; closing waits until the note has loaded, so a half-loaded
  // note is never saved (or taken for empty and deleted).
  const c = cur; let loaded; c.ready = new Promise((r) => { loaded = r; });
  pushLayer(() => c.ready.then(() => { if (cur === c) return closeEditor(); }));
  try {
  document.body.classList.toggle('pages-note', isPages());
  setPaper(note.paper || 'plain', note.paperColor || '#ffffff');
  if (isPages()) {
    editor.el.innerHTML = '';
    await pages.setNote(cur.pages && cur.pages.length ? cur.pages : (cur.pages = [newPage()]), note.paperColor || '#ffffff');
  } else {
    pages.clear();
    await editor.load(content.html || '', blobURL);
  }
  await boxes.load(content.boxes || []);
  ink.load(content.ink || []);
  ink.penOnly = S.settings.penOnly;
  ink.autoShape = !!S.settings.autoShape;
  ink.sideButton = S.settings.sideButton || 'eraser';
  $('#scroller').scrollTop = 0; $('#scroller').scrollLeft = 0;
  layoutDoc();
  setMode(startMode || note.mode || (isPages() ? 'pen' : 'text'), { focus: isNew && !isPages() });
  } finally { loaded(); }
}

function markDirty() {
  if (!cur) return;
  cur.dirty = true; cur.thumbDirty = true;
  clearTimeout(markDirty.t);
  markDirty.t = setTimeout(saveNow, 800);
}
let saving = Promise.resolve();
function noteSnapshot() {
  const pg = isPages();
  const bx = boxes.data();
  const html = pg ? '' : editor.serialize();
  const text = [pg ? '' : editor.text(), boxes.text()].filter(Boolean).join('\n');
  const pagesData = pg ? cur.pages.map((p) => ({ ...p })) : undefined;
  const blobs = [...new Set([...(pg ? [] : editor.blobIds()), ...boxes.blobIds(), ...(pagesData || []).filter((p) => p.bg).map((p) => p.bg)])];
  return { html, ink: ink.data(), text, boxes: bx, pages: pagesData, blobs };
}
function saveNow() {
  if (!cur || !cur.dirty) return saving;
  const c = cur;
  c.dirty = false;
  // snapshot now, so a later note load can't leak into this save
  const snap = noteSnapshot();
  const title = $('#titleInput').value.trim(), m = mode;
  saving = saving.then(async () => {
    const n = c.note;
    n.title = title;
    n.blobs = snap.blobs;
    n.mode = m;
    n.updated = now();
    const content = { html: snap.html, ink: snap.ink, text: snap.text, boxes: snap.boxes, pages: snap.pages };
    if (n.locked) {
      n.enc = await C.encryptJSON(c.key, c.salt, content);
      delete n.pages; // page layout is part of the encrypted content
    } else Object.assign(n, content);
    try { await db.put('notes', n); } catch (e) { retryPut(n, e); }
  }).catch((e) => { console.error(e); toast('Save failed: ' + e.message); });
  return saving;
}
// A note that couldn't be written (storage full, disk error) stays in memory and is retried until it goes through,
// so closing the note or carrying on writing doesn't lose it.
const pendingPuts = new Map();
window.addEventListener('beforeunload', (e) => { if (pendingPuts.size) { e.preventDefault(); e.returnValue = ''; } });
function retryPut(n, err) {
  console.warn('save failed', err);
  const first = !pendingPuts.size;
  pendingPuts.set(n.id, n);
  if (first) toast(/quota/i.test((err && (err.name + err.message)) || '') ? 'Not saved: device storage is full. Free some space; Inkleaf keeps trying.' : 'Not saved yet. Inkleaf keeps trying.', 5000);
  clearTimeout(retryPut.t);
  retryPut.t = setTimeout(async () => {
    for (const [id, x] of [...pendingPuts]) { try { await db.put('notes', x); pendingPuts.delete(id); } catch (e) {} }
    if (pendingPuts.size) retryPut([...pendingPuts.values()][0], null); else toast('Saved');
  }, 3000);
}
function isEmpty() {
  return !$('#titleInput').value.trim() && !ink.strokes.length && !boxes.list.length &&
    (isPages() ? !cur.pages.some((p) => p.bg) : !editor.text() && !editor.blobIds().length);
}

// Only ever called through the editor's history layer (use popLayer() to close).
async function closeEditor() {
  if (!cur) return;
  const c = cur;
  ink.clearSelection();
  boxes.select(null);
  stopRecording(true);
  closePopover();
  clearTimeout(markDirty.t);
  if (c.dirty || $('#titleInput').value.trim() !== (c.note.title || '')) { c.dirty = true; await saveNow(); }
  await saving;
  const n = c.note;
  const inkChanged = c.thumbDirty;
  if (isEmpty()) {
    await db.del('notes', n.id);
    S.notes = S.notes.filter((x) => x.id !== n.id);
  } else if (!n.locked && c.thumbDirty) {
    try {
      const [canvas] = isPages()
        ? await renderPages({ pages: c.pages, strokes: ink.strokes, color: n.paperColor || '#ffffff', sheetOf: (id) => pages.sheet(id), pxWidth: 320, only: [c.pages[0].id] })
        : await renderNote({ liveDoc: $('#doc'), liveEditor: $('#editor'), strokes: ink.strokes, paper: n.paper || 'plain', paperColor: n.paperColor || '#ffffff', pxWidth: 320, maxHeight: 800 * 1.3 });
      n.thumb = canvas.toDataURL('image/jpeg', 0.72);
      await db.put('notes', n);
    } catch (e) { console.warn('thumb', e); }
  }
  editor.revoke(); boxes.revoke();
  editor.el.innerHTML = '';
  document.querySelectorAll('.box').forEach((x) => x.remove());
  pages.clear();
  ink.load([]);
  document.activeElement && document.activeElement.blur && document.activeElement.blur();
  cur = null;
  document.body.classList.remove('pages-note');
  $('#editorView').classList.remove('active');
  $('#listView').classList.add('active');
  if (c.lockClosed) toast('Locked note closed');
  renderList();
  if (inkChanged && !n.locked && S.notes.includes(n)) queueIndex(n.id);
  scheduleSync();
}

function setMode(m, { focus = false } = {}) {
  mode = m;
  const pen = m === 'pen';
  document.body.classList.toggle('pen-mode', pen);
  $('#modeText').classList.toggle('on', !pen);
  $('#modePen').classList.toggle('on', pen);
  $('#textTools').classList.toggle('show', !pen);
  $('#penTools').classList.toggle('show', pen);
  editor.setEditable(!pen && !isPages());
  ink.setEnabled(pen);
  if (pen) boxes.select(null);
  closePopover();
  if (pen) { if (document.activeElement && document.activeElement.isContentEditable) document.activeElement.blur(); }
  else if (focus) editor.focus();
  buildTextTools();
  renderPenTools();
}

// ----- page notes: pages, templates, placing things
function pageCenter() {
  const p = rawCenter();
  for (let i = 0; i < 12; i++) {
    const busy = boxes.list.some((b) => b.pg === p.pg && Math.abs(b.y - p.y) < 50 && Math.abs(b.x + b.w / 2 - p.x) < 300);
    if (!busy) break;
    p.y += 70;
  }
  return p;
}
function rawCenter() {
  // where to drop a new box: middle of the visible part of the current page (or of the scroll note)
  const sc = $('#scroller').getBoundingClientRect();
  if (isPages()) {
    const pg = pages.visiblePage();
    const seg = pages.segments().find((g) => g.pg === pg);
    const k = DOC_W / seg.width;
    const cy = Math.min(Math.max(sc.top + sc.height / 2, seg.top), seg.top + seg.height);
    const page = cur.pages.find((p) => p.id === pg);
    return { pg, x: 500, y: Math.min(page.h - 100, Math.max(60, (cy - seg.top) * k)) };
  }
  const r = $('#doc').getBoundingClientRect();
  const k = DOC_W / r.width;
  return { pg: null, x: 500, y: Math.max(60, (sc.top + sc.height / 2 - r.top) * k) };
}
async function refreshPages() {
  const keep = boxes.data();
  await pages.setNote(cur.pages, cur.note.paperColor || '#ffffff');
  await boxes.load(keep);
  layoutDoc();
  markDirty();
}
async function addPage(after) {
  const i = after ? cur.pages.findIndex((p) => p.id === after) : cur.pages.length - 1;
  const p = newPage(cur.pages[i] || cur.pages[cur.pages.length - 1]);
  cur.pages.splice(i + 1, 0, p);
  await refreshPages();
  if (!after) $('#scroller').scrollTop = $('#scroller').scrollHeight;
  return p;
}
async function pageMenu(pg) {
  const i = cur.pages.findIndex((p) => p.id === pg);
  const v = await sheet(`Page ${i + 1} of ${cur.pages.length}`, [
    { label: 'Add page after', icon: 'plus', value: 'add' },
    { label: 'Duplicate page', icon: 'copy', value: 'dup' },
    { label: 'Page template and colour', icon: 'paper', value: 'tpl' },
    i > 0 ? { label: 'Move page up', icon: 'sort', value: 'up' } : null,
    i < cur.pages.length - 1 ? { label: 'Move page down', icon: 'sort', value: 'down' } : null,
    '-',
    { label: 'Delete page', icon: 'trash', value: 'del', danger: true },
  ].filter(Boolean));
  if (!v) return;
  if (v === 'add') await addPage(pg);
  if (v === 'dup') {
    const src = cur.pages[i], copy = { ...src, id: uid() };
    cur.pages.splice(i + 1, 0, copy);
    ink.copyPage(src.id, copy.id);
    const bx = boxes.data().filter((b) => b.pg === src.id).map((b) => ({ ...b, id: uid(), pg: copy.id }));
    await refreshPages();
    for (const b of bx) await boxes.add(b, { select: false });
  }
  if (v === 'up' || v === 'down') { const j = v === 'up' ? i - 1 : i + 1; [cur.pages[i], cur.pages[j]] = [cur.pages[j], cur.pages[i]]; await refreshPages(); }
  if (v === 'tpl') await templatePicker(pg);
  if (v === 'del') {
    const has = ink.strokes.some((s) => s.g === pg) || boxes.list.some((b) => b.pg === pg) || cur.pages[i].bg;
    if (has && !(await confirm('Delete this page?', 'Its handwriting, text boxes and pictures are deleted too.', 'Delete', true))) return;
    ink.removePage(pg); boxes.removePage(pg);
    cur.pages.splice(i, 1);
    if (!cur.pages.length) cur.pages.push(newPage());
    await refreshPages();
  }
}
async function templatePicker(pg) {
  const n = cur.note;
  const target = cur.pages.find((p) => p.id === pg) || cur.pages[0];
  let tpl = target.tpl || 'plain', color = target.color || n.paperColor || '#ffffff', size = Object.keys(PAGE_SIZES).find((k) => PAGE_SIZES[k].h === target.h) || 'a4p';
  const box = h('div', { class: 'paper-pick' });
  const render = () => {
    box.replaceChildren(
      h('div', { class: 'pp-label' }, 'Template'),
      h('div', { class: 'tpl-grid' }, ...Object.entries(TEMPLATES).map(([k, l]) => h('button', { class: 'tpl' + (tpl === k ? ' on' : ''), onclick: () => { tpl = k; render(); } },
        h('span', { class: 'tpl-sw', style: `background-color:${color};background-image:${k === 'plain' ? 'none' : templateSVG(k, 1414, color === '#202124')}` }), l))),
      h('div', { class: 'pp-label' }, 'Colour'),
      h('div', { class: 'pp-row' }, ...Object.entries(PAPER_COLORS).map(([c, l]) => h('button', { class: 'pp' + (color === c ? ' on' : ''), onclick: () => { color = c; render(); } }, h('span', { class: 'pp-sw', style: `background:${c}` }), l))),
      h('div', { class: 'pp-label' }, 'Size'),
      h('div', { class: 'seg' }, ...Object.entries(PAGE_SIZES).map(([k, v]) => h('button', { class: size === k ? 'on' : '', onclick: () => { size = k; render(); } }, v.label))),
      target.bg ? h('p', { class: 'hint' }, 'PDF pages keep their own size and background.') : '');
  };
  render();
  const v = await modal({ title: 'Page template', body: box, buttons: [{ label: 'Cancel', value: null }, { label: 'This page', value: 'one' }, { label: 'All pages', value: 'all', primary: true }] });
  if (!v) return;
  for (const p of v === 'all' ? cur.pages : [target]) {
    if (p.bg) continue;
    p.tpl = tpl; p.h = PAGE_SIZES[size].h;
    if (color === (n.paperColor || '#ffffff')) delete p.color; else p.color = color;
  }
  if (v === 'all') { n.paperColor = color; cur.pages.forEach((p) => delete p.color); }
  S.settings.lastTpl = tpl; saveSettings();
  setPaper('plain', n.paperColor || '#ffffff');
  await refreshPages();
}

// ----- text boxes, stickers, attachments
async function addTextBox(at) {
  const p = at || pageCenter();
  if (mode !== 'text') setMode('text');
  await boxes.add({ id: uid(), kind: 'text', pg: p.pg, x: Math.max(0, Math.min(1000 - 420, p.x - (at ? 0 : 210))), y: p.y, w: 420, html: '' });
  updateDocHeight();
}
async function addSticker(anchor) {
  const grid = h('div', { class: 'stickers' });
  const p = pageCenter();
  for (const e of STICKERS) {
    const b = h('button', { class: 'stk' }, e);
    b.addEventListener('click', async () => { closePopover(); await boxes.add({ id: uid(), kind: 'sticker', pg: p.pg, x: p.x - 60, y: p.y - 60, w: 120, h: 120, emoji: e }); updateDocHeight(); });
    grid.append(b);
  }
  popover(anchor, grid);
}
async function attachFile() {
  const file = await pickFile($('#fileAny'));
  if (!file) return;
  if (file.size > 200 * 1048576) { toast('Files over 200 MB are not supported'); return; }
  busy(true, 'Attaching…');
  try {
    const id = await storeMedia(file.type ? file : new Blob([file], { type: 'application/octet-stream' }));
    const p = pageCenter();
    await boxes.add({ id: uid(), kind: 'file', pg: p.pg, x: p.x - 220, y: p.y, w: 440, blob: id, name: file.name || 'file', size: file.size, mime: file.type || 'application/octet-stream' }, { select: false });
    if (mode !== 'text') setMode('text');
    updateDocHeight();
    toast('Attached — tap it to open');
  } catch (e) { toast('Could not attach: ' + e.message); }
  finally { busy(false); }
}
async function openAttachment(b) {
  try {
    const blob = await blobData(b.blob);
    if (NATIVE) await N.saveFile(new Blob([blob], { type: b.mime }), b.name, 'view');
    else await download(new File([blob], b.name, { type: b.mime }), b.name);
  } catch (e) { toast(e.message); }
}

// ----- text toolbar
function tb(ic, label, fn, extra = {}) {
  const b = h('button', { class: 'tool', 'aria-label': label, title: label, html: icon(ic), ...extra });
  b.addEventListener('pointerdown', (e) => e.preventDefault()); // keep the text selection
  b.addEventListener('click', (e) => { e.preventDefault(); fn(b); });
  return b;
}
function buildTextTools() {
  $('#textTools').replaceChildren(...[
    tb('bold', 'Bold', () => editor.exec('bold')),
    tb('italic', 'Italic', () => editor.exec('italic')),
    tb('underline', 'Underline', () => editor.exec('underline')),
    tb('strike', 'Strikethrough', () => editor.exec('strikeThrough')),
    tb('h', 'Heading', () => editor.heading()),
    tb('checklist', 'Checklist', () => editor.list('check')),
    tb('ul', 'Bullets', () => editor.list('ul')),
    tb('ol', 'Numbered list', () => editor.list('ol')),
    tb('color', 'Text colour', (b) => colorPopover(b, PALETTE, (c) => editor.exec('foreColor', c))),
    tb('highlight', 'Highlight', (b) => colorPopover(b, HL_PALETTE, (c) => editor.exec('hiliteColor', c), true)),
    tb('text', 'Text size', async () => {
      editor.ensureFocus(); const r = editor.range;
      const v = await sheet('Text size', [{ label: 'Small', value: '2' }, { label: 'Normal', value: '3' }, { label: 'Large', value: '5' }, { label: 'Huge', value: '6' }]);
      if (v) { if (r) { editor.range = r; } editor.exec('fontSize', v); }
    }),
    tb('align', 'Align', () => {
      const al = ['justifyLeft', 'justifyCenter', 'justifyRight'];
      const i = al.findIndex((c) => document.queryCommandState(c));
      editor.exec(al[(i + 1) % 3]);
    }),
    tb('textbox', 'Text box', () => addTextBox()),
    tb('image', 'Insert image', () => insertImage()),
    tb('sticker', 'Sticker', (b) => addSticker(b)),
    tb('attach', 'Attach file', () => attachFile()),
    isPages() ? null : tb('mic', 'Voice recording', () => startRecording()),
  ].filter(Boolean));
}

// ----- pen toolbar
const PEN_TOOLS = [['pen', 'pen', 'Pen'], ['fountain', 'fountain', 'Fountain pen'], ['brush', 'brush', 'Calligraphy brush'], ['pencil', 'pencil', 'Pencil'], ['marker', 'marker', 'Marker'], ['hl', 'hl', 'Highlighter'], ['eraser', 'eraser', 'Eraser'], ['lasso', 'lasso', 'Lasso select'], ['shape', 'shape', 'Shape correction']];
function renderPenTools() {
  const box = $('#penTools');
  const toolColor = ink.tool === 'hl' ? (ink.hlColor || HL_PALETTE[0]) : ink.color;
  box.replaceChildren(
    ...PEN_TOOLS.map(([t, ic, label]) => {
      if (t === 'shape') {
        const sb = tb(ic, ink.autoShape ? 'Shape correction: on' : 'Shape correction: hold the pen still at the end of a stroke', () => {
          ink.autoShape = S.settings.autoShape = !ink.autoShape; saveSettings(); renderPenTools();
          toast(ink.autoShape ? 'Shape correction on: lines, arrows and shapes are straightened' : 'Shape correction off. Hold the pen still at the end of a stroke to straighten it.', 2600);
        });
        if (ink.autoShape) sb.classList.add('on');
        return sb;
      }
      const b = tb(ic, label, (btn) => {
        if (ink.tool === t && t !== 'lasso') { penSettings(btn); return; }
        ink.clearSelection();
        if (t === 'hl') ink.color = ink.hlColor || HL_PALETTE[0];
        else if (ink.tool === 'hl') ink.color = ink.penColor || '#1a1a1a';
        ink.tool = t; renderPenTools();
      });
      if (ink.tool === t) b.classList.add('on');
      if (t === ink.tool && !['eraser', 'lasso'].includes(t)) b.style.setProperty('--tc', toolColor);
      return b;
    }),
    h('span', { class: 'tsep' }),
    (() => { const b = tb('color', 'Colour', (btn) => colorPopover(btn, ink.tool === 'hl' ? HL_PALETTE : PALETTE, setInkColor)); b.classList.add('swatch'); b.style.setProperty('--sw', toolColor); return b; })(),
    tb('settings', 'Pen settings', (btn) => penSettings(btn)),
  );
}
function setInkColor(c) {
  if (ink.tool === 'hl') ink.hlColor = c; else ink.penColor = c;
  ink.color = c;
  if (!DRAW_TOOLS.includes(ink.tool)) ink.tool = 'pen';
  renderPenTools();
}
function penSettings(anchor) {
  const t = ink.tool;
  const box = h('div', { class: 'pen-set' });
  if (t !== 'lasso') {
    const max = t === 'hl' ? 120 : t === 'eraser' ? 90 : t === 'brush' ? 60 : 40;
    const val = h('span', { class: 'val' }, String(ink.sizes[t]));
    const prev = h('canvas', { class: 'size-prev', width: 240, height: 60 });
    const draw = () => {
      const ctx = prev.getContext('2d'); ctx.clearRect(0, 0, 240, 60);
      const k = (docBaseWidth() * zoom / DOC_W) * (240 / (prev.clientWidth || 240));
      if (t === 'eraser') { ctx.strokeStyle = '#999'; ctx.lineWidth = 1.5; ctx.beginPath(); ctx.arc(120, 30, Math.min(29, ink.sizes[t] * k), 0, 7); ctx.stroke(); return; }
      const pts = [];
      for (let i = 0; i <= 40; i++) { const u = i / 40; pts.push(30 + 180 * u, 40 - 30 * Math.sin(u * Math.PI * 1.6) * (1 - u * 0.3), 0.3 + 0.5 * Math.sin(u * Math.PI)); }
      drawStroke(ctx, { t, c: ink.color, w: ink.sizes[t] * k, p: pts });
    };
    const range = h('input', { type: 'range', min: '1', max: String(max), value: String(ink.sizes[t]), oninput: (e) => { ink.sizes[t] = +e.target.value; val.textContent = e.target.value; draw(); } });
    box.append(h('div', { class: 'row' }, h('span', {}, t === 'eraser' ? 'Eraser size' : 'Size'), val), range, prev);
    setTimeout(draw, 0);
  }
  if (t === 'eraser') {
    const seg = h('div', { class: 'seg' });
    for (const [m, l] of [['stroke', 'Erase whole stroke'], ['area', 'Erase touched area']]) {
      seg.append(h('button', { class: ink.eraserMode === m ? 'on' : '', onclick: () => { ink.eraserMode = m; $$('button', seg).forEach((b) => b.classList.toggle('on', b.textContent === l)); } }, l));
    }
    box.append(seg);
    box.append(h('button', { class: 'btn danger full', onclick: async () => { closePopover(); if (ink.strokes.length && (await confirm('Erase all handwriting?', 'You can undo this.', 'Erase all', true))) { ink.pushUndo(); ink.strokes = []; ink.changed(); } } }, 'Erase all handwriting'));
  }
  if (t === 'lasso') box.append(h('p', { class: 'hint' }, 'Draw around handwriting to select it. Drag to move, pull the corner dot to resize.'));
  const cb = h('input', { type: 'checkbox', checked: ink.penOnly ? true : false, onchange: (e) => { ink.penOnly = S.settings.penOnly = e.target.checked; saveSettings(); } });
  box.append(h('label', { class: 'toggle' }, cb, h('span', {}, 'Draw with stylus only (fingers scroll and zoom)')));
  box.append(h('div', { class: 'row' }, h('span', {}, 'Stylus side button')),
    h('div', { class: 'seg' }, ...[['eraser', 'Eraser'], ['lasso', 'Lasso'], ['none', 'Off']].map(([v, l]) => h('button', { class: ink.sideButton === v ? 'on' : '', onclick: (e) => { ink.sideButton = S.settings.sideButton = v; saveSettings(); $$('button', e.target.parentElement).forEach((x) => x.classList.toggle('on', x === e.target)); } }, l))));
  popover(anchor, box);
}

// ----- popovers
function popover(anchor, content) {
  const p = $('#popover');
  p.replaceChildren(content);
  p.classList.add('show');
  const tbRect = $('.toolbar').getBoundingClientRect();
  const r = anchor.getBoundingClientRect();
  const w = Math.min(320, innerWidth - 16);
  p.style.width = w + 'px';
  p.style.left = Math.max(8, Math.min(innerWidth - w - 8, r.left + r.width / 2 - w / 2)) + 'px';
  p.style.bottom = innerHeight - tbRect.top + 8 + 'px';
  setTimeout(() => document.addEventListener('pointerdown', outside, true), 0);
  function outside(e) {
    if (p.contains(e.target) || anchor.contains(e.target)) return;
    // a tap that only dismisses the popover must not draw on the page
    if (e.target.id === 'inkCanvas') { e.preventDefault(); e.stopPropagation(); }
    closePopover();
  }
  closePopover.outside = outside;
}
function closePopover() {
  $('#popover').classList.remove('show');
  if (closePopover.outside) document.removeEventListener('pointerdown', closePopover.outside, true);
}
function colorPopover(anchor, colors, onPick, allowNone = false) {
  const box = h('div', { class: 'palette' });
  for (const c of colors) {
    const sw = h('button', { class: 'sw', style: `--c:${c}`, 'aria-label': c });
    sw.addEventListener('pointerdown', (e) => e.preventDefault());
    sw.addEventListener('click', () => { onPick(c); closePopover(); });
    box.append(sw);
  }
  if (allowNone) {
    const none = h('button', { class: 'sw none', 'aria-label': 'None', html: icon('close', 16) });
    none.addEventListener('pointerdown', (e) => e.preventDefault());
    none.addEventListener('click', () => { onPick('transparent'); closePopover(); });
    box.append(none);
  }
  const custom = h('input', { type: 'color', class: 'sw custom', 'aria-label': 'Custom colour', onchange: (e) => { onPick(e.target.value); closePopover(); } });
  box.append(custom);
  popover(anchor, box);
}

// ----- lasso action bar
function showLassoBar(rect) {
  const bar = $('#lassoBar');
  if (!rect) { bar.classList.remove('show'); return; }
  const b = (ic, label, fn, danger) => h('button', { class: danger ? 'danger' : '', onclick: fn }, h('span', { html: icon(ic, 18) }), label);
  bar.replaceChildren(
    b('textbox', 'To text', () => selectionToText()),
    b('color', 'Colour', () => colorPopover(bar, PALETTE, (c) => ink.recolorSelection(c))),
    b('copy', 'Duplicate', () => ink.duplicateSelection()),
    b('trash', 'Delete', () => ink.deleteSelection(), true),
    b('check', 'Done', () => ink.commitSelection()),
  );
  bar.classList.add('show');
  const body = $('.ed-body').getBoundingClientRect();
  const bw = bar.offsetWidth || 300;
  let top = rect.top - body.top - 54;
  if (top < 6) top = Math.min(body.height - 54, rect.bottom - body.top + 10);
  bar.style.top = top + 'px';
  bar.style.left = Math.max(6, Math.min(body.width - bw - 6, rect.left - body.left)) + 'px';
}

// ----- media
async function insertImage() {
  editor.ensureFocus();
  const r = editor.range;
  const file = await pickFile($('#fileImage'));
  if (!file) return;
  editor.range = r;
  await insertImageFile(file);
}
async function insertImageFile(file) {
  try {
    busy(true, 'Adding image…');
    const blob = await processImage(file);
    const id = await storeMedia(blob);
    if (mode !== 'text') setMode('text');
    if (isPages()) {
      const bmp = await createImageBitmap(blob).catch(() => null);
      const ar = bmp ? bmp.height / bmp.width : 0.75;
      const p = pageCenter(), w = 560;
      await boxes.add({ id: uid(), kind: 'image', pg: p.pg, x: 220, y: Math.max(40, p.y - (w * ar) / 2), w, h: w * ar, blob: id }, { select: true });
      return;
    }
    editor.insertBlock(`<figure class="img" contenteditable="false" data-blob="${id}"><img alt=""></figure><p><br></p>`);
    await editor.hydrate(blobURL);
  } catch (e) { toast('Could not add image'); console.error(e); }
  finally { busy(false); }
}
async function figureTap(fig, e) {
  if (e.target.tagName === 'AUDIO') return;
  if (mode !== 'text') return;
  if (fig.classList.contains('pdfpage')) return; // PDF pages are a background to write on, not tap targets
  fig.classList.add('selected');
  let items;
  if (fig.classList.contains('img')) items = [{ label: 'Small', value: '35%' }, { label: 'Medium', value: '60%' }, { label: 'Full width', value: '100%' }, '-', { label: 'Delete image', icon: 'trash', value: 'del', danger: true }];
  else if (fig.classList.contains('pdfpage')) items = [{ label: 'Delete page', icon: 'trash', value: 'del', danger: true }];
  else items = [{ label: 'Delete recording', icon: 'trash', value: 'del', danger: true }];
  const v = await sheet(null, items);
  fig.classList.remove('selected');
  if (!v) return;
  if (v === 'del') fig.remove();
  else fig.style.width = v;
  markDirty();
}
const recorder = new Recorder();
let recTick = 0;
async function startRecording() {
  editor.ensureFocus();
  const r = editor.range;
  try { await recorder.start(); } catch (e) { toast(e.name === 'NotAllowedError' ? 'Microphone permission was denied' : e.message || 'Cannot record'); return; }
  startRecording.range = r;
  $('#recBar').classList.add('show');
  recTick = setInterval(() => { $('#recTime').textContent = fmtDur(recorder.elapsed()); }, 250);
}
async function stopRecording(cancel) {
  if (!recorder.t0) return;
  clearInterval(recTick);
  $('#recBar').classList.remove('show');
  $('#recTime').textContent = '0:00';
  if (cancel) { recorder.cancel(); return; }
  const { blob, seconds } = await recorder.stop();
  if (!blob.size) { toast('Nothing was recorded'); return; }
  const id = await storeMedia(blob);
  if (mode !== 'text') setMode('text');
  editor.range = startRecording.range;
  editor.insertBlock(`<div class="audio" contenteditable="false" data-blob="${id}" data-dur="${seconds}"><span class="a-ico">🎤</span><audio controls preload="metadata"></audio></div><p><br></p>`);
  await editor.hydrate(blobURL);
}

// ----- PDF
async function pdfPages(file) {
  busy(true, 'Reading PDF…');
  try {
    return await pdfToImages(file, {
      onProgress: (i, n) => busy(true, `Importing page ${i} of ${n}…`),
      askPassword: async (wrong) => { busy(false); const p = await prompt(wrong ? 'Wrong password, try again' : 'This PDF is password protected', '', 'Password'); busy(true, 'Reading PDF…'); return p; },
    });
  } finally { busy(false); }
}
async function pagesHTML(pages) {
  let html = '';
  for (const p of pages) { const id = await storeMedia(p.blob); html += `<figure class="pdfpage" contenteditable="false" data-blob="${id}"><img alt=""></figure>`; }
  return html;
}
async function importPdf() {
  const file = await pickFile($('#filePdf'));
  if (!file) return;
  let pages;
  try { pages = await pdfPages(file); } catch (e) { console.error(e); toast('Could not open this PDF'); return; }
  if (!pages || !pages.length) return;
  const pgs = [];
  for (const p of pages) pgs.push({ id: uid(), tpl: 'plain', h: Math.round((1000 * p.h) / p.w), bg: await storeMedia(p.blob) });
  const note = await newNote({ title: file.name.replace(/\.pdf$/i, ''), layout: 'pages', pages: pgs, html: '', blobs: pgs.map((p) => p.bg) });
  await openNote(note.id, { isNew: true, startMode: 'pen' });
  cur.thumbDirty = true;
}
async function insertPdfHere() {
  const file = await pickFile($('#filePdf'));
  if (!file) return;
  let pages;
  try { pages = await pdfPages(file); } catch (e) { toast('Could not open this PDF'); return; }
  if (!pages || !pages.length) return;
  if (isPages()) {
    for (const p of pages) cur.pages.push({ id: uid(), tpl: 'plain', h: Math.round((1000 * p.h) / p.w), bg: await storeMedia(p.blob) });
    await refreshPages();
    toast(`${pages.length} page${pages.length > 1 ? 's' : ''} added at the end`);
    return;
  }
  const html = await pagesHTML(pages);
  const tpl = h('div', { html: html + '<p><br></p>' });
  editor.el.append(...tpl.childNodes);
  await editor.hydrate(blobURL);
  markDirty();
  toast(`${pages.length} page${pages.length > 1 ? 's' : ''} added at the end`);
}

// ----- export
async function exportNote(kind) {
  if (!cur) return;
  await saveNow();
  const n = cur.note;
  const snap = noteSnapshot();
  const name = safeName($('#titleInput').value || snap.text.split('\n')[0]);
  if (kind === 'txt') {
    const body = [snap.text, n.inkText ? 'Handwriting:\n' + n.inkText : ''].filter(Boolean).join('\n\n');
    await shareOrDownload([new File([($('#titleInput').value ? $('#titleInput').value + '\n\n' : '') + body], name + '.txt', { type: 'text/plain' })]);
    return;
  }
  ink.clearSelection(); boxes.select(null);
  busy(true, 'Preparing pages…');
  try {
    const onProgress = (i, t) => busy(true, `Rendering page ${i} of ${t}…`);
    const pages = isPages()
      ? await renderPages({ pages: cur.pages, strokes: ink.strokes, color: n.paperColor || '#ffffff', sheetOf: (id) => pagesView.sheet(id), onProgress })
      : await renderNote({ liveDoc: $('#doc'), liveEditor: $('#editor'), strokes: ink.strokes, paper: n.paper || 'plain', paperColor: n.paperColor || '#ffffff', onProgress });
    if (kind === 'pdf') {
      busy(true, 'Building PDF…');
      const blob = await canvasesToPDF(pages);
      busy(false);
      await shareOrDownload([new File([blob], name + '.pdf', { type: 'application/pdf' })]);
    } else {
      const files = [];
      for (let i = 0; i < pages.length; i++) {
        const b = await new Promise((r) => pages[i].toBlob(r, 'image/png'));
        files.push(new File([b], pages.length > 1 ? `${name} ${i + 1}.png` : name + '.png', { type: 'image/png' }));
      }
      busy(false);
      await shareOrDownload(files);
    }
  } catch (e) { console.error(e); toast('Export failed: ' + e.message); }
  finally { busy(false); }
}

// ----- editor menu
async function editorMenu() {
  const n = cur.note;
  ink.clearSelection();
  const v = await sheet(null, [
    { label: n.favorite ? 'Remove from favourites' : 'Add to favourites', icon: 'star', value: 'fav' },
    { label: n.locked ? 'Remove lock' : 'Lock note', icon: n.locked ? 'unlock' : 'lock', value: 'lock' },
    { label: 'Move to folder', icon: 'move', value: 'move' },
    { label: isPages() ? 'Page template' : 'Page style', icon: 'paper', value: 'paper' },
    isPages() ? { label: S.settings.twoUp ? 'Pages side by side: on' : 'Pages side by side: off', icon: 'grid', value: 'spread' } : null,
    { label: 'Insert PDF pages', icon: 'pdf', value: 'pdf' },
    '-',
    { label: 'AI tools', icon: 'ai', value: 'ai' },
    { label: 'Share note', icon: 'share', value: 'share' },
    NATIVE ? { label: WINDOWS ? 'Add to Start menu' : 'Add to home screen', icon: 'pin', value: 'pin' } : null,
    '-',
    { label: 'Export as PDF', icon: 'download', value: 'x-pdf' },
    { label: 'Export as image', icon: 'image', value: 'x-png' },
    { label: 'Export as text', icon: 'text', value: 'x-txt' },
    '-',
    { label: 'Note info', icon: 'info', value: 'info' },
    { label: 'Delete note', icon: 'trash', value: 'del', danger: true },
  ].filter(Boolean));
  if (!v || !cur) return;
  if (v === 'ai') return aiMenu();
  if (v === 'share') return shareNote();
  if (v === 'pin') return pinToHome();
  if (v === 'spread') { S.settings.twoUp = !S.settings.twoUp; saveSettings(); layoutDoc(); toast(S.settings.twoUp ? 'Pages side by side in wide windows' : 'Pages one after another'); return; }
  if (v === 'fav') { n.favorite = !n.favorite; await db.put('notes', n); toast(n.favorite ? 'Added to favourites' : 'Removed from favourites'); }
  if (v === 'move') { const f = await chooseFolder(); if (f !== undefined) { n.folderId = f; await db.put('notes', n); toast('Moved'); } }
  if (v === 'paper') { if (isPages()) await templatePicker(pages.visiblePage()); else await paperMenu(); }
  if (v === 'pdf') await insertPdfHere();
  if (v.startsWith('x-')) await exportNote(v.slice(2));
  if (v === 'lock') await toggleLockOpen();
  if (v === 'info') {
    const f = n.folderId && S.folders.find((x) => x.id === n.folderId);
    modal({ title: 'Note info', body: h('div', { class: 'info' },
      h('p', {}, h('b', {}, 'Created: '), new Date(n.created).toLocaleString()),
      h('p', {}, h('b', {}, 'Modified: '), new Date(n.updated).toLocaleString()),
      h('p', {}, h('b', {}, 'Folder: '), f ? f.name : 'None'),
      h('p', {}, h('b', {}, 'Layout: '), isPages() ? `${cur.pages.length} page${cur.pages.length > 1 ? 's' : ''}` : 'Scrolling'),
      h('p', {}, h('b', {}, 'Words: '), String((noteSnapshot().text.match(/\S+/g) || []).length)),
      h('p', {}, h('b', {}, 'Handwriting strokes: '), String(ink.strokes.length)),
      h('p', {}, h('b', {}, 'Handwriting searchable: '), n.inkText ? 'Yes' : ink.strokes.length ? (S.settings.ai.key ? 'After closing the note, when online' : 'Needs AI set up') : '—'),
      h('p', {}, h('b', {}, 'Attachments: '), String(noteSnapshot().blobs.length)),
      h('p', {}, h('b', {}, 'Lock: '), n.locked ? 'Encrypted with your PIN' : 'Not locked')) });
  }
  if (v === 'del') { n.deleted = now(); await db.put('notes', n); cur.dirty = false; popLayer(); toast('Moved to Recently deleted'); }
}
async function toggleLockOpen() {
  const n = cur.note;
  await saveNow(); await saving;
  if (n.locked) {
    const snap = noteSnapshot();
    await decryptBlobs(n.blobs || [], cur.key);
    delete n.enc; n.locked = false;
    Object.assign(n, { html: snap.html, ink: snap.ink, text: snap.text, boxes: snap.boxes, pages: snap.pages });
    await db.put('notes', n);
    cur.key = null; cur.salt = null; cur.thumbDirty = true;
    toast('Lock removed');
  } else {
    const key = await currentKey('Enter PIN to lock');
    if (!key) return;
    const snap = noteSnapshot();
    Object.assign(n, { html: snap.html, ink: snap.ink, text: snap.text, boxes: snap.boxes, pages: snap.pages });
    if (await lockNote(n)) { cur.key = key; cur.salt = S.lock.salt; toast('Note locked'); }
  }
}
async function paperMenu() {
  const n = cur.note;
  const box = h('div', { class: 'paper-pick' });
  const render = () => {
    box.replaceChildren(
      h('div', { class: 'pp-label' }, 'Pattern'),
      h('div', { class: 'pp-row' }, ...Object.entries(PAPERS).map(([k, l]) => h('button', { class: 'pp' + ((n.paper || 'plain') === k ? ' on' : ''), onclick: () => { n.paper = k; setPaper(k, n.paperColor || '#ffffff'); markDirty(); render(); } }, h('span', { class: `pp-sw paper-${k}` }), l))),
      h('div', { class: 'pp-label' }, 'Colour'),
      h('div', { class: 'pp-row' }, ...Object.entries(PAPER_COLORS).map(([c, l]) => h('button', { class: 'pp' + ((n.paperColor || '#ffffff') === c ? ' on' : ''), onclick: () => { n.paperColor = c; setPaper(n.paper || 'plain', c); markDirty(); render(); } }, h('span', { class: 'pp-sw', style: `background:${c}` }), l))));
  };
  render();
  await modal({ title: 'Page style', body: box, buttons: [{ label: 'Done', primary: true, value: true }] });
}

// ---------------------------------------------------------------- AI (Claude API, online)
const aiReady = () => !!(S.settings.ai && S.settings.ai.key);
async function needAI() {
  if (aiReady()) return true;
  const go = await confirm('Set up AI', 'AI tools use the Claude API with your own API key, and need internet. Add the key now?', 'Add key');
  if (go) await aiSettings();
  return aiReady();
}
const aiAsk = (system, content, model) => AI.ask({ key: S.settings.ai.key, model: model || S.settings.ai.model || 'claude-sonnet-5-5', system, content });
function resultDialog(title, text, actions) {
  const ta = h('textarea', { class: 'field ai-out', rows: '10' });
  ta.value = text;
  return modal({ title, body: ta, buttons: [{ label: 'Close', value: null }, { label: 'Copy', value: () => { navigator.clipboard && navigator.clipboard.writeText(ta.value).catch(() => {}); toast('Copied'); return null; } }, ...actions.map((a) => ({ label: a.label, primary: a.primary, value: () => ({ act: a.value, text: ta.value }) }))] });
}
// plain text from the AI -> paragraphs, with runs of "- " lines as bullet lists
function textToHTML(t) {
  let out = '', list = [], para = [];
  const flushP = () => { if (para.length) out += '<p>' + para.map(esc).join('<br>') + '</p>'; para = []; };
  const flushL = () => { if (list.length) out += '<ul>' + list.map((l) => `<li>${esc(l)}</li>`).join('') + '</ul>'; list = []; };
  for (const line of t.split('\n')) {
    const m = line.match(/^\s*[-•*]\s+(.*)$/);
    if (m) { flushP(); list.push(m[1]); }
    else if (!line.trim()) { flushP(); flushL(); }
    else { flushL(); para.push(line); }
  }
  flushP(); flushL();
  return out;
}
async function handwritingImages(limit = 8) {
  return AI.inkRegions(ink.strokes, isPages() ? cur.pages : null).slice(0, limit).map((r) => AI.inkPNG(ink.strokes, r.region, r.pg));
}
async function selectionToText() {
  if (!(await needAI())) return;
  const sel = ink.selection();
  if (!sel) return;
  const pad = 30, [x0, y0, x1, y1] = sel.bb;
  busy(true, 'Reading handwriting…');
  let text;
  try { text = await aiAsk(AI.PROMPTS.transcribe, [AI.imageBlock(AI.inkPNG(sel.strokes, [x0 - pad, y0 - pad, x1 + pad, y1 + pad], sel.pg)), { type: 'text', text: 'Transcribe this.' }]); }
  catch (e) { busy(false); toast(e.message, 3500); return; }
  busy(false);
  if (!text) { toast('No handwriting recognised'); return; }
  const r = await resultDialog('Handwriting to text', text, [{ label: 'Keep both', value: 'keep' }, { label: 'Replace', value: 'replace', primary: true }]);
  if (!r || !r.act) return;
  if (r.act === 'replace') ink.deleteSelection(); else ink.commitSelection();
  if (mode !== 'text') setMode('text');
  await boxes.add({ id: uid(), kind: 'text', pg: sel.pg, x: Math.max(0, x0), y: Math.max(0, y0 + (r.act === 'keep' ? y1 - y0 + 20 : 0)), w: Math.max(300, Math.min(1000 - Math.max(0, x0), x1 - x0 + 60)), html: textToHTML(r.text) }, { select: false });
  updateDocHeight();
}
async function aiMenu() {
  const v = await sheet('AI tools · Claude', [
    { label: 'Convert handwriting to text', icon: 'textbox', value: 'convert' },
    { label: 'Summarise note', icon: 'list', value: 'sum' },
    { label: 'Tidy up formatting', icon: 'align', value: 'fmt' },
    { label: 'Translate note', icon: 'globe', value: 'tr' },
    '-',
    { label: 'AI settings', icon: 'settings', value: 'set' },
  ]);
  if (!v) return;
  if (v === 'set') return aiSettings();
  if (!(await needAI())) return;
  await saveNow();
  const snap = noteSnapshot();
  try {
    if (v === 'convert') {
      const imgs = await handwritingImages(12);
      if (!imgs.length) { toast('There is no handwriting in this note'); return; }
      busy(true, 'Reading handwriting…');
      const parts = [];
      for (let i = 0; i < imgs.length; i++) { busy(true, `Reading handwriting ${i + 1} of ${imgs.length}…`); parts.push(await aiAsk(AI.PROMPTS.transcribe, [AI.imageBlock(imgs[i]), { type: 'text', text: 'Transcribe this.' }])); }
      busy(false);
      const text = parts.filter(Boolean).join('\n\n');
      if (!text) { toast('No handwriting recognised'); return; }
      cur.note.inkText = text;
      const r = await resultDialog('Handwriting to text', text, [{ label: 'Insert into note', value: 'ins', primary: true }]);
      if (r && r.act) await insertAIText(r.text, 'end');
    }
    if (v === 'sum') {
      busy(true, 'Summarising…');
      const imgs = await handwritingImages(6);
      const content = [...imgs.map(AI.imageBlock), { type: 'text', text: `Title: ${$('#titleInput').value || '(none)'}\n\nTyped text:\n${snap.text || '(none)'}\n\n${imgs.length ? 'The images are the handwritten parts of the note.' : ''}` }];
      const out = await aiAsk(AI.PROMPTS.summarise, content);
      busy(false);
      const r = await resultDialog('Summary', out, [{ label: 'Insert at top', value: 'ins', primary: true }]);
      if (r && r.act) await insertAIText(r.text, 'top', 'Summary');
    }
    if (v === 'fmt') {
      if (isPages()) {
        const sel = boxes.selId && boxes.list.find((b) => b.id === boxes.selId && b.kind === 'text');
        if (!sel) { toast('Select a text box to tidy up'); return; }
        busy(true, 'Tidying up…');
        const html = await aiAsk(AI.PROMPTS.format, [{ type: 'text', text: boxes.data().find((b) => b.id === sel.id).html }]);
        busy(false);
        const body = boxes.el(sel.id).querySelector('.box-body');
        body.innerHTML = sanitize(html.replace(/^```html?\s*|```\s*$/g, ''));
        markDirty(); toast('Tidied up');
        return;
      }
      if (!editor.text()) { toast('There is no typed text to tidy up'); return; }
      busy(true, 'Tidying up…');
      const html = sanitize((await aiAsk(AI.PROMPTS.format, [{ type: 'text', text: editor.serialize() }])).replace(/^```html?\s*|```\s*$/g, ''));
      busy(false);
      const prev = h('div', { class: 'ai-preview content', html });
      const ok = await modal({ title: 'Tidied version', body: prev, buttons: [{ label: 'Cancel', value: false }, { label: 'Replace text', value: true, primary: true }] });
      if (ok) {
        setMode('text'); editor.el.focus();
        const r = document.createRange(); r.selectNodeContents(editor.el);
        getSelection().removeAllRanges(); getSelection().addRange(r);
        document.execCommand('insertHTML', false, html); // undoable
        await editor.hydrate(blobURL);
        markDirty();
      }
    }
    if (v === 'tr') {
      const langs = ['English', 'Hindi', 'Bengali', 'Tamil', 'Telugu', 'Marathi', 'Spanish', 'French', 'German', 'Chinese (Simplified)', 'Japanese', 'Arabic'];
      let lang = await sheet('Translate into', [...langs.map((l) => ({ label: l, value: l })), '-', { label: 'Other language…', value: '__other' }]);
      if (lang === '__other') lang = await prompt('Translate into', '', 'Language');
      if (!lang) return;
      busy(true, `Translating into ${lang}…`);
      const imgs = await handwritingImages(6);
      const content = [...imgs.map(AI.imageBlock), { type: 'text', text: `${$('#titleInput').value ? 'Title: ' + $('#titleInput').value + '\n\n' : ''}${snap.text}${imgs.length ? '\n\n(Also translate the handwriting shown in the images, after the typed text.)' : ''}` }];
      const out = await aiAsk(AI.PROMPTS.translate(lang), content);
      busy(false);
      const r = await resultDialog(`Translation · ${lang}`, out, [{ label: 'Save as new note', value: 'new', primary: true }]);
      if (r && r.act) {
        const n = await newNote({ layout: 'scroll', title: `${$('#titleInput').value || 'Note'} (${lang})`, html: textToHTML(r.text), text: r.text, folderId: cur.note.folderId });
        await openNote(n.id, { isNew: true });
      }
    }
  } catch (e) { busy(false); toast(e.message, 3500); }
}
async function insertAIText(text, where, heading) {
  if (mode !== 'text') setMode('text');
  const html = (heading ? `<h2>${esc(heading)}</h2>` : '') + textToHTML(text);
  if (isPages()) {
    let pg, y;
    if (where === 'top') { // a fresh first page, so nothing already written gets covered
      const p = newPage(cur.pages.find((x) => !x.bg) || null);
      cur.pages.unshift(p);
      await refreshPages();
      $('#scroller').scrollTop = 0;
      pg = p.id; y = 60;
    } else { pg = pages.visiblePage(); y = pageCenter().y; }
    await boxes.add({ id: uid(), kind: 'text', pg, x: 60, y, w: 880, html }, { select: false });
  } else if (where === 'top') { editor.el.insertAdjacentHTML('afterbegin', html + '<p><br></p>'); markDirty(); }
  else { editor.el.insertAdjacentHTML('beforeend', html); markDirty(); }
  updateDocHeight();
}
// background indexing: makes handwriting searchable offline afterwards
const indexQueue = [];
let indexing = false;
function queueIndex(id) {
  if (!aiReady() || S.settings.ai.index === false || !navigator.onLine) return;
  if (!indexQueue.includes(id)) indexQueue.push(id);
  if (!indexing) runIndex();
}
async function runIndex() {
  indexing = true;
  while (indexQueue.length) {
    const n = S.notes.find((x) => x.id === indexQueue.shift());
    if (!n || n.locked || n.deleted || !(n.ink || []).length || (cur && cur.note === n)) continue;
    try {
      const strokes = n.ink.map((s) => ({ ...s, bb: s.bb || bbox(s) }));
      const regions = AI.inkRegions(strokes, n.layout === 'pages' ? n.pages : null).slice(0, 20);
      const parts = [];
      for (const r of regions) parts.push(await AI.ask({ key: S.settings.ai.key, model: AI.INDEX_MODEL, system: AI.PROMPTS.transcribe, content: [AI.imageBlock(AI.inkPNG(strokes, r.region, r.pg, 1100)), { type: 'text', text: 'Transcribe this.' }], maxTokens: 2048 }));
      n.inkText = parts.filter(Boolean).join('\n');
      await db.put('notes', n);
    } catch (e) { console.warn('index', e.message); if (/key|401/.test(e.message)) break; }
  }
  indexing = false;
}

// ---------------------------------------------------------------- sharing and home screen
async function shareNote() {
  const n = cur.note;
  if (n.locked) { toast('Remove the lock to share this note'); return; }
  await saveNow(); await saving;
  const blobs = [];
  for (const id of n.blobs || []) { const r = await db.get('blobs', id); if (r && r.data) blobs.push({ id, type: r.type, data: C.b64.from(await r.data.arrayBuffer()) }); }
  const out = { app: 'inkleaf', version: 1, kind: 'note', exported: now(), folders: [], notes: [{ ...n, folderId: null, favorite: false }], blobs };
  const name = safeName(n.title || noteSnapshot().text.split('\n')[0]) + '.inkleaf';
  try { await shareOrDownload([new File([JSON.stringify(out)], name, { type: 'application/json' })]); }
  catch (e) { toast('Share failed: ' + e.message); }
}
async function pinToHome() {
  const n = cur.note;
  await saveNow(); await saving;
  // adaptive icon: 108dp canvas, art kept inside the middle 66dp
  const c = document.createElement('canvas'); c.width = c.height = 216;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#0d6b61'; ctx.fillRect(0, 0, 216, 216);
  ctx.fillStyle = n.paperColor || '#ffffff';
  ctx.fillRect(66, 52, 84, 112);
  if (n.thumb && !n.locked) {
    const im = new Image(); im.src = n.thumb;
    await new Promise((r) => { im.onload = im.onerror = r; });
    ctx.save(); ctx.beginPath(); ctx.rect(66, 52, 84, 112); ctx.clip();
    if (im.naturalWidth) ctx.drawImage(im, 66, 52, 84, (84 * im.naturalHeight) / im.naturalWidth);
    ctx.restore();
  } else {
    ctx.fillStyle = '#0d6b61'; ctx.font = 'bold 54px sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(n.locked ? '🔒' : ((n.title || 'N')[0] || 'N').toUpperCase(), 108, 110);
  }
  const r = N.pinShortcut(n.id, (n.title || 'Note').slice(0, 24), c.toDataURL('image/png').split(',')[1]);
  toast(r === 'created' ? 'Shortcut added to the Start menu and desktop' : r === 'ok' ? 'Confirm on screen to add it to your home screen' : r === 'unsupported' ? 'Your launcher does not support pinned shortcuts' : 'Could not add: ' + r, 3000);
}

// ---------------------------------------------------------------- WebDAV sync
let syncTimer = 0, syncing = null;
function scheduleSync(delay = 4000) {
  if (!S.settings.dav || !S.settings.dav.auto) return;
  clearTimeout(syncTimer);
  syncTimer = setTimeout(() => runSync(false), delay);
}
async function runSync(manual) {
  if (!S.settings.dav) { if (manual) syncSetup(); return; }
  if (syncing) { if (!manual) return false; await syncing.catch(() => {}); } // a manual sync waits for a running one, then runs
  if (!navigator.onLine) { if (manual) toast('No internet connection'); return false; }
  let done;
  syncing = new Promise((r) => { done = r; });
  if (manual) busy(true, 'Syncing…');
  try {
    if (cur) await saveNow();
    const st = await syncNow({
      dav: new Dav(S.settings.dav), db, S, openId: cur ? cur.note.id : null,
      purgeLocal: (list) => purge(list, { tomb: false }), onProgress: (m) => manual && busy(true, m),
    });
    S.lastSync = now();
    if (!cur) renderList();
    const el = document.getElementById('syncStatus'); if (el) el.textContent = fmtDate(S.lastSync);
    if (st.conflicts) toast(`${st.conflicts} note${st.conflicts > 1 ? 's were' : ' was'} changed on two devices. Both versions are kept.`, 5000);
    else if (manual) toast(st.up || st.down || st.removed ? `Synced: ${st.up} sent, ${st.down} received${st.removed ? `, ${st.removed} removed` : ''}` : 'Everything is up to date');
    return true;
  } catch (e) {
    console.warn('sync', e);
    if (manual) toast('Sync failed: ' + e.message, 4000);
    return false;
  } finally { const d = done; syncing = null; d(); if (manual) busy(false); }
}
async function syncSetup() {
  const d = S.settings.dav || { url: '', user: '', pass: '', auto: true };
  const url = h('input', { class: 'field', type: 'url', placeholder: 'https://cloud.example.com/remote.php/dav/files/you/Inkleaf/', value: d.url });
  const user = h('input', { class: 'field', placeholder: 'Username', value: d.user, autocomplete: 'username' });
  const pass = h('input', { class: 'field', type: 'password', placeholder: 'Password or app password', value: d.pass, autocomplete: 'current-password' });
  const auto = h('input', { type: 'checkbox', checked: d.auto !== false });
  const body = h('div', { class: 'form' },
    h('p', {}, 'Sync keeps notes the same on every tablet signed in to the same WebDAV folder. Use an empty folder made for Inkleaf. Locked notes stay encrypted.'),
    h('label', {}, 'Folder address (WebDAV)'), url, h('label', {}, 'Username'), user, h('label', {}, 'Password'), pass,
    h('label', { class: 'toggle' }, auto, h('span', {}, 'Sync automatically')),
    h('p', { class: 'hint' }, 'Nextcloud: Files → ⚙ Settings shows the WebDAV address; add the folder name at the end. Synology, pCloud, Koofr and Yandex Disk work too.'));
  const v = await modal({ title: 'Sync with WebDAV', body, buttons: [S.settings.dav ? { label: 'Turn off', value: 'off', danger: true } : null, { label: 'Cancel', value: null }, { label: 'Save and sync', value: 'save', primary: true }].filter(Boolean) });
  if (v === 'off') { S.settings.dav = null; saveSettings(); renderDrawer(); toast('Sync turned off'); return; }
  if (v !== 'save') return;
  if (!/^https?:\/\//i.test(url.value.trim())) { toast('The folder address must start with https://'); return; }
  const prev = S.settings.dav;
  S.settings.dav = { url: url.value.trim(), user: user.value.trim(), pass: pass.value, auto: auto.checked };
  if (await runSync(true)) { await saveSettings(); renderDrawer(); }
  else S.settings.dav = prev; // a login that doesn't work isn't kept
}

// ---------------------------------------------------------------- AI and biometric settings
async function aiSettings() {
  const a = S.settings.ai || {};
  const key = h('input', { class: 'field', type: 'password', placeholder: 'sk-ant-…', value: a.key || '', autocomplete: 'off' });
  const model = h('select', { class: 'field' }, ...Object.entries(AI.MODELS).map(([k, l]) => h('option', { value: k, selected: (a.model || 'claude-sonnet-5-5') === k }, l)));
  const idx = h('input', { type: 'checkbox', checked: a.index !== false });
  const body = h('div', { class: 'form' },
    h('p', {}, 'AI tools (handwriting to text, summarise, tidy up, translate) run on the Claude API with your own key, so they need internet and are billed to your Anthropic account. A note is sent only when you use an AI tool, or for search indexing if that is on. Locked notes are never sent.'),
    h('label', {}, 'Claude API key'), key,
    h('label', {}, 'Model'), model,
    h('label', { class: 'toggle' }, idx, h('span', {}, 'Make handwriting searchable (reads handwriting in the background after you close a note)')),
    h('p', { class: 'hint' }, 'Create a key at console.anthropic.com → API keys.'));
  const v = await modal({ title: 'AI', body, buttons: [{ label: 'Cancel', value: null }, { label: 'Save', value: true, primary: true }] });
  if (!v) return;
  S.settings.ai = { key: key.value.trim(), model: model.value, index: idx.checked };
  await saveSettings();
  toast(S.settings.ai.key ? 'AI is ready' : 'AI turned off');
}
async function bioToggle(on) {
  if (!on) { S.settings.bioSealed = null; await saveSettings(); toast('Fingerprint and face unlock off'); return; }
  if (!(await ensurePin())) return;
  let pinPlain = null;
  const key = await pinPad({ title: 'Enter your PIN', subtitle: 'Confirm your PIN once to allow fingerprint or face unlock.', check: async (pin) => { const k = await C.tryPin(pin, S.lock); if (k) pinPlain = pin; return k; } });
  if (!key || !pinPlain) return;
  if (!(await N.bioAuth('Confirm fingerprint or face'))) { toast('Not turned on'); return; }
  S.settings.bioSealed = N.seal(pinPlain);
  await saveSettings();
  toast('Locked notes can now open with your fingerprint or face');
}

// ---------------------------------------------------------------- settings / backup
async function settingsDialog() {
  const est = navigator.storage && navigator.storage.estimate ? await navigator.storage.estimate().catch(() => null) : null;
  const persisted = navigator.storage && navigator.storage.persisted ? await navigator.storage.persisted().catch(() => false) : false;
  const body = h('div', { class: 'settings' });
  const row = (ic, label, sub, fn, danger) => h('button', { class: 'set-row' + (danger ? ' danger' : ''), onclick: fn }, h('span', { html: icon(ic) }), h('span', { class: 'txt' }, h('b', {}, label), sub ? h('small', {}, sub) : null));
  let close;
  const done = (fn) => async () => { close(null); await fn(); };
  body.append(
    h('div', { class: 'set-head' }, 'Appearance'),
    h('div', { class: 'seg' }, ...['system', 'light', 'dark'].map((t) => h('button', { class: S.settings.theme === t ? 'on' : '', onclick: (e) => { S.settings.theme = t; saveSettings(); applyTheme(); $$('button', e.target.parentElement).forEach((b) => b.classList.toggle('on', b === e.target)); } }, t[0].toUpperCase() + t.slice(1)))),
    h('label', { class: 'toggle' }, h('input', { type: 'checkbox', checked: S.settings.penOnly, onchange: (e) => { S.settings.penOnly = ink.penOnly = e.target.checked; saveSettings(); } }), h('span', {}, 'Draw with stylus only')),
    h('div', { class: 'row-l' }, 'New notes'),
    h('div', { class: 'seg' }, ...[['pages', 'Pages'], ['scroll', 'Scrolling']].map(([v, l]) => h('button', { class: (S.settings.newLayout || 'scroll') === v ? 'on' : '', onclick: (e) => { S.settings.newLayout = v; saveSettings(); $$('button', e.target.parentElement).forEach((b) => b.classList.toggle('on', b === e.target)); } }, l))),
    h('div', { class: 'set-head' }, 'AI and sync'),
    row('ai', 'AI tools', aiReady() ? `On · ${AI.MODELS[S.settings.ai.model] ? AI.MODELS[S.settings.ai.model].split(' —')[0] : S.settings.ai.model}` : 'Off · needs a Claude API key', done(aiSettings)),
    row('restore', 'Sync', S.settings.dav ? `On · last sync ${S.lastSync ? fmtDate(S.lastSync) : 'not yet'}` : 'Off · WebDAV (Nextcloud, Synology, pCloud…)', done(syncSetup)),
    h('div', { class: 'set-head' }, 'Security'),
    row('lock', S.lock ? 'Change PIN' : 'Create PIN', 'Locked notes are encrypted on this device', done(changePin)),
    NATIVE && N.bioAvailable() ? h('label', { class: 'toggle' }, h('input', { type: 'checkbox', checked: !!S.settings.bioSealed, onchange: (e) => { close(null); bioToggle(e.target.checked); } }), h('span', {}, 'Unlock locked notes with fingerprint or face')) : '',
    S.lock ? row('trash', 'Forgot PIN', 'Deletes all locked notes and removes the PIN', done(forgotPin), true) : '',
    h('div', { class: 'set-head' }, 'Backup'),
    row('backup', 'Export backup', 'Save every note, folder and attachment to one file', done(exportBackup)),
    row('upload', 'Import notes or backup', 'Add notes from a backup or a shared .inkleaf note', done(importBackup)),
    h('div', { class: 'set-head' }, 'Storage'),
    h('p', { class: 'muted' }, est ? `Using ${(est.usage / 1048576).toFixed(1)} MB of ${(est.quota / 1073741824).toFixed(1)} GB available.` : 'Storage size unavailable.', ' ', NATIVE ? 'Notes are stored inside the Inkleaf app.' : persisted ? 'Storage is protected from automatic clearing.' : 'Install the app to protect notes from automatic clearing.'),
    h('p', { class: 'muted small' }, 'Inkleaf 2.1 · Notes stay on this tablet unless you turn on sync or use an AI tool.'),
  );
  modal({ title: 'Settings', body, buttons: [{ label: 'Close', value: null }], onOpen: (_, c) => { close = c; } });
}
async function changePin() {
  if (!S.lock) { if (await ensurePin()) toast('PIN created'); return; }
  const oldKey = await pinPad({ title: 'Current PIN', check: (pin) => C.tryPin(pin, S.lock) });
  if (!oldKey) return;
  let newLock = null;
  let newPin = null;
  const ok = await pinPad({ title: 'New PIN', confirmTwice: true, check: async (pin) => { newLock = await C.makeLock(pin); newPin = pin; return true; } });
  if (!ok) return;
  busy(true, 'Re-encrypting locked notes…');
  try {
    const newKey = C.cachedKey(newLock.salt);
    for (const n of S.notes.filter((x) => x.locked && x.enc.salt === S.lock.salt)) {
      const c = await C.decryptJSON(oldKey, n.enc);
      n.enc = await C.encryptJSON(newKey, newLock.salt, c);
      for (const id of n.blobs || []) {
        const r = await db.get('blobs', id);
        if (r && r.enc && r.enc.salt === S.lock.salt) await db.put('blobs', { id, type: r.type, enc: await C.encryptBytes(newKey, newLock.salt, await C.decryptBytes(oldKey, r.enc)) });
      }
      await db.put('notes', n);
    }
    S.lock = newLock; await db.setMeta('lock', newLock);
    if (S.settings.bioSealed && NATIVE) { try { S.settings.bioSealed = N.seal(newPin); } catch (e) { S.settings.bioSealed = null; } await saveSettings(); }
    toast('PIN changed');
  } finally { busy(false); }
}
async function forgotPin() {
  const locked = S.notes.filter((n) => n.locked);
  if (!(await confirm('Reset PIN?', `This permanently deletes ${locked.length} locked note(s). They cannot be recovered without the PIN.`, 'Delete and reset', true))) return;
  await purge(locked);
  S.lock = null; await db.del('meta', 'lock'); C.forgetKeys();
  S.settings.bioSealed = null; await saveSettings();
  renderList(); toast('PIN removed');
}
async function exportBackup() {
  busy(true, 'Creating backup…');
  try {
    await saveNow();
    const parts = [JSON.stringify({ app: 'inkleaf', version: 1, exported: now(), lock: S.lock || null, folders: S.folders, notes: S.notes.map((n) => n.enc ? { ...n, enc: { ...n.enc, ct: C.b64.from(n.enc.ct) } } : n) }).slice(0, -1), ',"blobs":['];
    const ids = await db.keys('blobs');
    for (let i = 0; i < ids.length; i++) {
      const r = await db.get('blobs', ids[i]);
      const rec = r.enc ? { id: r.id, type: r.type, enc: { ...r.enc, ct: C.b64.from(r.enc.ct) } } : { id: r.id, type: r.type, data: C.b64.from(await r.data.arrayBuffer()) };
      parts.push((i ? ',' : '') + JSON.stringify(rec));
    }
    parts.push(']}');
    const d = new Date();
    await download(new Blob(parts, { type: 'application/json' }), `inkleaf-backup-${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}.json`);
    toast(NATIVE ? 'Backup saved to Downloads/Inkleaf' : 'Backup saved');
  } catch (e) { toast('Backup failed: ' + e.message); }
  finally { busy(false); }
}
async function importBackup() {
  const file = await pickFile($('#fileBackup'));
  if (!file) return;
  busy(true, 'Restoring…');
  try {
    let data;
    try { data = JSON.parse((await file.text()).replace(/^\uFEFF/, '')); }
    catch (e) { throw new Error(file.size ? 'the file is damaged or incomplete' : 'the file is empty'); }
    if (!data || typeof data !== 'object' || data.app !== 'inkleaf') throw new Error('this is not an Inkleaf backup or note');
    const list = (v) => (Array.isArray(v) ? v : []);
    if (!S.lock && data.lock && typeof data.lock === 'object' && data.lock.salt) { S.lock = data.lock; await db.setMeta('lock', S.lock); }
    for (const raw of list(data.folders)) {
      const f = cleanFolder(raw);
      if (f && !S.folders.some((x) => x.id === f.id)) { await db.put('folders', f); S.folders.push(f); }
    }
    // notes first decide which attachments are wanted; damaged entries are skipped, not fatal
    const notes = [];
    let skipped = 0;
    for (const raw of list(data.notes)) {
      let n = null;
      try { if (raw && raw.enc && typeof raw.enc.ct === 'string') raw.enc = { ...raw.enc, ct: C.b64.to(raw.enc.ct) }; n = cleanNote(raw); } catch (e) { n = null; }
      if (!n) { skipped++; continue; }
      if (n.folderId && !S.folders.some((f) => f.id === n.folderId)) n.folderId = null;
      notes.push(n);
    }
    const have = new Set(await db.keys('blobs'));
    for (const b of list(data.blobs)) {
      try {
        if (!b || typeof b.id !== 'string' || have.has(b.id)) continue;
        const type = typeof b.type === 'string' ? b.type.slice(0, 120) : '';
        if (b.enc) await db.put('blobs', { id: b.id, type, enc: { salt: b.enc.salt, iv: b.enc.iv, ct: C.b64.to(b.enc.ct) } });
        else if (typeof b.data === 'string') await db.put('blobs', { id: b.id, type, data: new Blob([C.b64.to(b.data)], { type }) });
      } catch (e) { skipped++; }
    }
    let added = 0;
    for (const n of notes) {
      const ex = S.notes.find((x) => x.id === n.id);
      if (ex && ex.updated >= n.updated) continue;
      await db.put('notes', n);
      if (ex) { Object.keys(ex).forEach((k) => delete ex[k]); Object.assign(ex, n); } else S.notes.push(n);
      added++;
    }
    renderList(); renderDrawer(); scheduleSync();
    const msg = data.kind === 'note' ? (added ? 'Note added' : notes.length ? 'You already have this note' : 'Nothing could be read from this note') : `Restored ${added} note${added === 1 ? '' : 's'}`;
    toast(skipped ? `${msg} (${skipped} damaged item${skipped === 1 ? '' : 's'} skipped)` : msg, skipped ? 4000 : 2200);
  } catch (e) { console.warn(e); toast('Could not restore: ' + e.message, 4000); }
  finally { busy(false); }
}

// ---------------------------------------------------------------- list menus & wiring
async function listMenu() {
  const v = await sheet(null, [
    { label: 'Select notes', icon: 'select', value: 'select' },
    '-',
    { label: 'Sort by date modified', value: 'sort:updated', checked: S.settings.sort === 'updated' },
    { label: 'Sort by date created', value: 'sort:created', checked: S.settings.sort === 'created' },
    { label: 'Sort by title', value: 'sort:title', checked: S.settings.sort === 'title' },
    '-',
    { label: S.settings.layout === 'grid' ? 'List view' : 'Grid view', icon: S.settings.layout === 'grid' ? 'list' : 'grid', value: 'layout' },
    { label: 'Import PDF', icon: 'pdf', value: 'pdf' },
    { label: 'Import notes or backup', icon: 'upload', value: 'import' },
    { label: S.settings.dav ? 'Sync now' : 'Set up sync', icon: 'restore', value: 'sync' },
    { label: 'Settings', icon: 'settings', value: 'settings' },
  ]);
  if (!v) return;
  if (v === 'select') { if (visibleNotes().length) startSelect(null); return; }
  if (v.startsWith('sort:')) S.settings.sort = v.slice(5);
  if (v === 'layout') S.settings.layout = S.settings.layout === 'grid' ? 'list' : 'grid';
  if (v === 'pdf') return importPdf();
  if (v === 'import') return importBackup();
  if (v === 'sync') return runSync(true);
  if (v === 'settings') return settingsDialog();
  saveSettings(); renderList();
}

function wire() {
  const set = (id, ic) => { $(id).innerHTML = icon(ic); };
  set('#btnDrawer', 'menu'); set('#btnSearch', 'search'); set('#btnListMore', 'more'); set('#btnSearchClose', 'close');
  set('#btnSelClose', 'close'); set('#btnSelAll', 'select'); set('#fab', 'plus'); set('#btnSettings', 'settings');
  set('#btnBack', 'back'); set('#btnUndo', 'undo'); set('#btnRedo', 'redo'); set('#btnEdMore', 'more');
  $('#modeText').innerHTML = icon('text', 20) + '<span>Text</span>';
  $('#modePen').innerHTML = icon('pen', 20) + '<span>Draw</span>';

  $('#btnDrawer').onclick = openDrawer;
  $('#drawerBack').onclick = closeDrawer;
  $('#btnSettings').onclick = () => { closeDrawer(); settingsDialog(); };
  $('#btnListMore').onclick = listMenu;
  $('#btnSearch').onclick = () => {
    document.body.classList.add('searching');
    $('#searchInput').focus();
    pushLayer(() => { document.body.classList.remove('searching'); S.search = ''; $('#searchInput').value = ''; renderList(); });
  };
  $('#btnSearchClose').onclick = popLayer;
  $('#searchInput').oninput = (e) => { S.search = e.target.value; renderList(); };
  $('#btnSelClose').onclick = popLayer;
  $('#btnSelAll').onclick = () => { const all = visibleNotes(); if (S.selected.size === all.length) S.selected.clear(); else all.forEach((n) => S.selected.add(n.id)); if (!S.selected.size) popLayer(); else renderList(); };
  // tap: new note in the default layout; long-press: choose
  let fabTimer = 0, fabLong = false;
  $('#fab').addEventListener('pointerdown', () => { fabLong = false; fabTimer = setTimeout(async () => {
    fabLong = true;
    const v = await sheet('New', [{ label: 'Page note', icon: 'paper', value: 'pages' }, { label: 'Scrolling note', icon: 'notes', value: 'scroll' }, { label: 'From PDF', icon: 'pdf', value: 'pdf' }]);
    if (v === 'pdf') return importPdf();
    if (v) { const n = await newNote({ layout: v }); openNote(n.id, { isNew: true }); }
  }, 500); });
  ['pointerup', 'pointerleave', 'pointercancel'].forEach((t) => $('#fab').addEventListener(t, () => clearTimeout(fabTimer)));
  let fabBusy = false;
  $('#fab').onclick = async () => { if (fabLong || fabBusy || cur) return; fabBusy = true; try { const n = await newNote(); await openNote(n.id, { isNew: true }); } finally { fabBusy = false; } };

  $('#btnBack').onclick = () => popLayer();
  $('#btnUndo').addEventListener('pointerdown', (e) => e.preventDefault());
  $('#btnRedo').addEventListener('pointerdown', (e) => e.preventDefault());
  $('#btnUndo').onclick = () => { if (mode === 'pen') ink.undo(); else { editor.ensureFocus(); document.execCommand('undo'); markDirty(); } };
  $('#btnRedo').onclick = () => { if (mode === 'pen') ink.redo(); else { editor.ensureFocus(); document.execCommand('redo'); markDirty(); } };
  $('#btnEdMore').onclick = editorMenu;
  $('#titleInput').addEventListener('input', markDirty);
  $('#titleInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); if (mode === 'text') editor.focus(); else e.target.blur(); } });
  $('#modeText').onclick = () => setMode('text', { focus: true });
  $('#modePen').onclick = () => setMode('pen');
  $('#zoomChip').onclick = () => { const r = $('#scroller').getBoundingClientRect(); setZoom(1, r.left + r.width / 2, r.top + r.height / 2); };
  $('#btnRecStop').onclick = () => stopRecording(false);
  $('#btnRecCancel').onclick = () => stopRecording(true);
  // keyboard shortcuts (tablets with keyboards / desktop)
  document.addEventListener('keydown', (e) => {
    if (!cur) return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && mode === 'pen') { e.preventDefault(); e.shiftKey ? ink.redo() : ink.undo(); }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); saveNow(); toast('Saved'); }
  });
  // text mode: tap below the text puts the caret at the end; on a page, a tap on empty paper starts a text box there
  $('#doc').addEventListener('click', (e) => {
    if (mode !== 'text') return;
    if (isPages()) {
      const sheetEl = e.target.closest('.pg-sheet');
      if (!sheetEl || e.target.closest('.box') || e.target.closest('.sheet-menu')) return;
      if (boxes.selId) { boxes.select(null); return; }
      const r = sheetEl.getBoundingClientRect(), k = DOC_W / r.width;
      addTextBox({ pg: sheetEl.dataset.pg, x: Math.min(1000 - 420, Math.max(0, (e.clientX - r.left) * k - 10)), y: Math.max(0, (e.clientY - r.top) * k - 24) });
      return;
    }
    if (e.target.id === 'doc' || e.target.classList.contains('paper')) editor.focus();
  });
  // checklists inside text boxes behave like in the note body
  document.addEventListener('mousedown', (e) => { const b = e.target.closest && e.target.closest('.box-body'); if (b && editor.onBox(e, b)) e.preventDefault(); });
  document.addEventListener('click', (e) => {
    const b = e.target.closest && e.target.closest('.box-body');
    if (!b) return;
    const li = editor.onBox(e, b);
    if (li) { e.preventDefault(); if (li.dataset.checked) delete li.dataset.checked; else li.dataset.checked = '1'; markDirty(); }
  });
  document.addEventListener('beforeinput', (e) => { const b = e.target.closest && e.target.closest('.box-body'); if (b && e.inputType === 'insertParagraph') setTimeout(() => editor.fixNewItem(b), 0); });
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', applyTheme);
  addEventListener('pagehide', () => saveNow());
  buildTextTools();
}

async function boot() {
  wire();
  S.settings = { ...S.settings, ...((await db.meta('settings')) || {}) };
  applyTheme();
  S.lock = (await db.meta('lock')) || null;
  S.folders = await db.all('folders');
  S.notes = await db.all('notes');
  // purge old trash, then drop attachments no note refers to
  const old = S.notes.filter((n) => n.deleted && now() - n.deleted > TRASH_DAYS * 864e5);
  if (old.length) await purge(old);
  const used = new Set(S.notes.flatMap((n) => n.blobs || []));
  for (const id of await db.keys('blobs')) if (!used.has(id)) await db.del('blobs', id);
  ink.penOnly = S.settings.penOnly;
  renderList();
  db.persist();
  const p = new URLSearchParams(location.search);
  if (p.get('new') === 'note') { history.replaceState({ l: 0 }, '', location.pathname); const n = await newNote(); openNote(n.id, { isNew: true }); }
  if (p.get('new') === 'draw') { history.replaceState({ l: 0 }, '', location.pathname); const n = await newNote({ layout: 'pages' }); openNote(n.id, { isNew: true, startMode: 'pen' }); }
  // a pinned home-screen shortcut opens its note
  window.__openPending = () => { const id = N.takeNote(); if (id && S.notes.some((x) => x.id === id && !x.deleted)) openNote(id); };
  window.__openPending();
  if (S.settings.dav && S.settings.dav.auto) setTimeout(() => runSync(false), 1500);
  setInterval(() => { if (!document.hidden) scheduleSync(0); }, 10 * 60 * 1000);
  addEventListener('online', () => { scheduleSync(1000); for (const n of S.notes) if (!n.inkText && !n.locked && (n.ink || []).length) queueIndex(n.id); });
  if (NATIVE) $('#fileBackup').removeAttribute('accept'); // Android often labels .json files as generic data
  else if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('sw.js').catch(() => {});
  iosSetup();
}
// ---------------------------------------------------------------- iPad (Safari)
const IOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
async function iosSetup() {
  if (!IOS) return;
  // iPadOS ignores user-scalable=no: stop Safari zooming the whole app on a pinch (Inkleaf zooms the page itself)
  for (const t of ['gesturestart', 'gesturechange', 'gestureend']) document.addEventListener(t, (e) => e.preventDefault(), { passive: false });
  const standalone = navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;
  if (standalone || (await db.meta('iosHint'))) return;
  // In a Safari tab, notes are deleted after 7 days without a visit; a home-screen app keeps them
  const hint = h('div', { class: 'ios-hint', role: 'status' },
    h('span', {}, 'Install Inkleaf: tap ', h('b', {}, 'Share'), ', then ', h('b', {}, 'Add to Home Screen'), '. Safari clears notes of sites not used for a week; the home-screen app keeps them.'),
    h('button', { onclick: () => { hint.remove(); db.setMeta('iosHint', 1); } }, 'OK'));
  document.body.append(hint);
}
window.__inkleaf = { S, ink, editor, get cur() { return cur; } };
window.__inkleafSafeName = safeName;
boot();
