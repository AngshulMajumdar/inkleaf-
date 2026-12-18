// Boxes that float above the page: text boxes, stickers, images (page notes) and file attachments.
// Positions are in page units (page width = 1000), rendered with cqw so they scale with the page.
import { sanitize } from './editor.js';
import { esc, icon } from './ui.js';

const KB = (n) => (n > 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB');
const FILE_ICON = (mime, name) => /pdf/.test(mime) ? '📄' : /^image/.test(mime) ? '🖼️' : /zip|compressed/.test(mime) ? '🗜️' : /sheet|excel|csv/.test(mime + name) ? '📊' : /word|document/.test(mime) ? '📝' : /presentation|powerpoint/.test(mime) ? '📽️' : '📎';

export class Boxes {
  constructor({ layerFor, onChange, resolveBlob, onOpenFile, editable }) {
    Object.assign(this, { layerFor, onChange, resolveBlob, onOpenFile, editable });
    this.list = []; this.urls = []; this.selId = null;
    document.addEventListener('pointerdown', (e) => {
      if (this.selId && !e.target.closest('.box') && !e.target.closest('.toolbar') && !e.target.closest('.popover') && !e.target.closest('.sheet-back') && !e.target.closest('.modal-back')) this.select(null);
    }, true);
  }
  async load(list) {
    this.revoke();
    document.querySelectorAll('.box').forEach((n) => n.remove());
    this.list = (list || []).map((b) => ({ ...b }));
    this.selId = null;
    for (const b of this.list) this.mount(b);
    await this.hydrate();
  }
  data() {
    for (const b of this.list) if (b.kind === 'text') { const el = this.el(b.id); if (el) b.html = sanitize(el.querySelector('.box-body').innerHTML); }
    return this.list.map((b) => ({ ...b }));
  }
  blobIds() { return this.list.filter((b) => b.blob).map((b) => b.blob); }
  text() {
    return this.data().map((b) => (b.kind === 'text' ? htmlText(b.html) : b.kind === 'file' ? b.name : '')).filter(Boolean).join('\n');
  }
  el(id) { return document.querySelector(`.box[data-id="${CSS.escape(id)}"]`); }
  mount(b) {
    const layer = this.layerFor(b.pg);
    if (!layer) return;
    const el = document.createElement('div');
    el.className = `box box-${b.kind}`;
    el.dataset.id = b.id;
    if (b.kind === 'text') el.innerHTML = `<div class="box-body" spellcheck="true">${sanitize(b.html || '')}</div>`;
    else if (b.kind === 'sticker') el.innerHTML = `<div class="box-sticker">${esc(b.emoji)}</div>`;
    else if (b.kind === 'image') el.innerHTML = '<img alt="">';
    else if (b.kind === 'file') el.innerHTML = `<div class="box-file"><span class="fi">${FILE_ICON(b.mime || '', b.name || '')}</span><span class="fn">${esc(b.name)}</span><span class="fs">${KB(b.size || 0)}</span></div>`;
    el.insertAdjacentHTML('beforeend', `<div class="bh bh-move" aria-label="Move">${icon('move', 16)}</div><div class="bh bh-del" aria-label="Delete">${icon('close', 14)}</div><div class="bh bh-size" aria-label="Resize"></div>`);
    this.place(el, b);
    layer.append(el);
    this.wire(el, b);
    return el;
  }
  place(el, b) {
    el.style.left = b.x / 10 + 'cqw';
    el.style.top = b.y / 10 + 'cqw';
    el.style.width = b.w / 10 + 'cqw';
    if (b.kind === 'sticker' || b.kind === 'image') el.style.height = b.h / 10 + 'cqw'; else el.style.height = '';
    if (b.kind === 'sticker') el.querySelector('.box-sticker').style.fontSize = (b.h / 10) * 0.82 + 'cqw';
  }
  async hydrate() {
    for (const b of this.list) {
      if (b.kind !== 'image') continue;
      const im = this.el(b.id) && this.el(b.id).querySelector('img');
      if (!im || im.getAttribute('src')) continue;
      try { const u = await this.resolveBlob(b.blob); im.src = u; this.urls.push(u); } catch (e) { this.el(b.id).classList.add('missing'); }
    }
  }
  revoke() { this.urls.forEach((u) => URL.revokeObjectURL(u)); this.urls = []; }
  async add(b, { select = true } = {}) {
    this.list.push(b);
    const el = this.mount(b);
    await this.hydrate();
    if (select) this.select(b.id, b.kind === 'text');
    this.onChange();
    return el;
  }
  remove(id) {
    const el = this.el(id);
    if (el) el.remove();
    this.list = this.list.filter((b) => b.id !== id);
    if (this.selId === id) this.selId = null;
    this.onChange();
  }
  removePage(pg) { for (const b of this.list.filter((x) => x.pg === pg)) this.remove(b.id); }
  select(id, focus = false) {
    if (this.selId && this.selId !== id) {
      const old = this.el(this.selId);
      if (old) {
        old.classList.remove('sel');
        const body = old.querySelector('.box-body');
        if (body) {
          body.contentEditable = 'false';
          const b = this.list.find((x) => x.id === this.selId);
          if (b && b.kind === 'text' && !body.textContent.trim() && !body.querySelector('img')) { this.remove(b.id); }
        }
      }
    }
    this.selId = id;
    if (!id) return;
    const el = this.el(id);
    if (!el) return;
    el.classList.add('sel');
    const body = el.querySelector('.box-body');
    if (body) {
      body.contentEditable = 'true';
      if (focus) {
        body.focus();
        const r = document.createRange(); r.selectNodeContents(body); r.collapse(false);
        const s = getSelection(); s.removeAllRanges(); s.addRange(r);
      }
    }
  }
  wire(el, b) {
    const unitsPerPx = () => 1000 / el.parentElement.clientWidth;
    el.addEventListener('pointerdown', (e) => {
      if (!this.editable()) return;
      if (e.target.closest('.bh-del')) { e.preventDefault(); this.remove(b.id); return; }
      const mv = e.target.closest('.bh-move'), sz = e.target.closest('.bh-size');
      const isBody = e.target.closest('.box-body');
      if (this.selId !== b.id) { this.select(b.id, b.kind === 'text'); if (!mv && !sz && b.kind === 'text') return; }
      if (isBody && b.kind === 'text' && !mv && !sz) return; // let the caret go where tapped
      if (b.kind === 'file' && !mv && !sz) { this.tapFile = { b, x: e.clientX, y: e.clientY, t: performance.now() }; }
      e.preventDefault();
      const sx = e.clientX, sy = e.clientY, x0 = b.x, y0 = b.y, w0 = b.w, h0 = b.h || 0, k = unitsPerPx();
      try { el.setPointerCapture(e.pointerId); } catch (_) {}
      const move = (ev) => {
        const dx = (ev.clientX - sx) * k, dy = (ev.clientY - sy) * k;
        if (sz) {
          const nw = Math.max(b.kind === 'text' ? 120 : 40, w0 + dx);
          if (b.kind === 'sticker' || b.kind === 'image') { b.w = nw; b.h = h0 * (nw / w0); } else b.w = nw;
        } else { b.x = Math.max(-b.w * 0.8, Math.min(1000 - b.w * 0.2, x0 + dx)); b.y = Math.max(0, y0 + dy); }
        this.place(el, b);
      };
      const up = (ev) => {
        el.removeEventListener('pointermove', move); el.removeEventListener('pointerup', up); el.removeEventListener('pointercancel', up);
        const t = this.tapFile;
        this.tapFile = null;
        if (t && Math.abs(ev.clientX - t.x) + Math.abs(ev.clientY - t.y) < 8 && b.x === x0 && b.y === y0) this.onOpenFile(b);
        else this.onChange();
      };
      el.addEventListener('pointermove', move); el.addEventListener('pointerup', up); el.addEventListener('pointercancel', up);
    });
    const body = el.querySelector('.box-body');
    if (body) body.addEventListener('input', () => this.onChange());
  }
}

export function htmlText(html) {
  const d = document.createElement('div');
  d.innerHTML = html || '';
  d.querySelectorAll('p,div,li,br,h1,h2,h3').forEach((n) => n.append('\n'));
  return d.textContent.replace(/\n{3,}/g, '\n\n').trim();
}

export const STICKERS = ['⭐', '✅', '❌', '❗', '❓', '💡', '📌', '📎', '🔥', '❤️', '👍', '👎', '🎯', '🚀', '⚠️', '⏰', '📅', '📝', '📚', '🧠', '🔬', '🧪', '📈', '📉', '💰', '🏆', '🎉', '😀', '😂', '😍', '🤔', '😴', '😢', '😡', '🙌', '👏', '✍️', '🖊️', '☕', '🍕', '🌱', '☀️', '🌙', '⚡', '🔑', '🔒', '➡️', '⬅️', '⬆️', '⬇️', '🔁', '✔️'];
