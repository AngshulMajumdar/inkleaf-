// Page templates. Geometry is defined once, in page units (page width = 1000), and drawn two ways:
// as an SVG background on screen and onto a canvas for export, so both always match.
export const TEMPLATES = {
  plain: 'Plain', lined: 'Lined', narrow: 'Narrow lined', grid: 'Grid', dots: 'Dotted',
  cornell: 'Cornell', todo: 'To-do', music: 'Music staff', planner: 'Weekly planner',
};
export const PAGE_SIZES = { a4p: { label: 'A4 portrait', h: 1414 }, a4l: { label: 'A4 landscape', h: 707 }, sq: { label: 'Square', h: 1000 } };

const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday', 'Notes'];

export function primitives(kind, h) {
  const P = [];
  const line = (x1, y1, x2, y2, c = 'rule', w = 1.6) => P.push({ t: 'line', x1, y1, x2, y2, c, w });
  const ruled = (top, step, x0 = 0, x1 = 1000, bottom = h - 40) => { for (let y = top; y <= bottom; y += step) line(x0, y, x1, y); };
  switch (kind) {
    case 'lined': ruled(130, 50); line(110, 0, 110, h, 'margin', 2); break;
    case 'narrow': ruled(110, 38); line(90, 0, 90, h, 'margin', 2); break;
    case 'grid': for (let y = 40; y < h; y += 40) line(0, y, 1000, y, 'rule', 1.2); for (let x = 40; x < 1000; x += 40) line(x, 0, x, h, 'rule', 1.2); break;
    case 'dots': for (let y = 40; y < h; y += 40) for (let x = 40; x < 1000; x += 40) P.push({ t: 'dot', x, y, r: 2.6 }); break;
    case 'cornell': {
      const sum = h - Math.round(h * 0.2);
      line(40, 110, 960, 110, 'strong', 2.4);
      line(280, 110, 280, sum, 'strong', 2.4);
      line(40, sum, 960, sum, 'strong', 2.4);
      ruled(170, 50, 300, 960, sum - 20);
      P.push({ t: 'text', x: 50, y: 150, s: 20, str: 'Cues', c: 'label' }, { t: 'text', x: 50, y: sum + 40, s: 20, str: 'Summary', c: 'label' });
      break;
    }
    case 'todo':
      for (let y = 150, i = 0; y <= h - 60; y += 70, i++) {
        P.push({ t: 'rect', x: 60, y: y - 44, w: 34, h: 34, c: 'strong', r: 6 });
        line(120, y, 950, y);
      }
      break;
    case 'music':
      for (let y = 140; y + 56 <= h - 40; y += 166) for (let i = 0; i < 5; i++) line(60, y + i * 14, 940, y + i * 14, 'strong', 1.4);
      break;
    case 'planner': {
      line(40, 110, 960, 110, 'strong', 2.4);
      const rows = 4, top = 130, bh = (h - top - 40) / rows;
      for (let i = 0; i < 8; i++) {
        const cx = i % 2, cy = Math.floor(i / 2);
        const x = 40 + cx * 470, y = top + cy * bh;
        P.push({ t: 'rect', x, y, w: 450, h: bh - 20, c: 'rule', r: 14 });
        P.push({ t: 'text', x: x + 18, y: y + 34, s: 20, str: DAYS[i], c: 'label' });
      }
      break;
    }
  }
  return P;
}

const COLORS = {
  light: { rule: 'rgba(40,80,120,0.22)', strong: 'rgba(40,80,120,0.42)', margin: 'rgba(214,72,72,0.38)', label: 'rgba(40,80,120,0.6)', dot: 'rgba(40,80,120,0.38)' },
  dark: { rule: 'rgba(255,255,255,0.15)', strong: 'rgba(255,255,255,0.3)', margin: 'rgba(255,120,120,0.35)', label: 'rgba(255,255,255,0.5)', dot: 'rgba(255,255,255,0.3)' },
};

const svgCache = new Map();
export function templateSVG(kind, h, dark) {
  const key = kind + h + dark;
  if (svgCache.has(key)) return svgCache.get(key);
  const C = COLORS[dark ? 'dark' : 'light'];
  let s = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1000 ${h}" preserveAspectRatio="none">`;
  for (const p of primitives(kind, h)) {
    if (p.t === 'line') s += `<line x1="${p.x1}" y1="${p.y1}" x2="${p.x2}" y2="${p.y2}" stroke="${C[p.c]}" stroke-width="${p.w}"/>`;
    else if (p.t === 'dot') s += `<circle cx="${p.x}" cy="${p.y}" r="${p.r}" fill="${C.dot}"/>`;
    else if (p.t === 'rect') s += `<rect x="${p.x}" y="${p.y}" width="${p.w}" height="${p.h}" rx="${p.r || 0}" fill="none" stroke="${C[p.c]}" stroke-width="2"/>`;
    else if (p.t === 'text') s += `<text x="${p.x}" y="${p.y}" font-family="sans-serif" font-size="${p.s}" fill="${C[p.c]}">${p.str}</text>`;
  }
  s += '</svg>';
  const url = `url("data:image/svg+xml,${encodeURIComponent(s)}")`;
  svgCache.set(key, url);
  return url;
}

// Draw onto a 2D context; k = output px per page unit.
export function paintTemplate(ctx, kind, h, dark, k) {
  const C = COLORS[dark ? 'dark' : 'light'];
  ctx.save();
  for (const p of primitives(kind, h)) {
    if (p.t === 'line') { ctx.strokeStyle = C[p.c]; ctx.lineWidth = Math.max(1, p.w * k); ctx.beginPath(); ctx.moveTo(p.x1 * k, p.y1 * k); ctx.lineTo(p.x2 * k, p.y2 * k); ctx.stroke(); }
    else if (p.t === 'dot') { ctx.fillStyle = C.dot; ctx.beginPath(); ctx.arc(p.x * k, p.y * k, Math.max(0.8, p.r * k), 0, 7); ctx.fill(); }
    else if (p.t === 'rect') {
      ctx.strokeStyle = C[p.c]; ctx.lineWidth = Math.max(1, 2 * k); ctx.beginPath();
      if (ctx.roundRect) ctx.roundRect(p.x * k, p.y * k, p.w * k, p.h * k, (p.r || 0) * k); else ctx.rect(p.x * k, p.y * k, p.w * k, p.h * k);
      ctx.stroke();
    } else if (p.t === 'text') { ctx.fillStyle = C[p.c]; ctx.font = `${p.s * k}px sans-serif`; ctx.fillText(p.str, p.x * k, p.y * k); }
  }
  ctx.restore();
}
