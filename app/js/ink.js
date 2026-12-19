// Handwriting engine. Strokes live in page units: every page (or the single scroll document) is DOC_W units wide,
// so ink stays aligned with the content at any zoom or screen size. A stroke's `g` is its page id (absent in scroll notes).
import { recognize } from './shapes.js';

export const DOC_W = 1000;

const dist2 = (ax, ay, bx, by) => (ax - bx) ** 2 + (ay - by) ** 2;
function segDist2(px, py, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay, l = dx * dx + dy * dy;
  const t = l ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / l)) : 0;
  return dist2(px, py, ax + t * dx, ay + t * dy);
}
function inPoly(x, y, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 2; i < poly.length; j = i, i += 2) {
    const xi = poly[i], yi = poly[i + 1], xj = poly[j], yj = poly[j + 1];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
export function bbox(st) {
  const p = st.p;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (let i = 0; i < p.length; i += 3) {
    if (p[i] < x0) x0 = p[i]; if (p[i] > x1) x1 = p[i];
    if (p[i + 1] < y0) y0 = p[i + 1]; if (p[i + 1] > y1) y1 = p[i + 1];
  }
  const h = st.w * (st.t === 'brush' || st.t === 'fountain' ? 1.2 : 1);
  return [x0 - h, y0 - h, x1 + h, y1 + h];
}
const r1 = (v) => Math.round(v * 10) / 10;
export function makeStroke(t, c, w, p, g) {
  const st = { t, c, w, p: p.map((v, i) => (i % 3 === 2 ? Math.round(v * 100) / 100 : r1(v))) };
  if (g != null) st.g = g;
  st.bb = bbox(st);
  return st;
}
const sameG = (st, g) => (st.g == null ? g == null : st.g === g);

// width factor from pressure
const pf = (t, pr) => (t === 'pen' ? 0.25 + 1.3 * pr : t === 'pencil' ? 0.55 + 0.7 * pr : t === 'fountain' ? 0.15 + 1.7 * pr : t === 'brush' ? 0.35 + 1.3 * pr : 1);
const NIB = [Math.cos(-Math.PI / 4), Math.sin(-Math.PI / 4)]; // calligraphy nib at 45°

export function drawStroke(ctx, st, tx = 0, ty = 0, k = 1, ox = 0, oy = 0) {
  const p = st.p, n = p.length / 3;
  const X = (i) => (p[i * 3] - ox) * k + ox + tx;
  const Y = (i) => (p[i * 3 + 1] - oy) * k + oy + ty;
  const P = (i) => p[i * 3 + 2];
  const w = st.w * k;
  ctx.save();
  ctx.strokeStyle = ctx.fillStyle = st.c;
  ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  if (st.t === 'hl') { ctx.globalAlpha = 0.38; ctx.lineCap = 'square'; }
  if (st.t === 'pencil') ctx.globalAlpha = 0.82;
  if (n === 1) {
    ctx.beginPath(); ctx.arc(X(0), Y(0), (w * pf(st.t, P(0))) / 2, 0, Math.PI * 2); ctx.fill();
  } else if (st.t === 'hl' || st.t === 'marker') {
    ctx.lineWidth = w;
    ctx.beginPath(); ctx.moveTo(X(0), Y(0));
    for (let i = 1; i < n - 1; i++) ctx.quadraticCurveTo(X(i), Y(i), (X(i) + X(i + 1)) / 2, (Y(i) + Y(i + 1)) / 2);
    ctx.lineTo(X(n - 1), Y(n - 1)); ctx.stroke();
  } else if (st.t === 'fountain') {
    // filled outline: pressure-driven width, tapered entry and exit
    const L = [], R = [];
    const taper = (i) => Math.min(1, 0.3 + 0.7 * Math.min(i, n - 1 - i) / 5);
    for (let i = 0; i < n; i++) {
      const a = Math.max(0, i - 1), b = Math.min(n - 1, i + 1);
      let nx = -(Y(b) - Y(a)), ny = X(b) - X(a);
      const len = Math.hypot(nx, ny) || 1; nx /= len; ny /= len;
      const hw = (w / 2) * pf('fountain', P(i)) * taper(i);
      L.push([X(i) + nx * hw, Y(i) + ny * hw]); R.push([X(i) - nx * hw, Y(i) - ny * hw]);
    }
    ctx.beginPath();
    ctx.moveTo(L[0][0], L[0][1]);
    for (let i = 1; i < n; i++) ctx.lineTo(L[i][0], L[i][1]);
    for (let i = n - 1; i >= 0; i--) ctx.lineTo(R[i][0], R[i][1]);
    ctx.closePath(); ctx.fill();
  } else if (st.t === 'brush') {
    // calligraphy: a flat nib swept along the path, thick across the nib, thin along it
    for (let i = 0; i < n - 1; i++) {
      const h0 = (w / 2) * pf('brush', P(i)), h1 = (w / 2) * pf('brush', P(i + 1));
      ctx.beginPath();
      ctx.moveTo(X(i) + NIB[0] * h0, Y(i) + NIB[1] * h0);
      ctx.lineTo(X(i + 1) + NIB[0] * h1, Y(i + 1) + NIB[1] * h1);
      ctx.lineTo(X(i + 1) - NIB[0] * h1, Y(i + 1) - NIB[1] * h1);
      ctx.lineTo(X(i) - NIB[0] * h0, Y(i) - NIB[1] * h0);
      ctx.closePath(); ctx.fill();
    }
    ctx.lineWidth = Math.max(0.6, w * 0.1);
    ctx.beginPath(); ctx.moveTo(X(0), Y(0)); for (let i = 1; i < n; i++) ctx.lineTo(X(i), Y(i)); ctx.stroke();
  } else {
    let mx = X(0), my = Y(0);
    for (let i = 1; i < n; i++) {
      const nx = i < n - 1 ? (X(i) + X(i + 1)) / 2 : X(i);
      const ny = i < n - 1 ? (Y(i) + Y(i + 1)) / 2 : Y(i);
      ctx.lineWidth = w * pf(st.t, (P(i) + P(i - 1)) / 2);
      ctx.beginPath(); ctx.moveTo(mx, my); ctx.quadraticCurveTo(X(i), Y(i), nx, ny); ctx.stroke();
      mx = nx; my = ny;
    }
  }
  ctx.restore();
}

export const DRAW_TOOLS = ['pen', 'fountain', 'brush', 'pencil', 'marker', 'hl'];

export class Ink {
  constructor({ canvas, scroller, getSegments, onChange, onSelection, onZoom, onPenDetected, onShape, hitTest }) {
    Object.assign(this, { canvas, scroller, getSegments, onChange, onSelection, onZoom, onPenDetected, onShape, hitTest });
    this.ctx = canvas.getContext('2d');
    this.base = document.createElement('canvas');
    this.bctx = this.base.getContext('2d');
    this.strokes = [];
    this.undoStack = []; this.redoStack = [];
    this.tool = 'pen';
    this.color = '#1a1a1a';
    this.sizes = { pen: 6, fountain: 7, brush: 12, pencil: 5, marker: 10, hl: 44, eraser: 26 };
    this.eraserMode = 'stroke';
    this.autoShape = false;
    this.sideButton = 'eraser';
    this.enabled = false;
    this.penOnly = false;
    this.touches = new Map();
    this.cur = null; this.sel = null; this.hover = null;
    this.baseDirty = true; this.raf = 0;
    this.bind();
    new ResizeObserver(() => this.invalidate()).observe(scroller);
    scroller.addEventListener('scroll', () => this.invalidate(), { passive: true });
  }

  load(strokes) {
    // skip strokes a damaged file could carry (missing points, non-numbers) instead of failing to draw the page
    this.strokes = (Array.isArray(strokes) ? strokes : []).filter((s) => s && Array.isArray(s.p) && s.p.length >= 3 && s.p.every(Number.isFinite)).map((s) => (s.bb ? s : { ...s, bb: bbox(s) }));
    this.undoStack = []; this.redoStack = [];
    this.sel = null; this.cur = null;
    this.invalidate();
  }
  data() { return this.strokes.map(({ t, c, w, p, g }) => (g != null ? { t, c, w, p, g } : { t, c, w, p })); }
  maxY() { let m = 0; for (const s of this.strokes) if (s.g == null && s.bb[3] > m) m = s.bb[3]; return m; }
  setEnabled(on) { this.enabled = on; this.canvas.classList.toggle('active', on); if (!on) { this.clearSelection(); this.hover = null; this.request(); } }

  // ---------- geometry ----------
  segs() {
    const cr = this.canvas.getBoundingClientRect();
    return { cr, list: this.getSegments().map((s) => ({ ...s, s: s.width / DOC_W, ox: s.left - cr.left, oy: s.top - cr.top })) };
  }
  segAt(x, y, S = this.segs()) {
    let best = null, bd = Infinity;
    for (const g of S.list) {
      const dx = x < g.left ? g.left - x : x > g.left + g.width ? x - g.left - g.width : 0;
      const dy = y < g.top ? g.top - y : y > g.top + g.height ? y - g.top - g.height : 0;
      const d = dx + dy;
      if (d < bd) { bd = d; best = g; }
    }
    return { seg: best, inside: bd === 0 };
  }
  toPage(e, seg) { return [(e.clientX - seg.left) / seg.s, (e.clientY - seg.top) / seg.s]; }

  // ---------- rendering ----------
  invalidate() { this.baseDirty = true; this.request(); }
  request() { if (!this.raf) this.raf = requestAnimationFrame(() => { this.raf = 0; this.render(); }); }
  sizeCanvas(c, w, h, dpr) {
    const W = Math.max(1, Math.round(w * dpr)), H = Math.max(1, Math.round(h * dpr));
    if (c.width !== W || c.height !== H) { c.width = W; c.height = H; }
  }
  forSeg(ctx, g, dpr, cr, fn) {
    if (g.ox > cr.width || g.oy > cr.height || g.ox + g.width < 0 || g.oy + g.height < 0) return;
    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.beginPath(); ctx.rect(g.ox, g.oy, g.width, g.height); ctx.clip();
    ctx.setTransform(dpr * g.s, 0, 0, dpr * g.s, dpr * g.ox, dpr * g.oy);
    fn([-g.ox / g.s, -g.oy / g.s, (cr.width - g.ox) / g.s, (cr.height - g.oy) / g.s]);
    ctx.restore();
  }
  render() {
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    const S = this.segs(), cr = S.cr;
    this.sizeCanvas(this.canvas, cr.width, cr.height, dpr);
    const sel = this.sel;
    if (this.baseDirty) {
      this.sizeCanvas(this.base, cr.width, cr.height, dpr);
      const b = this.bctx;
      b.setTransform(1, 0, 0, 1, 0, 0);
      b.clearRect(0, 0, this.base.width, this.base.height);
      for (const g of S.list) {
        this.forSeg(b, g, dpr, cr, (vis) => {
          for (const st of this.strokes) {
            if (!sameG(st, g.pg) || (sel && sel.set.has(st))) continue;
            const bb = st.bb;
            if (bb[2] < vis[0] || bb[0] > vis[2] || bb[3] < vis[1] || bb[1] > vis[3]) continue;
            drawStroke(b, st);
          }
        });
      }
      this.baseDirty = false;
    }
    const c = this.ctx;
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.clearRect(0, 0, this.canvas.width, this.canvas.height);
    c.drawImage(this.base, 0, 0);
    const segOf = (pg) => S.list.find((g) => (g.pg == null ? pg == null : g.pg === pg));
    if (sel) {
      const g = segOf(sel.pg);
      if (g) this.forSeg(c, g, dpr, cr, () => {
        const { dx, dy, k } = sel, [x0, y0] = sel.bb;
        for (const st of sel.set) drawStroke(c, st, dx, dy, k, x0, y0);
        const bx0 = x0 + dx, by0 = y0 + dy, bx1 = x0 + (sel.bb[2] - x0) * k + dx, by1 = y0 + (sel.bb[3] - y0) * k + dy;
        c.lineWidth = 1.5 / g.s; c.setLineDash([6 / g.s, 5 / g.s]); c.strokeStyle = '#0d6b61';
        c.strokeRect(bx0, by0, bx1 - bx0, by1 - by0);
        c.setLineDash([]); c.fillStyle = '#fff';
        c.beginPath(); c.arc(bx1, by1, 9 / g.s, 0, Math.PI * 2); c.fill(); c.stroke();
      });
    }
    const cur = this.cur;
    if (cur && cur.seg) {
      const g = segOf(cur.seg.pg) || cur.seg;
      this.forSeg(c, g, dpr, cr, () => {
        if (cur.lasso) {
          const p = cur.lasso;
          c.lineWidth = 1.5 / g.s; c.setLineDash([5 / g.s, 4 / g.s]); c.strokeStyle = '#0d6b61'; c.fillStyle = 'rgba(13,107,97,0.07)';
          c.beginPath(); for (let i = 0; i < p.length; i += 2) i ? c.lineTo(p[i], p[i + 1]) : c.moveTo(p[i], p[i + 1]);
          c.closePath(); c.fill(); c.stroke();
        } else if (cur.eraser) {
          const [x, y] = cur.eraser;
          c.lineWidth = 1.2 / g.s; c.strokeStyle = '#888';
          c.beginPath(); c.arc(x, y, this.sizes.eraser, 0, Math.PI * 2); c.stroke();
        } else if (cur.stroke) {
          const st = cur.pred && cur.pred.length && !cur.shaped ? { ...cur.stroke, p: cur.stroke.p.concat(cur.pred) } : cur.stroke;
          drawStroke(c, st);
        }
      });
    }
    if (this.hover && !cur) {
      const h = this.hover, g = segOf(h.pg);
      if (g) this.forSeg(c, g, dpr, cr, () => {
        const er = h.eraser || this.tool === 'eraser';
        const r = er ? this.sizes.eraser : Math.max(2.5, (this.sizes[this.tool] || 6) / 2);
        c.lineWidth = 1.2 / g.s;
        c.strokeStyle = er ? '#888' : this.color === '#ffffff' ? '#999' : this.color;
        c.fillStyle = er || this.tool === 'lasso' ? 'transparent' : this.color;
        c.globalAlpha = 0.55;
        c.beginPath(); c.arc(h.x, h.y, r, 0, Math.PI * 2);
        if (!er && this.tool !== 'lasso') c.fill();
        c.stroke();
      });
    }
  }

  // ---------- input ----------
  bind() {
    const cv = this.canvas;
    cv.addEventListener('pointerdown', (e) => this.down(e));
    cv.addEventListener('pointermove', (e) => this.move(e));
    cv.addEventListener('pointerup', (e) => this.up(e));
    cv.addEventListener('pointercancel', (e) => this.up(e, true));
    cv.addEventListener('pointerleave', (e) => { if (e.pointerType === 'pen' && this.hover) { this.hover = null; this.request(); } });
    cv.addEventListener('contextmenu', (e) => e.preventDefault());
  }
  toolFor(e, atDown) {
    if (e.pointerType === 'pen') {
      if (e.button === 5 || (e.buttons & 32)) return 'eraser'; // eraser end of the stylus
      // barrel button: browsers report it as buttons&2; Android WebView does not, so the app shell tells us
      const nat = atDown && window.InkleafNative && window.InkleafNative.penButton ? +window.InkleafNative.penButton() || 0 : 0;
      if ((e.button === 2 || (e.buttons & 2) || nat) && this.sideButton !== 'none') return this.sideButton;
    }
    return this.tool;
  }
  down(e) {
    if (!this.enabled) return;
    e.preventDefault();
    if (e.pointerType === 'pen') { this.lastPen = performance.now(); if (!this.penSeen) { this.penSeen = true; this.onPenDetected && this.onPenDetected(); } }
    if (e.pointerType === 'touch') {
      // palm rejection: ignore touches while the pen is in use or just lifted
      if (this.lastPen && performance.now() - this.lastPen < 400 && this.cur) return;
      this.touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
      try { this.canvas.setPointerCapture(e.pointerId); } catch (_) {}
      if (this.touches.size === 2) { if (this.cur && this.cur.touch) { this.cur = null; this.request(); } this.startGesture(); return; }
      if (this.touches.size > 2 || this.gesture) return;
      if (this.penOnly) { this.startGesture(); return; }
    } else if (e.pointerType === 'mouse' && e.button !== 0) return;
    if (this.hitTest && this.hitTest(e)) return; // page buttons under the canvas (page menu, add page)
    const S = this.segs();
    const { seg, inside } = this.segAt(e.clientX, e.clientY, S);
    if (!seg) return;
    if (!inside && seg.pg != null) { // between pages: pan instead of drawing
      if (e.pointerType === 'touch') this.startGesture();
      return;
    }
    try { this.canvas.setPointerCapture(e.pointerId); } catch (_) {}
    const [x, y] = this.toPage(e, seg);
    const pr = e.pointerType === 'pen' ? e.pressure || 0.5 : 0.5;
    const tool = this.toolFor(e, true);
    const cur = { id: e.pointerId, touch: e.pointerType === 'touch', seg, tool };
    this.hover = null;
    if (tool === 'lasso') {
      if (this.sel && this.sel.pg === seg.pg) {
        const s = this.sel;
        const x1 = s.bb[0] + (s.bb[2] - s.bb[0]) * s.k + s.dx, y1 = s.bb[1] + (s.bb[3] - s.bb[1]) * s.k + s.dy;
        const hit = 26 / seg.s;
        if (dist2(x, y, x1, y1) < hit * hit) cur.scale = { x0: s.bb[0] + s.dx, y0: s.bb[1] + s.dy, w: s.bb[2] - s.bb[0], h: s.bb[3] - s.bb[1] };
        else if (x > s.bb[0] + s.dx && x < x1 && y > s.bb[1] + s.dy && y < y1) cur.drag = { sx: x, sy: y, dx0: s.dx, dy0: s.dy };
        else { this.commitSelection(); cur.lasso = [x, y]; }
      } else { if (this.sel) this.commitSelection(); cur.lasso = [x, y]; }
    } else if (tool === 'eraser') {
      cur.eraser = [x, y]; cur.before = this.strokes.slice(); cur.changed = false;
      this.eraseAt(x, y, x, y, cur);
    } else {
      cur.stroke = { t: tool, c: tool === 'hl' ? this.hlColor || this.color : this.color, w: this.sizes[tool], p: [x, y, pr] };
      cur.lastMove = performance.now();
      this.armShape(cur);
    }
    this.cur = cur;
    this.request();
  }
  armShape(cur) {
    clearTimeout(this.shapeTimer);
    this.shapeTimer = setTimeout(() => {
      if (this.cur !== cur || !cur.stroke || cur.shaped || cur.stroke.p.length < 12) return;
      const r = recognize(cur.stroke.p);
      if (!r) return;
      cur.stroke.p = r.p; cur.shaped = r.kind; cur.pred = null;
      if (navigator.vibrate) navigator.vibrate(12);
      this.onShape && this.onShape(r.kind);
      this.request();
    }, 550);
  }
  move(e) {
    if (!this.enabled) return;
    if (e.pointerType === 'touch' && this.touches.has(e.pointerId)) {
      this.touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (this.gesture) { this.updateGesture(); return; }
    }
    const cur = this.cur;
    if (!cur) {
      if (e.pointerType === 'pen' && !e.buttons) { // hover preview
        const { seg, inside } = this.segAt(e.clientX, e.clientY);
        if (seg && inside) { const [x, y] = this.toPage(e, seg); this.hover = { x, y, pg: seg.pg, eraser: this.toolFor(e) === 'eraser' }; this.lastPen = performance.now(); this.request(); }
      }
      return;
    }
    if (cur.id !== e.pointerId) return;
    e.preventDefault();
    const evs = e.getCoalescedEvents ? e.getCoalescedEvents() : [];
    for (const ev of evs.length ? evs : [e]) {
      const [x, y] = this.toPage(ev, cur.seg);
      if (cur.stroke) {
        if (cur.shaped) continue;
        const p = cur.stroke.p;
        if (dist2(x, y, p[p.length - 3], p[p.length - 2]) < 0.8) continue;
        p.push(x, y, ev.pointerType === 'pen' ? ev.pressure || 0.5 : 0.5);
        if (dist2(x, y, p[0], p[1]) > 4) this.armShape(cur);
      } else if (cur.lasso) cur.lasso.push(x, y);
      else if (cur.eraser) { const [px, py] = cur.eraser; this.eraseAt(px, py, x, y, cur); cur.eraser = [x, y]; }
      else if (cur.drag) { this.sel.dx = cur.drag.dx0 + x - cur.drag.sx; this.sel.dy = cur.drag.dy0 + y - cur.drag.sy; }
      else if (cur.scale) {
        const sc = cur.scale;
        this.sel.k = Math.max(0.15, Math.min(8, Math.max((x - sc.x0) / (sc.w || 1), (y - sc.y0) / (sc.h || 1))));
      }
    }
    if (cur.stroke && !cur.shaped && e.getPredictedEvents) {
      cur.pred = [];
      for (const pe of e.getPredictedEvents().slice(0, 2)) { const [x, y] = this.toPage(pe, cur.seg); cur.pred.push(x, y, pe.pressure || 0.5); }
    }
    this.request();
  }
  up(e, cancelled) {
    if (e.pointerType === 'pen') this.lastPen = performance.now();
    if (e.pointerType === 'touch') {
      this.touches.delete(e.pointerId);
      if (this.gesture) { if (this.touches.size === 0) this.gesture = null; else this.startGesture(); return; }
    }
    const cur = this.cur;
    if (!cur || cur.id !== e.pointerId) return;
    clearTimeout(this.shapeTimer);
    this.cur = null;
    if (cur.stroke && !cancelled) {
      const s = cur.stroke;
      if (this.autoShape && !cur.shaped && s.p.length >= 12) { const r = recognize(s.p, { strict: true }); if (r) { s.p = r.p; this.onShape && this.onShape(r.kind); } }
      this.pushUndo();
      this.strokes = this.strokes.concat([makeStroke(s.t, s.c, s.w, s.p, cur.seg.pg)]);
      this.changed();
    } else if (cur.eraser) {
      if (cur.changed) { this.undoStack.push(cur.before); this.redoStack = []; this.changed(); } else this.request();
    } else if (cur.lasso) this.finishLasso(cur.lasso, cur.seg.pg);
    else if (cur.drag || cur.scale) { this.request(); this.onSelection && this.onSelection(this.selRect()); }
    else this.request();
  }

  // ---------- touch gestures ----------
  startGesture() {
    const pts = [...this.touches.values()];
    const mid = pts.reduce((a, p) => [a[0] + p.x / pts.length, a[1] + p.y / pts.length], [0, 0]);
    const d = pts.length > 1 ? Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y) : 0;
    this.gesture = { mid, d, n: pts.length };
  }
  updateGesture() {
    const g = this.gesture, pts = [...this.touches.values()];
    if (pts.length !== g.n) { this.startGesture(); return; }
    const mid = pts.reduce((a, p) => [a[0] + p.x / pts.length, a[1] + p.y / pts.length], [0, 0]);
    this.scroller.scrollLeft -= mid[0] - g.mid[0];
    this.scroller.scrollTop -= mid[1] - g.mid[1];
    if (pts.length > 1 && g.d > 0) {
      const d = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y), ratio = d / g.d;
      if (Math.abs(ratio - 1) > 0.02) { this.onZoom && this.onZoom(ratio, mid[0], mid[1]); g.d = d; }
    }
    g.mid = mid;
  }

  // ---------- eraser ----------
  eraseAt(ax, ay, bx, by, cur) {
    const r = this.sizes.eraser, pg = cur.seg.pg;
    const steps = Math.max(1, Math.ceil(Math.sqrt(dist2(ax, ay, bx, by)) / (r / 2)));
    let out = null;
    const src = this.strokes;
    const minx = Math.min(ax, bx) - r, maxx = Math.max(ax, bx) + r, miny = Math.min(ay, by) - r, maxy = Math.max(ay, by) + r;
    for (let si = 0; si < src.length; si++) {
      const st = src[si], bb = st.bb;
      if (!sameG(st, pg) || bb[2] < minx || bb[0] > maxx || bb[3] < miny || bb[1] > maxy) { if (out) out.push(st); continue; }
      const p = st.p, n = p.length / 3, rr = (r + st.w / 2) ** 2;
      if (this.eraserMode === 'stroke') {
        let hit = false;
        for (let i = 0; i < n && !hit; i++) {
          const x0 = p[i * 3], y0 = p[i * 3 + 1], x1 = i < n - 1 ? p[i * 3 + 3] : x0, y1 = i < n - 1 ? p[i * 3 + 4] : y0;
          for (let k = 0; k <= steps && !hit; k++) { const ex = ax + ((bx - ax) * k) / steps, ey = ay + ((by - ay) * k) / steps; if (segDist2(ex, ey, x0, y0, x1, y1) < rr) hit = true; }
        }
        if (hit) { if (!out) out = src.slice(0, si); cur.changed = true; } else if (out) out.push(st);
      } else {
        const keep = new Array(n).fill(true);
        let any = false;
        for (let i = 0; i < n; i++) for (let k = 0; k <= steps; k++) {
          const ex = ax + ((bx - ax) * k) / steps, ey = ay + ((by - ay) * k) / steps;
          if (dist2(ex, ey, p[i * 3], p[i * 3 + 1]) < rr) { keep[i] = false; any = true; break; }
        }
        if (!any) { if (out) out.push(st); continue; }
        if (!out) out = src.slice(0, si);
        cur.changed = true;
        let run = [];
        for (let i = 0; i <= n; i++) {
          if (i < n && keep[i]) run.push(p[i * 3], p[i * 3 + 1], p[i * 3 + 2]);
          else { if (run.length >= 6) out.push(makeStroke(st.t, st.c, st.w, run, st.g)); run = []; }
        }
      }
    }
    if (out) { this.strokes = out; this.baseDirty = true; }
  }

  // ---------- lasso selection ----------
  finishLasso(poly, pg) {
    if (poly.length < 6) { this.request(); return; }
    const set = new Set();
    for (const st of this.strokes) {
      if (!sameG(st, pg)) continue;
      const p = st.p, n = p.length / 3, step = Math.max(1, Math.floor(n / 24));
      let inside = 0, total = 0;
      for (let i = 0; i < n; i += step) { total++; if (inPoly(p[i * 3], p[i * 3 + 1], poly)) inside++; }
      if (inside / total >= 0.5) set.add(st);
    }
    if (!set.size) { this.request(); return; }
    this.sel = { set, bb: unionBB(set), dx: 0, dy: 0, k: 1, pg };
    this.invalidate();
    this.onSelection && this.onSelection(this.selRect());
  }
  selRect() {
    if (!this.sel) return null;
    const s = this.sel, S = this.segs();
    const g = S.list.find((x) => (x.pg == null ? s.pg == null : x.pg === s.pg));
    if (!g) return null;
    return {
      left: g.left + (s.bb[0] + s.dx) * g.s, top: g.top + (s.bb[1] + s.dy) * g.s,
      right: g.left + (s.bb[0] + (s.bb[2] - s.bb[0]) * s.k + s.dx) * g.s,
      bottom: g.top + (s.bb[1] + (s.bb[3] - s.bb[1]) * s.k + s.dy) * g.s,
    };
  }
  // selection in final page coordinates (for converting to text)
  selection() {
    if (!this.sel) return null;
    const s = this.sel;
    const strokes = [];
    const [ox, oy] = s.bb;
    for (const st of s.set) {
      const p = st.p.slice();
      for (let i = 0; i < p.length; i += 3) { p[i] = (p[i] - ox) * s.k + ox + s.dx; p[i + 1] = (p[i + 1] - oy) * s.k + oy + s.dy; }
      strokes.push(makeStroke(st.t, st.c, st.w * s.k, p, st.g));
    }
    return { strokes, bb: unionBB(strokes), pg: s.pg };
  }
  transformSel(fn) {
    const s = this.sel, [ox, oy] = s.bb, out = [];
    for (const st of this.strokes) {
      if (!s.set.has(st)) { out.push(st); continue; }
      const p = st.p.slice();
      for (let i = 0; i < p.length; i += 3) { p[i] = (p[i] - ox) * s.k + ox + s.dx; p[i + 1] = (p[i + 1] - oy) * s.k + oy + s.dy; }
      const ns = fn(makeStroke(st.t, st.c, st.w * s.k, p, st.g));
      if (ns) out.push(ns);
    }
    return out;
  }
  commitSelection() {
    const s = this.sel;
    if (!s) return;
    if (s.dx || s.dy || s.k !== 1) { this.pushUndo(); this.strokes = this.transformSel((x) => x); this.sel = null; this.changed(); }
    else { this.sel = null; this.invalidate(); }
    this.onSelection && this.onSelection(null);
  }
  clearSelection() { if (this.sel) this.commitSelection(); }
  deleteSelection() {
    if (!this.sel) return;
    this.pushUndo();
    this.strokes = this.strokes.filter((st) => !this.sel.set.has(st));
    this.sel = null; this.changed();
    this.onSelection && this.onSelection(null);
  }
  recolorSelection(color) {
    if (!this.sel) return;
    this.pushUndo();
    const set = new Set(), pg = this.sel.pg;
    this.strokes = this.transformSel((st) => { st.c = color; set.add(st); return st; });
    this.sel = { set, bb: unionBB(set), dx: 0, dy: 0, k: 1, pg };
    this.changed();
  }
  duplicateSelection() {
    if (!this.sel) return;
    this.pushUndo();
    const s = this.sel, old = this.strokes, moved = this.transformSel((x) => x), copies = new Set();
    // transformSel keeps order and length, so moved[i] is the transformed version of old[i]
    const result = [];
    old.forEach((st, i) => {
      result.push(moved[i]);
      if (s.set.has(st)) {
        const p = moved[i].p.slice();
        for (let j = 0; j < p.length; j += 3) { p[j] += 30; p[j + 1] += 30; }
        copies.add(makeStroke(st.t, st.c, moved[i].w, p, st.g));
      }
    });
    this.strokes = result.concat([...copies]);
    this.sel = { set: copies, bb: unionBB(copies), dx: 0, dy: 0, k: 1, pg: s.pg };
    this.changed();
    this.onSelection && this.onSelection(this.selRect());
  }

  // ---------- page operations ----------
  removePage(pg) { this.pushUndo(); this.strokes = this.strokes.filter((st) => st.g !== pg); this.changed(); }
  copyPage(from, to) { this.strokes = this.strokes.concat(this.strokes.filter((st) => st.g === from).map((st) => makeStroke(st.t, st.c, st.w, st.p, to))); this.changed(); }

  // ---------- undo ----------
  pushUndo() { this.undoStack.push(this.strokes.slice()); if (this.undoStack.length > 200) this.undoStack.shift(); this.redoStack = []; }
  undo() {
    if (this.sel) { this.sel = null; this.onSelection && this.onSelection(null); }
    if (!this.undoStack.length) return false;
    this.redoStack.push(this.strokes); this.strokes = this.undoStack.pop(); this.changed(); return true;
  }
  redo() {
    if (!this.redoStack.length) return false;
    this.undoStack.push(this.strokes); this.strokes = this.redoStack.pop(); this.changed(); return true;
  }
  changed() { this.invalidate(); this.onChange && this.onChange(); }
}

function unionBB(strokes) {
  const bb = [Infinity, Infinity, -Infinity, -Infinity];
  for (const st of strokes) { const b = st.bb || bbox(st); bb[0] = Math.min(bb[0], b[0]); bb[1] = Math.min(bb[1], b[1]); bb[2] = Math.max(bb[2], b[2]); bb[3] = Math.max(bb[3], b[3]); }
  return bb;
}

// Render strokes onto any 2D context (export, thumbnails, AI images). Only strokes of page `pg` (null = scroll note).
export function renderStrokes(ctx, strokes, scale, offY = 0, visTop = -Infinity, visBottom = Infinity, pg = null, offX = 0) {
  ctx.save();
  ctx.scale(scale, scale);
  ctx.translate(-offX, -offY);
  for (const st of strokes) {
    if (!sameG(st, pg)) continue;
    const bb = st.bb || bbox(st);
    if (bb[3] < visTop || bb[1] > visBottom) continue;
    drawStroke(ctx, st);
  }
  ctx.restore();
}
