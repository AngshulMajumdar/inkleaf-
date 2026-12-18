// Shape correction: turns a rough stroke into a clean line, arrow, ellipse, rectangle, triangle or polygon.
// Input/output points are flat [x, y, pressure, ...] arrays in page units.

const hyp = Math.hypot;

function pts(p) { const o = []; for (let i = 0; i < p.length; i += 3) o.push([p[i], p[i + 1]]); return o; }
function pathLen(a) { let L = 0; for (let i = 1; i < a.length; i++) L += hyp(a[i][0] - a[i - 1][0], a[i][1] - a[i - 1][1]); return L; }
function segDist(p, a, b) {
  const dx = b[0] - a[0], dy = b[1] - a[1], l = dx * dx + dy * dy;
  const t = l ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l)) : 0;
  return hyp(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy);
}
// Ramer–Douglas–Peucker
function rdp(a, eps) {
  if (a.length < 3) return a.slice();
  let dmax = 0, idx = 0;
  for (let i = 1; i < a.length - 1; i++) { const d = segDist(a[i], a[0], a[a.length - 1]); if (d > dmax) { dmax = d; idx = i; } }
  if (dmax <= eps) return [a[0], a[a.length - 1]];
  const l = rdp(a.slice(0, idx + 1), eps), r = rdp(a.slice(idx), eps);
  return l.slice(0, -1).concat(r);
}
function resample(a, n) {
  const L = pathLen(a), step = L / (n - 1), out = [a[0]];
  let acc = 0;
  for (let i = 1; i < a.length && out.length < n; i++) {
    let [x0, y0] = a[i - 1]; const [x1, y1] = a[i];
    let d = hyp(x1 - x0, y1 - y0);
    while (acc + d >= step && out.length < n) {
      const t = (step - acc) / d;
      x0 = x0 + t * (x1 - x0); y0 = y0 + t * (y1 - y0);
      out.push([x0, y0]);
      d = hyp(x1 - x0, y1 - y0); acc = 0;
    }
    acc += d;
  }
  while (out.length < n) out.push(a[a.length - 1]);
  return out;
}
const flat = (list, pr) => { const o = []; for (const [x, y] of list) o.push(x, y, pr); return o; };
function polyline(corners, closed, pr, perEdge = 24) {
  const out = [];
  const n = corners.length;
  const edges = closed ? n : n - 1;
  for (let e = 0; e < edges; e++) {
    const a = corners[e], b = corners[(e + 1) % n];
    for (let i = 0; i < perEdge; i++) { const t = i / perEdge; out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]); }
  }
  out.push(closed ? corners[0] : corners[n - 1]);
  return flat(out, pr);
}
function angleAt(a, b, c) { // interior angle at b in degrees
  const v1 = [a[0] - b[0], a[1] - b[1]], v2 = [c[0] - b[0], c[1] - b[1]];
  const cos = (v1[0] * v2[0] + v1[1] * v2[1]) / (hyp(...v1) * hyp(...v2) || 1);
  return (Math.acos(Math.max(-1, Math.min(1, cos))) * 180) / Math.PI;
}

// Least-squares fit of an axis-aligned ellipse via the bounding box + centroid, then a residual check.
function fitEllipse(a) {
  let cx = 0, cy = 0;
  for (const [x, y] of a) { cx += x; cy += y; }
  cx /= a.length; cy /= a.length;
  // principal axes from covariance, so tilted ellipses work too
  let sxx = 0, syy = 0, sxy = 0;
  for (const [x, y] of a) { sxx += (x - cx) ** 2; syy += (y - cy) ** 2; sxy += (x - cx) * (y - cy); }
  const th = 0.5 * Math.atan2(2 * sxy, sxx - syy);
  const c = Math.cos(th), s = Math.sin(th);
  let ra = 0, rb = 0;
  for (const [x, y] of a) { const u = (x - cx) * c + (y - cy) * s, v = -(x - cx) * s + (y - cy) * c; ra = Math.max(ra, Math.abs(u)); rb = Math.max(rb, Math.abs(v)); }
  // shrink a little: hand-drawn extremes overshoot
  let ra2 = 0, rb2 = 0;
  for (const [x, y] of a) { const u = (x - cx) * c + (y - cy) * s, v = -(x - cx) * s + (y - cy) * c; ra2 += u * u; rb2 += v * v; }
  ra = Math.sqrt((2 * ra2) / a.length); rb = Math.sqrt((2 * rb2) / a.length);
  let err = 0;
  for (const [x, y] of a) {
    const u = (x - cx) * c + (y - cy) * s, v = -(x - cx) * s + (y - cy) * c;
    err += Math.abs(Math.sqrt((u / ra) ** 2 + (v / rb) ** 2) - 1);
  }
  return { cx, cy, ra, rb, th, err: err / a.length };
}

export function recognize(p, { strict = false } = {}) {
  const raw = pts(p);
  if (raw.length < 4) return null;
  const L = pathLen(raw);
  if (L < 30) return null;
  const pr = Math.min(1, Math.max(0.35, p.reduce((s, v, i) => (i % 3 === 2 ? s + v : s), 0) / raw.length));
  const a = resample(raw, 64);
  const start = a[0], end = a[a.length - 1];
  const closeGap = hyp(end[0] - start[0], end[1] - start[1]);
  const closed = closeGap < L * 0.18;
  const tol = strict ? 0.6 : 1;

  if (!closed) {
    // straight line?
    let dev = 0;
    for (const q of a) dev = Math.max(dev, segDist(q, start, end));
    if (dev < closeGap * 0.06 * tol + 3) return { kind: 'line', p: polyline([start, end], false, pr, 32) };
    // arrow: a shaft followed by a head (one stroke: shaft, barb, back to tip, other barb)
    const c = rdp(a, L * 0.04);
    if (c.length >= 4 && c.length <= 6) {
      const shaftLen = hyp(c[1][0] - c[0][0], c[1][1] - c[0][1]);
      const rest = pathLen(c.slice(1));
      if (shaftLen > rest * 1.2) {
        const tip = c[1];
        const dir = Math.atan2(tip[1] - c[0][1], tip[0] - c[0][0]);
        const head = Math.min(shaftLen * 0.25, 60);
        const b1 = [tip[0] - head * Math.cos(dir - 0.5), tip[1] - head * Math.sin(dir - 0.5)];
        const b2 = [tip[0] - head * Math.cos(dir + 0.5), tip[1] - head * Math.sin(dir + 0.5)];
        return { kind: 'arrow', p: polyline([c[0], tip, b1, tip, b2], false, pr, 20) };
      }
    }
    return null;
  }

  // closed shapes: try polygons first (corners), then ellipse
  const ring = a.slice(0, -1);
  for (const epsK of [0.035, 0.05, 0.07]) {
    let c = rdp(a, L * epsK);
    if (hyp(c[0][0] - c[c.length - 1][0], c[0][1] - c[c.length - 1][1]) < L * 0.18) c = c.slice(0, -1);
    // merge a corner that sits on the start point
    if (c.length >= 4) {
      const ang = angleAt(c[c.length - 1], c[0], c[1]);
      if (ang > 160) c = c.slice(1);
    }
    if (c.length === 3 || c.length === 4) {
      const angs = c.map((_, i) => angleAt(c[(i + c.length - 1) % c.length], c[i], c[(i + 1) % c.length]));
      let err = 0;
      for (const q of ring) { let d = Infinity; for (let i = 0; i < c.length; i++) d = Math.min(d, segDist(q, c[i], c[(i + 1) % c.length])); err += d; }
      err /= ring.length;
      if (err > L * 0.02 * tol) continue;
      if (c.length === 3 && angs.every((x) => x > 20)) return { kind: 'triangle', p: polyline(c, true, pr) };
      if (c.length === 4 && angs.every((x) => Math.abs(x - 90) < 25 * tol)) {
        // square it up: snap to a true rectangle along its dominant direction
        const dir = Math.atan2(c[1][1] - c[0][1], c[1][0] - c[0][0]);
        const snapped = Math.abs(Math.sin(dir * 2)) < 0.17 ? Math.round(dir / (Math.PI / 2)) * (Math.PI / 2) : dir;
        const cs = Math.cos(snapped), sn = Math.sin(snapped);
        let minu = Infinity, maxu = -Infinity, minv = Infinity, maxv = -Infinity;
        for (const [x, y] of c) { const u = x * cs + y * sn, v = -x * sn + y * cs; minu = Math.min(minu, u); maxu = Math.max(maxu, u); minv = Math.min(minv, v); maxv = Math.max(maxv, v); }
        const back = (u, v) => [u * cs - v * sn, u * sn + v * cs];
        return { kind: 'rectangle', p: polyline([back(minu, minv), back(maxu, minv), back(maxu, maxv), back(minu, maxv)], true, pr) };
      }
      if (c.length === 4) return { kind: 'quad', p: polyline(c, true, pr) };
    }
    if (c.length >= 5 && c.length <= 6) {
      const angs = c.map((_, i) => angleAt(c[(i + c.length - 1) % c.length], c[i], c[(i + 1) % c.length]));
      let err = 0;
      for (const q of ring) { let d = Infinity; for (let i = 0; i < c.length; i++) d = Math.min(d, segDist(q, c[i], c[(i + 1) % c.length])); err += d; }
      if (err / ring.length < L * 0.012 * tol && angs.every((x) => x < 160)) return { kind: 'polygon', p: polyline(c, true, pr) };
    }
  }
  const e = fitEllipse(ring);
  if (e.err < 0.12 * tol && e.ra > 8 && e.rb > 8) {
    let { ra, rb, th } = e;
    if (Math.abs(ra - rb) / Math.max(ra, rb) < 0.12) ra = rb = (ra + rb) / 2; // near-circle -> circle
    const out = [];
    for (let i = 0; i <= 96; i++) {
      const t = (i / 96) * Math.PI * 2, u = ra * Math.cos(t), v = rb * Math.sin(t);
      out.push([e.cx + u * Math.cos(th) - v * Math.sin(th), e.cy + u * Math.sin(th) + v * Math.cos(th)]);
    }
    return { kind: ra === rb ? 'circle' : 'ellipse', p: flat(out, pr) };
  }
  return null;
}
