// PDF import (pdf.js) and PDF / image export (html2canvas + jsPDF). Libraries are loaded on first use.
import { DOC_W, renderStrokes } from './ink.js';
import { paintTemplate } from './templates.js';
import { fmtDur } from './media.js';

const base = new URL('../vendor/', import.meta.url).href;
const scripts = {};
function loadScript(name, global) {
  if (window[global]) return Promise.resolve(window[global]);
  scripts[name] = scripts[name] || new Promise((res, rej) => {
    const s = document.createElement('script');
    s.src = base + name;
    s.onload = () => res(window[global]);
    s.onerror = () => rej(new Error('Could not load ' + name));
    document.head.append(s);
  });
  return scripts[name];
}

// ---------------- import ----------------
export async function pdfToImages(file, { onProgress, askPassword, maxW = 1600 } = {}) {
  const pdfjs = await import(base + 'pdf.min.mjs');
  pdfjs.GlobalWorkerOptions.workerSrc = base + 'pdf.worker.min.mjs';
  const task = pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()), isEvalSupported: false });
  task.onPassword = async (update, reason) => {
    const pw = askPassword ? await askPassword(reason === 2) : null;
    if (pw == null) task.destroy(); else update(pw);
  };
  const doc = await task.promise;
  const out = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const page = await doc.getPage(i);
    const v1 = page.getViewport({ scale: 1 });
    const scale = Math.min(maxW / v1.width, 2600 / v1.height, 3);
    const vp = page.getViewport({ scale });
    const c = document.createElement('canvas');
    c.width = Math.round(vp.width); c.height = Math.round(vp.height);
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
    await page.render({ canvasContext: ctx, viewport: vp }).promise;
    const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.88));
    out.push({ blob, w: c.width, h: c.height });
    page.cleanup();
    c.width = c.height = 0;
    onProgress && onProgress(i, doc.numPages);
  }
  doc.destroy();
  return out;
}

// ---------------- export ----------------
const EXPORT_W = 800; // CSS px of the off-screen copy

// Keep only about `chars` characters of text (a thumbnail of a 1 MB note needs the first screenful, not all of it).
// html2canvas copies the whole page before drawing; the live screens (with the full note in them) are left out.
const SKIP_LIVE = (el) => el.id === 'editorView' || el.id === 'listView';
function trimTo(root, chars) {
  let left = chars, cut = null;
  const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const drop = [];
  for (let t = walk.nextNode(); t; t = walk.nextNode()) {
    if (cut) { drop.push(t); continue; }
    if (t.data.length >= left) { t.data = t.data.slice(0, left); cut = t; }
    else left -= t.data.length;
  }
  if (!cut) return;
  drop.forEach((t) => t.remove());
  // everything after the top-level block holding the cut (images, empty paragraphs) goes too
  let top = cut; while (top.parentNode && top.parentNode !== root) top = top.parentNode;
  while (top.nextSibling) top.nextSibling.remove();
}
function buildCopy(liveDoc, liveEditor, limit = 0) {
  const wrap = document.createElement('div');
  wrap.className = 'export-wrap';
  const page = document.createElement('div');
  page.className = liveDoc.className + ' exporting';
  page.style.width = EXPORT_W + 'px';
  const content = liveEditor.cloneNode(true);
  content.removeAttribute('id');
  content.removeAttribute('contenteditable');
  if (limit) trimTo(content, limit);
  content.querySelectorAll('.selected').forEach((n) => n.classList.remove('selected'));
  content.querySelectorAll('.audio').forEach((a) => {
    const lbl = document.createElement('div');
    lbl.className = 'audio-print';
    lbl.textContent = '🎤  Voice recording  ' + fmtDur(+a.dataset.dur || 0);
    a.replaceChildren(lbl);
  });
  page.append(content);
  const boxes = liveDoc.querySelector('.doc-boxes');
  if (boxes) { const bc = boxes.cloneNode(true); bc.querySelectorAll('.sel').forEach((n) => n.classList.remove('sel')); page.append(bc); }
  wrap.append(page);
  document.body.append(wrap);
  return { wrap, page, content };
}

// Paper pattern, matching the CSS in app.css (all in doc units, DOC_W = page width)
export function drawPaper(ctx, paper, color, k, y0, hUnits) {
  ctx.save();
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, DOC_W * k, hUnits * k);
  const line = paper === 'lined' ? 67.2 : 50;
  const ink = color === '#202124' ? 'rgba(255,255,255,0.13)' : 'rgba(40,80,120,0.17)';
  ctx.fillStyle = ink;
  if (paper === 'lined') {
    const off = 48; // lines at 48 + 67.2·m, same as the CSS background
    for (let y = off + Math.ceil((y0 - off) / line) * line; y < y0 + hUnits; y += line) {
      ctx.fillRect(0, (y - y0) * k - Math.max(1, 1.6 * k), DOC_W * k, Math.max(1, 1.6 * k));
    }
  } else if (paper === 'grid') {
    for (let y = Math.ceil(y0 / line) * line; y < y0 + hUnits; y += line) ctx.fillRect(0, (y - y0) * k, DOC_W * k, Math.max(1, 1.3 * k));
    for (let x = 0; x <= DOC_W; x += line) ctx.fillRect(x * k, 0, Math.max(1, 1.3 * k), hUnits * k);
  } else if (paper === 'dots') {
    for (let y = Math.ceil(y0 / line) * line; y < y0 + hUnits; y += line)
      for (let x = line / 2; x < DOC_W; x += line) { ctx.beginPath(); ctx.arc(x * k, (y - y0) * k, Math.max(1, 2.6 * k), 0, 7); ctx.fill(); }
  }
  ctx.restore();
}

// Decide page boundaries (in CSS px of the copy). PDF pages keep their own size; other content is cut into A4 pages at block edges.
function paginate(page, content, strokes) {
  const s = EXPORT_W / DOC_W;
  const A4 = EXPORT_W * Math.SQRT2;
  const top = page.getBoundingClientRect().top;
  const blocks = [...content.querySelectorAll('p,li,h1,h2,h3,blockquote,figure,.audio,div,hr')];
  const breaks = blocks.map((b) => b.getBoundingClientRect().bottom - top);
  let inkBottom = 0;
  for (const st of strokes) inkBottom = Math.max(inkBottom, st.bb[3] * s);
  const boxBottom = Math.max(0, ...[...page.querySelectorAll('.box')].map((b) => b.getBoundingClientRect().bottom - top));
  const contentBottom = Math.max(inkBottom, boxBottom, ...breaks, 1) + 24 * s;
  const pdfFigs = [...content.querySelectorAll('figure.pdfpage')].map((f) => { const r = f.getBoundingClientRect(); return [r.top - top, r.bottom - top]; });
  const pages = [];
  const M = 48 * s; // page margin, same as the note's top padding
  // pages are [contentTop, contentBottom, topMargin, pageHeight]
  const slice = (a, b) => {
    let y = a;
    while (b - y > 4) {
      const top = y < 1 ? 0 : M; // the first page already has the note's own top padding
      const cap = A4 - top - M;
      let end = Math.min(b, y + cap);
      if (end < b) {
        const cands = breaks.filter((v) => v > y + cap * 0.6 && v <= end);
        const inkCut = strokes.some((st) => st.bb[1] * s < end && st.bb[3] * s > end);
        if (cands.length && !inkCut) end = Math.max(...cands);
      }
      pages.push([y, end, top, A4]);
      y = end;
    }
  };
  // does [a, b) hold anything worth a page (text, media or ink)?
  const leaves = [...content.querySelectorAll('p,li,h1,h2,h3,blockquote,figure:not(.pdfpage),.audio,hr'), ...page.querySelectorAll('.box')].map((el) => {
    const r = el.getBoundingClientRect();
    return { t: r.top - top, b: r.bottom - top, has: el.matches('figure,.audio,hr,.box') || el.textContent.trim() !== '' };
  });
  const hasContent = (a, b) => leaves.some((l) => l.has && l.b > a && l.t < b) || strokes.some((st) => st.bb[3] * s > a && st.bb[1] * s < b);
  let cur = 0;
  for (const [ft, fb] of pdfFigs) {
    if (ft - cur > 4 && hasContent(cur, ft)) slice(cur, ft);
    pages.push([ft, fb, 0, fb - ft]);
    cur = fb;
  }
  const end = Math.max(contentBottom, cur + 40);
  if (!pages.length) slice(0, end);
  else if (end - cur > 4 && hasContent(cur, end)) slice(cur, end);
  return pages;
}

export async function renderNote({ liveDoc, liveEditor, strokes, paper, paperColor, pxWidth = 1240, onProgress, maxHeight = Infinity }) {
  const html2canvas = await loadScript('html2canvas.min.js', 'html2canvas');
  const { wrap, page, content } = buildCopy(liveDoc, liveEditor, maxHeight < Infinity ? 6000 : 0);
  try {
    await Promise.all([...content.querySelectorAll('img')].map((im) => (im.complete ? 0 : new Promise((r) => { im.onload = im.onerror = r; }))));
    const ranges = maxHeight < Infinity ? [[0, maxHeight, 0, maxHeight]] : paginate(page, content, strokes);
    const scale = pxWidth / EXPORT_W;
    const k = pxWidth / DOC_W; // doc units -> output px
    const out = [];
    for (let i = 0; i < ranges.length; i++) {
      const [a, cut, top, pageH] = ranges[i];
      const u = EXPORT_W / DOC_W; // CSS px per doc unit
      const shot = await html2canvas(page, { backgroundColor: null, scale, y: a + page.getBoundingClientRect().top + window.scrollY, height: cut - a, width: EXPORT_W, x: 0, logging: false, useCORS: false, ignoreElements: SKIP_LIVE });
      const c = document.createElement('canvas');
      c.width = Math.round(pxWidth);
      c.height = Math.round(pageH * scale);
      const ctx = c.getContext('2d');
      const y0 = (a - top) / u; // doc unit at the top edge of this page
      drawPaper(ctx, paper, paperColor, k, y0, pageH / u);
      ctx.drawImage(shot, 0, Math.round(top * scale), c.width, Math.round((cut - a) * scale));
      ctx.save();
      ctx.beginPath(); ctx.rect(0, top * scale, c.width, (cut - a) * scale); ctx.clip();
      renderStrokes(ctx, strokes, k, y0, a / u, cut / u);
      ctx.restore();
      out.push(c);
      onProgress && onProgress(i + 1, ranges.length);
    }
    return out;
  } finally { wrap.remove(); }
}

export async function canvasesToPDF(canvases) {
  const { jsPDF } = (await loadScript('jspdf.umd.min.js', 'jspdf'));
  let pdf = null;
  for (const c of canvases) {
    const wPt = 595.28, hPt = (c.height / c.width) * wPt;
    if (!pdf) pdf = new jsPDF({ unit: 'pt', format: [wPt, hPt], orientation: hPt >= wPt ? 'portrait' : 'landscape', compress: true });
    else pdf.addPage([wPt, hPt], hPt >= wPt ? 'portrait' : 'landscape');
    pdf.addImage(c.toDataURL('image/jpeg', 0.9), 'JPEG', 0, 0, wPt, hPt, undefined, 'FAST');
  }
  return pdf.output('blob');
}

// Page notes: every sheet becomes one output page of its own size (template + PDF background + boxes + ink).
export async function renderPages({ pages, strokes, color, sheetOf, pxWidth = 1240, onProgress, only = null }) {
  const html2canvas = await loadScript('html2canvas.min.js', 'html2canvas');
  const out = [];
  const list = only ? pages.filter((p) => only.includes(p.id)) : pages;
  for (let i = 0; i < list.length; i++) {
    const pg = list[i];
    const k = pxWidth / DOC_W;
    const c = document.createElement('canvas');
    c.width = Math.round(pxWidth); c.height = Math.round(pg.h * k);
    const ctx = c.getContext('2d');
    const pc = pg.color || color;
    ctx.fillStyle = pc; ctx.fillRect(0, 0, c.width, c.height);
    const live = sheetOf(pg.id);
    const bg = live && live.querySelector('img.sheet-bg');
    if (bg && bg.complete && bg.naturalWidth) ctx.drawImage(bg, 0, 0, c.width, c.height);
    else if (!pg.bg) paintTemplate(ctx, pg.tpl || 'plain', pg.h, pc === '#202124', k);
    const liveBoxes = live && live.querySelector('.boxes');
    if (liveBoxes && liveBoxes.children.length) {
      const wrap = document.createElement('div');
      wrap.className = 'export-wrap';
      const sheet = document.createElement('div');
      sheet.className = 'pg-sheet exporting' + (pc === '#202124' ? ' dark' : '');
      Object.assign(sheet.style, { position: 'relative', width: EXPORT_W + 'px', height: Math.round(EXPORT_W * pg.h / DOC_W) + 'px', background: 'transparent' });
      const bc = liveBoxes.cloneNode(true);
      bc.querySelectorAll('.sel').forEach((n) => n.classList.remove('sel'));
      sheet.append(bc); wrap.append(sheet); document.body.append(wrap);
      try {
        await Promise.all([...sheet.querySelectorAll('img')].map((im) => (im.complete ? 0 : new Promise((r) => { im.onload = im.onerror = r; }))));
        const shot = await html2canvas(sheet, { backgroundColor: null, scale: pxWidth / EXPORT_W, logging: false });
        ctx.drawImage(shot, 0, 0, c.width, c.height);
      } finally { wrap.remove(); }
    }
    renderStrokes(ctx, strokes, k, 0, -Infinity, Infinity, pg.id);
    out.push(c);
    onProgress && onProgress(i + 1, list.length);
  }
  return out;
}
