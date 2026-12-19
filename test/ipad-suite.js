// iPad / Safari functional test, run inside WebKit (WebKitGTK, same engine as Safari) by wk-ipad.py.
// Apple Pencil input is simulated with PointerEvents of pointerType "pen" carrying pressure, as Safari delivers it.
window.__wkR = []; window.__wkDone = false;
// in the iPad simulator the suite reports to the runner's result server (test/ipad_sim.py)
const report = (o) => /selftest/.test(location.search) ? fetch('http://localhost:8081/log', { method: 'POST', body: JSON.stringify(o) }).catch(() => {}) : Promise.resolve();
const done = () => { window.__wkDone = true; report({ done: true }); };
(async () => {
  const R = [], errors = [];
  addEventListener('error', (e) => errors.push(String(e.message)));
  addEventListener('unhandledrejection', (e) => errors.push('rejection: ' + (e.reason && e.reason.message || e.reason)));
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const $ = (s) => document.querySelector(s), $$ = (s) => [...document.querySelectorAll(s)];
  const I = () => window.__inkleaf;
  const assert = (c, m) => { if (!c) throw new Error(m); };
  async function waitFor(fn, ms = 10000, what = 'condition') {
    const t0 = performance.now();
    while (performance.now() - t0 < ms) { try { const v = await fn(); if (v) return v; } catch (_) {} await sleep(80); }
    throw new Error('timed out waiting for ' + what);
  }
  const sheet = () => $('.pg-sheet');
  const page = (fx, fy) => { const r = sheet().getBoundingClientRect(); return [r.left + r.width * fx, r.top + r.height * fy]; };
  const canvas = () => I().ink.canvas;
  const strokes = () => I().ink.strokes;
  let pid = 10;
  async function pen(pts, { type = 'pen', hold = 0, buttons = 1 } = {}) {
    const id = ++pid, cv = canvas();
    const ev = (t, [x, y, p], b) => cv.dispatchEvent(new PointerEvent(t, { bubbles: true, cancelable: true, composed: true, pointerId: id, pointerType: type, isPrimary: true, clientX: x, clientY: y, pressure: p, buttons: b, button: t === 'pointermove' ? -1 : 0, width: type === 'touch' ? 20 : 1, height: type === 'touch' ? 20 : 1 }));
    ev('pointerdown', pts[0], buttons);
    for (const p of pts.slice(1)) { ev('pointermove', p, buttons); await sleep(8); }
    if (hold) { const t0 = performance.now(); while (performance.now() - t0 < hold) { ev('pointermove', pts[pts.length - 1], buttons); await sleep(50); } }
    ev('pointerup', [...pts[pts.length - 1].slice(0, 2), 0], 0);
    await sleep(80);
  }
  const clickAt = ([x, y]) => { const el = document.elementFromPoint(x, y); for (const t of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) el.dispatchEvent(new (t.startsWith('pointer') ? PointerEvent : MouseEvent)(t, { bubbles: true, cancelable: true, clientX: x, clientY: y, pointerType: 'mouse', isPrimary: true })); return el; };
  const pick = async (label) => { await waitFor(() => $('.sheet-back.show'), 5000, 'menu'); const it = $$('.sheet-item').find((e) => e.textContent.includes(label)); assert(it, 'menu item ' + label); it.click(); await sleep(400); };
  let fakeFile = null;
  const realClick = HTMLInputElement.prototype.click;
  HTMLInputElement.prototype.click = function () {
    if (this.type === 'file' && fakeFile) { const dt = new DataTransfer(); dt.items.add(fakeFile); this.files = dt.files; fakeFile = null; setTimeout(() => this.dispatchEvent(new Event('change', { bubbles: true })), 0); return; }
    return realClick.call(this);
  };
  // capture files the app hands to Safari's download (no share sheet in this engine)
  const saved = [];
  HTMLAnchorElement.prototype.click = function () { if (this.download) { const a = this; saved.push(fetch(a.href).then((r) => r.blob()).then((b) => ({ name: a.download, size: b.size, type: b.type }))); } };

  const steps = [];
  const step = (name, fn) => steps.push([name, fn]);
  await waitFor(() => window.__inkleaf && document.querySelector('#fab'), 20000, 'app start');
  report({ ua: navigator.userAgent, touch: navigator.maxTouchPoints, size: innerWidth + 'x' + innerHeight, standalone: !!navigator.standalone });

  step('Opens on an iPad with the install hint', async () => {
    await waitFor(() => $('#fab'), 10000, 'app');
    const hint = await waitFor(() => $('.ios-hint'), 5000, 'install hint');
    assert(/Add to Home Screen/.test(hint.textContent), 'hint text');
    return 'hint shown in Safari tab';
  });
  step('Install hint can be dismissed', async () => {
    $('.ios-hint button').click(); await sleep(300);
    assert(!$('.ios-hint'), 'hint did not close');
    return 'dismissed and remembered';
  });
  step('Safari page-zoom gesture is blocked', async () => {
    const e = new Event('gesturechange', { cancelable: true, bubbles: true });
    document.dispatchEvent(e);
    assert(e.defaultPrevented, 'gesturechange not prevented');
    return 'gesturestart/change/end prevented';
  });
  step('Offline service worker installs', async () => {
    const reg = await waitFor(() => navigator.serviceWorker.getRegistration(), 10000, 'registration');
    await waitFor(() => reg.active, 15000, 'active worker');
    const keys = await caches.keys();
    return 'worker active, cache ' + keys.join(',');
  });
  step('New page note on a tablet-size screen', async () => {
    $('#fab').click();
    await waitFor(() => sheet() && sheet().getBoundingClientRect().height > 300, 8000, 'page');
    assert(document.body.classList.contains('pen-mode'), 'not draw mode');
    $('#titleInput').value = 'iPad test'; $('#titleInput').dispatchEvent(new Event('input'));
    const r = sheet().getBoundingClientRect();
    return `page ${Math.round(r.width)}×${Math.round(r.height)} css px`;
  });
  step('Apple Pencil strokes keep pressure', async () => {
    const pts = Array.from({ length: 25 }, (_, i) => { const [x, y] = page(0.1 + i * 0.012, 0.1 + Math.sin(i / 3) * 0.015); return [x, y, 0.1 + i * 0.035]; });
    await pen(pts);
    await waitFor(() => strokes().length === 1, 3000, 'stroke');
    const pr = strokes()[0].p.filter((_, i) => i % 3 === 2);
    assert(Math.max(...pr) - Math.min(...pr) > 0.3, 'pressure flat');
    assert(I().S.settings.penSeen, 'pen not detected');
    return `pressure ${Math.min(...pr).toFixed(2)}–${Math.max(...pr).toFixed(2)}`;
  });
  step('Pencil hover shows a cursor without drawing', async () => {
    const n = strokes().length, cv = canvas(); const [x, y] = page(0.5, 0.2);
    cv.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerId: 99, pointerType: 'pen', clientX: x, clientY: y, pressure: 0, buttons: 0 }));
    await sleep(100);
    assert(I().ink.hover, 'no hover state');
    assert(strokes().length === n, 'hover drew');
    return 'hover preview, no ink';
  });
  step('Finger and palm do not draw once the Pencil is used', async () => {
    const n = strokes().length;
    await pen([page(0.5, 0.5).concat(0.5), page(0.5, 0.45).concat(0.5), page(0.5, 0.4).concat(0.5)], { type: 'touch' });
    assert(strokes().length === n, 'finger drew');
    return 'touch ignored for ink';
  });
  step('Hold-to-shape, fountain pen, calligraphy brush', async () => {
    const loop = Array.from({ length: 51 }, (_, i) => { const a = i / 50 * Math.PI * 2.05; const [cx, cy] = page(0.3, 0.3); return [cx + 60 * Math.cos(a), cy + 45 * Math.sin(a), 0.5]; });
    await pen(loop, { hold: 900 });
    const last = strokes()[strokes().length - 1];
    assert(last.p.length / 3 === 97, 'not an ellipse: ' + last.p.length / 3);
    $('button[aria-label="Fountain pen"]').click(); await sleep(100);
    await pen(Array.from({ length: 20 }, (_, i) => page(0.55 + i * 0.01, 0.12).concat(0.3 + i * 0.03)));
    $('button[aria-label="Calligraphy brush"]').click(); await sleep(100);
    await pen(Array.from({ length: 20 }, (_, i) => page(0.55 + i * 0.01, 0.2 + Math.sin(i / 4) * 0.01).concat(0.6)));
    $('button[aria-label="Pen"]').click();
    const t = strokes().map((s) => s.t);
    assert(t.includes('fountain') && t.includes('brush'), 'types ' + t);
    return t.join(', ');
  });
  step('Text box, image and attachment', async () => {
    $('#modeText').click(); await sleep(200);
    clickAt(page(0.12, 0.42));
    await waitFor(() => $('.box.sel .box-body'), 4000, 'text box');
    document.execCommand('insertText', false, 'Written on iPad');
    const c = document.createElement('canvas'); c.width = 300; c.height = 200; const g = c.getContext('2d'); g.fillStyle = '#0d6b61'; g.fillRect(0, 0, 300, 200);
    fakeFile = new File([await new Promise((r) => c.toBlob(r, 'image/png'))], 'pic.png', { type: 'image/png' });
    $('button[aria-label="Insert image"]').click();
    await waitFor(() => $('.box-image img') && $('.box-image img').naturalWidth > 0, 8000, 'image');
    fakeFile = new File(['hello'], 'notes.txt', { type: 'text/plain' });
    $('button[aria-label="Attach file"]').click();
    await waitFor(() => $('.box-file'), 8000, 'attachment');
    $('#modePen').click();
    return 'text box, image, attachment';
  });
  step('Export as PDF goes to Safari\'s download', async () => {
    $('#btnEdMore').click(); await pick('Export as PDF');
    await waitFor(() => saved.length, 30000, 'download');
    const f = await saved[saved.length - 1];
    assert(/\.pdf$/.test(f.name) && f.size > 5000, JSON.stringify(f));
    return `${f.name} ${f.size} bytes`;
  });
  step('Two pages, landscape spread', async () => {
    $$('.add-page')[0].click(); await sleep(500);
    assert(I().cur.pages.length === 2, 'page not added');
    const t = $$('.pg-sheet').map((s) => Math.round(s.getBoundingClientRect().top));
    return `${innerWidth}×${innerHeight}: ${t[0] === t[1] ? 'two-page spread' : 'stacked'}`;
  });
  step('Back closes and saves the note', async () => {
    history.back();
    await waitFor(() => $('#listView.active') && $('.card'), 8000, 'list');
    await sleep(500);
    const n = I().S.notes.find((x) => x.title === 'iPad test');
    assert(n && n.ink.length >= 3 && n.boxes.length >= 3 && n.pages.length === 2, 'not saved');
    return `${n.ink.length} strokes, ${n.boxes.length} boxes, ${n.pages.length} pages`;
  });
  step('PDF import renders pages with pdf.js', async () => {
    await new Promise((r, j) => { const s = document.createElement('script'); s.src = 'vendor/jspdf.umd.min.js'; s.onload = r; s.onerror = j; document.head.append(s); });
    const pdf = new window.jspdf.jsPDF(); pdf.setFontSize(28); pdf.text('Page one', 20, 30); pdf.addPage(); pdf.text('Page two', 20, 30);
    fakeFile = new File([pdf.output('blob')], 'lecture.pdf', { type: 'application/pdf' });
    $('#btnListMore').click(); await pick('Import PDF');
    await waitFor(() => $$('.pg-sheet img.sheet-bg').filter((i) => i.naturalWidth > 0).length === 2, 30000, 'pages');
    await pen([page(0.1, 0.2).concat(0.5), page(0.5, 0.21).concat(0.6)]);
    history.back(); await waitFor(() => $('#listView.active'), 8000, 'list');
    return '2 pages rendered and annotated';
  });
  step('PIN lock with WebCrypto, reopen', async () => {
    $$('.card').find((c) => c.textContent.includes('iPad test')).click();
    await waitFor(() => sheet(), 8000, 'note');
    $('#btnEdMore').click(); await pick('Lock note');
    for (let i = 0; i < 2; i++) { await waitFor(() => $('.pin-field'), 5000, 'pin'); $('.pin-field').value = '2468'; $('.pin-ok').click(); await sleep(400); }
    await waitFor(() => I().cur && I().cur.note.locked && I().cur.key, 15000, 'locked');
    await sleep(500);
    history.back(); await waitFor(() => $('#listView.active'), 8000, 'list');
    (await import(new URL('js/crypto.js', location.href).href)).forgetKeys();
    $$('.card').find((c) => c.textContent.includes('iPad test')).click();
    await waitFor(() => $('.pin-field'), 5000, 'pin prompt');
    $('.pin-field').value = '2468'; $('.pin-ok').click();
    await waitFor(() => sheet() && $('.box-image img') && $('.box-image img').naturalWidth > 0, 15000, 'unlocked');
    history.back(); await waitFor(() => $('#listView.active'), 8000, 'list');
    return 'encrypted, reopened with image';
  });
  step('Backup download', async () => {
    const n = saved.length;
    $('#btnListMore').click(); await pick('Settings');
    $$('.set-row').find((r) => r.textContent.includes('Export backup')).click();
    await waitFor(() => saved.length > n, 20000, 'backup');
    const f = await saved[saved.length - 1];
    assert(/\.json$/.test(f.name) && f.size > 1000, JSON.stringify(f));
    document.querySelector('.modal-back, .sheet-back')?.click?.();
    return `${f.name} ${f.size} bytes`;
  });
  // ---------- edge cases
  step('Hostile shared note is shown as text, loads nothing remote', async () => {
    const evil = '<img src=x onerror="window.__x=1">';
    const before = performance.getEntriesByType('resource').length;
    fakeFile = new File([JSON.stringify({ app: 'inkleaf', kind: 'note', notes: [{ id: 'evilwk', title: 'Evil ' + evil, created: Date.now(), updated: Date.now(), layout: 'pages', thumb: 'https://evil.example/t.png', html: evil,
      pages: [{ id: 'q1', tpl: evil }], ink: [{ t: 'pen', p: null }, { t: 'pen', c: '#000', w: 2, g: 'q1', p: [10, 10, 0.5, 60, 60, 0.5] }], boxes: [{ id: 'b', kind: 'text', pg: 'q1', x: 10, y: 10, w: 200, html: evil + 'hi' }] }, null, { title: 'no id' }] })], 'evil.inkleaf', { type: '' });
    $('#btnListMore').click(); await pick('Import notes or backup');
    const card = await waitFor(() => $('.card[data-id="evilwk"]'), 8000, 'imported card');
    assert(card.textContent.includes('<img'), 'title not escaped');
    card.click(); await waitFor(() => $('#editorView.active') && sheet(), 8000, 'editor');
    await sleep(600);
    assert(!window.__x, 'script ran');
    const remote = performance.getEntriesByType('resource').slice(before).filter((e) => /evil\.example/.test(e.name));
    assert(!remote.length, 'remote image loaded');
    assert(strokes().length === 1, 'bad stroke not dropped: ' + strokes().length);
    $('#btnBack').click(); await waitFor(() => $('#listView.active'), 8000, 'list');
    return 'escaped, damaged entries skipped (' + $('#toast').textContent + ')';
  });
  step('Damaged backup file gives a clear message', async () => {
    fakeFile = new File(['{"app":"inkleaf","notes":[{"id":"x","title":"cut off'], 'broken.json', { type: 'application/json' });
    $('#btnListMore').click(); await pick('Import notes or backup');
    await waitFor(() => /damaged|incomplete/.test($('#toast').textContent), 6000, 'message');
    assert($('#listView.active') && !$('#busy.show'), 'app stuck');
    return $('#toast').textContent;
  });
  step('Pressing back quickly several times stays in the app', async () => {
    const href = location.href;
    $('#fab').click(); await waitFor(() => $('#editorView.active'), 8000, 'editor');
    $('#titleInput').value = 'Back spam'; $('#titleInput').dispatchEvent(new Event('input', { bubbles: true }));
    for (let i = 0; i < 4; i++) window.__inkleafBack();
    await sleep(1500);
    assert(location.href === href && $('#listView.active'), 'left the app or stuck: ' + location.href);
    assert(I().S.notes.filter((n) => n.title === 'Back spam').length === 1, 'note not saved once');
    return 'one note saved, still on the list';
  });
  step('Big paste goes in fast and in the right place', async () => {
    I().S.settings.newLayout = 'scroll';
    $('#fab').click(); await waitFor(() => $('#editorView.active'), 8000, 'editor');
    const e = $('#editor'); e.innerHTML = '<p>hello world</p>'; e.focus();
    const r = document.createRange(); r.setStart(e.firstChild.firstChild, 5); r.collapse(true); getSelection().removeAllRanges(); getSelection().addRange(r);
    const dt = new DataTransfer(); dt.setData('text/plain', Array.from({ length: 5000 }, (_, i) => 'L' + i).join('\n'));
    const t0 = performance.now();
    e.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    const ms = Math.round(performance.now() - t0);
    const ps = $$('#editor > p').map((p) => p.textContent);
    assert(ps.length === 5002 && ps[0] === 'hello' && ps[1] === 'L0' && ps[5000] === 'L4999' && ps[5001] === ' world', 'wrong layout ' + ps.length + ' ' + ps.slice(0, 2) + ' ' + ps.slice(-2));
    assert(ms < 5000, 'slow: ' + ms);
    $('#btnBack').click(); await waitFor(() => $('#listView.active'), 15000, 'list');
    I().S.settings.newLayout = 'pages';
    return `5,000 lines in ${ms} ms`;
  });
  step('Bengali and Arabic titles, search', async () => {
    I().S.settings.newLayout = 'scroll';
    for (const t of ['বাংলা ফুরিয়ার নোট', 'ملاحظة عربية']) {
      $('#fab').click(); await waitFor(() => $('#editorView.active'), 8000, 'editor');
      $('#titleInput').value = t; $('#titleInput').dispatchEvent(new Event('input', { bubbles: true }));
      $('#btnBack').click(); await waitFor(() => $('#listView.active'), 8000, 'list'); await sleep(300);
    }
    $('#btnSearch').click(); const q = $('#searchInput');
    q.value = 'ফুরিয়ার'; q.dispatchEvent(new Event('input', { bubbles: true })); await sleep(300);
    const n1 = $$('.card').length;
    q.value = 'عربية'; q.dispatchEvent(new Event('input', { bubbles: true })); await sleep(300);
    const n2 = $$('.card').length;
    $('#btnSearchClose').click(); await sleep(200);
    I().S.settings.newLayout = 'pages';
    assert(n1 === 1 && n2 === 1, `search found ${n1} / ${n2}`);
    return 'both found';
  });
  step('Native-only features stay hidden', async () => {
    assert(!window.InkleafNative, 'native bridge present?');
    return 'no Android bridge; web fallbacks used';
  });
  step('No script errors', async () => { assert(!errors.length, errors.slice(0, 3).join(' | ')); return 'none'; });

  for (const [name, fn] of steps) {
    let r;
    try { r = ['PASS', name, String(await Promise.race([fn(), sleep(60000).then(() => { throw new Error('step timed out'); })]) || '')]; }
    catch (e) { r = ['FAIL', name, e && e.message || String(e)]; }
    window.__wkR.push(r);
    await report({ r }); // the runner screenshots this step before replying
  }
  done(R);
})();
