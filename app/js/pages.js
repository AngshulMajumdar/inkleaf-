// Page view: fixed-size sheets with templates, one after another down the screen (side by side only if turned on).
import { templateSVG } from './templates.js';
import { icon } from './ui.js';

const GAP = 24, PAD = 16;

export class Pages {
  constructor({ doc, scroller, onPageMenu, onAddPage, resolveBlob }) {
    Object.assign(this, { doc, scroller, onPageMenu, onAddPage, resolveBlob });
    this.pages = []; this.rects = []; this.urls = [];
    this.spreadAllowed = false;
    this.color = '#ffffff';
  }
  dark() { return this.color === '#202124'; }
  async setNote(pages, color) {
    this.revoke();
    // a page without a usable height (older or damaged data) would lay out as nothing and look like a lost note
    for (const pg of pages) if (!(pg.h > 0 && pg.h < 1e5)) pg.h = 1414;
    this.pages = pages;
    this.color = color || '#ffffff';
    this.doc.querySelectorAll('.pg-sheet, .add-page').forEach((n) => n.remove());
    for (const pg of pages) this.doc.append(this.makeSheet(pg));
    const add = document.createElement('button');
    add.className = 'add-page';
    add.innerHTML = icon('plus', 22) + '<span>Add page</span>';
    add.addEventListener('click', () => this.onAddPage(null));
    this.doc.append(add);
    await this.hydrate();
  }
  makeSheet(pg) {
    const s = document.createElement('div');
    s.className = 'pg-sheet';
    s.dataset.pg = pg.id;
    this.paint(s, pg);
    if (pg.bg) { const im = document.createElement('img'); im.className = 'sheet-bg'; im.alt = ''; im.dataset.blob = pg.bg; s.append(im); }
    const boxes = document.createElement('div'); boxes.className = 'boxes'; s.append(boxes);
    const m = document.createElement('button');
    m.className = 'sheet-menu';
    m.setAttribute('aria-label', 'Page options');
    m.addEventListener('click', (e) => { e.stopPropagation(); this.onPageMenu(pg.id); });
    s.append(m);
    return s;
  }
  paint(s, pg) {
    s.style.backgroundColor = pg.color || this.color;
    s.style.backgroundImage = pg.bg || pg.tpl === 'plain' ? 'none' : templateSVG(pg.tpl || 'plain', pg.h, (pg.color || this.color) === '#202124');
    s.classList.toggle('dark', (pg.color || this.color) === '#202124');
  }
  repaint() { for (const pg of this.pages) { const s = this.sheet(pg.id); if (s) this.paint(s, pg); } }
  async hydrate() {
    await Promise.all([...this.doc.querySelectorAll('img.sheet-bg')].map(async (im) => {
      if (im.getAttribute('src')) return;
      try { const u = await this.resolveBlob(im.dataset.blob); im.src = u; this.urls.push(u); } catch (e) { im.closest('.pg-sheet').classList.add('missing'); }
    }));
  }
  revoke() { this.urls.forEach((u) => URL.revokeObjectURL(u)); this.urls = []; }
  clear() { this.revoke(); this.doc.querySelectorAll('.pg-sheet, .add-page').forEach((n) => n.remove()); this.pages = []; this.rects = []; }
  sheet(id) { return this.doc.querySelector(`.pg-sheet[data-pg="${CSS.escape(id)}"]`); }
  boxLayer(id) { const s = this.sheet(id); return s && s.querySelector('.boxes'); }
  isSpread() {
    const W = this.scroller.clientWidth, H = this.scroller.clientHeight;
    return this.spreadAllowed && this.pages.length > 1 && W >= 900 && W > H * 1.15;
  }
  layout(zoom) {
    const W = this.scroller.clientWidth;
    const spread = this.isSpread();
    const avail = Math.max(240, W - PAD * 2);
    const base = spread ? Math.min((avail - GAP) / 2, 760) : Math.min(avail, 900);
    const sw = Math.round(base * zoom);
    const rows = [];
    for (let i = 0; i < this.pages.length; i += spread ? 2 : 1) rows.push(this.pages.slice(i, i + (spread ? 2 : 1)));
    let y = PAD, maxW = 0;
    this.rects = [];
    for (const row of rows) {
      const rowW = row.length * sw + (row.length - 1) * GAP;
      maxW = Math.max(maxW, rowW);
      let rowH = 0;
      row.forEach((pg, i) => { const h = Math.round((sw * pg.h) / 1000); rowH = Math.max(rowH, h); this.rects.push({ pg: pg.id, x: i * (sw + GAP), y, w: sw, h, rowW }); });
      y += rowH + GAP;
    }
    const docW = Math.max(W, maxW + PAD * 2);
    for (const r of this.rects) {
      r.x += Math.round((docW - r.rowW) / 2);
      const s = this.sheet(r.pg);
      if (s) Object.assign(s.style, { left: r.x + 'px', top: r.y + 'px', width: r.w + 'px', height: r.h + 'px' });
    }
    const add = this.doc.querySelector('.add-page');
    if (add) Object.assign(add.style, { top: y + 'px', left: Math.round((docW - Math.min(sw, 360)) / 2) + 'px', width: Math.min(sw, 360) + 'px' });
    this.doc.style.width = docW + 'px';
    this.doc.style.height = y + 70 + PAD + 'px';
    this.doc.style.minHeight = '';
    return { spread, sheetW: sw };
  }
  segments() {
    const d = this.doc.getBoundingClientRect();
    return this.rects.map((r) => ({ pg: r.pg, left: d.left + r.x, top: d.top + r.y, width: r.w, height: r.h }));
  }
  // page under the middle of the viewport (where new things get placed)
  visiblePage() {
    const sc = this.scroller.getBoundingClientRect();
    const cy = sc.top + sc.height / 2, cx = sc.left + sc.width / 2;
    let best = null, bd = Infinity;
    for (const s of this.segments()) {
      const dy = cy < s.top ? s.top - cy : cy > s.top + s.height ? cy - s.top - s.height : 0;
      const dx = cx < s.left ? s.left - cx : cx > s.left + s.width ? cx - s.left - s.width : 0;
      if (dx + dy < bd) { bd = dx + dy; best = s.pg; }
    }
    return best;
  }
  pageIndex(id) { return this.pages.findIndex((p) => p.id === id); }
}
