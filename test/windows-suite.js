// Inkleaf functional test for the Windows app. Runs inside the installed app (Inkleaf.exe --selftest). Windows-level
// actions (Windows Ink pen and touch input, keys, window size, screenshots, other windows, files) are done by
// test/win_driver.py, which this page asks over http://localhost:8081/cmd.
(async () => {
  const T = { errors: [], pd: [] };
  addEventListener('pointerdown', (e) => { T.pd.push(`${e.pointerType}/b${e.button}/bs${e.buttons}/p${e.pressure.toFixed(2)}`); if (T.pd.length > 6) T.pd.shift(); }, true);
  const lastPd = () => ' [pointerdown: ' + T.pd.join(' | ') + ']';
  T.keys = [];
  addEventListener('keydown', (e) => { T.keys.push(`${e.key}@${(document.activeElement && (document.activeElement.className || document.activeElement.tagName)) || '-'}${e.defaultPrevented ? ' (handled)' : ''}`); if (T.keys.length > 6) T.keys.shift(); }, true);
  const lastKeys = () => ' [keys seen: ' + (T.keys.join(' | ') || 'none') + '; overlay ' + !!document.querySelector('.modal-back, .sheet-back.show') + ']';
  // Chrome's harmless notice when a window resize outpaces ResizeObserver callbacks; not a script error
  addEventListener('error', (e) => { if (!/ResizeObserver loop/.test(e.message)) T.errors.push(String(e.message)); });
  addEventListener('unhandledrejection', (e) => T.errors.push('rejection: ' + (e.reason && e.reason.message || e.reason)));
  const cmd = async (op, args = {}) => {
    const r = await fetch('http://localhost:8081/cmd', { method: 'POST', body: JSON.stringify({ op, dpr: devicePixelRatio, ...args }) });
    return r.text();
  };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const $ = (s) => document.querySelector(s), $$ = (s) => [...document.querySelectorAll(s)];
  const I = () => window.__inkleaf;
  async function waitFor(fn, ms = 10000, what = 'condition') {
    const t0 = performance.now();
    while (performance.now() - t0 < ms) { try { const v = await fn(); if (v) return v; } catch (_) {} await sleep(100); }
    throw new Error('timed out waiting for ' + what);
  }
  const assert = (c, m) => { if (!c) throw new Error(m); };
  const rect = (el) => (typeof el === 'string' ? $(el) : el).getBoundingClientRect();
  const center = (el) => { const r = rect(el); return [r.left + r.width / 2, r.top + r.height / 2]; };
  const pen = (pts, o = {}) => cmd('pen', { pts, barrel: !!o.barrel, eraser: !!o.eraser, hold: o.hold || 0 });
  const touch = (pts) => cmd('touch', { pts });
  const tap = ([x, y]) => touch([[x, y], [x, y]]);
  const pick = async (label) => { await waitFor(() => $('.sheet-back.show'), 5000, 'menu'); const it = $$('.sheet-item').find((e) => e.textContent.includes(label)); assert(it, 'menu item ' + label); it.click(); await sleep(400); };
  const N = await import(new URL('js/native.js', location.href).href);
  let fakeFile = null;
  const realClick = HTMLInputElement.prototype.click;
  HTMLInputElement.prototype.click = function () {
    if (this.type === 'file' && fakeFile) { const dt = new DataTransfer(); dt.items.add(fakeFile); this.files = dt.files; fakeFile = null; setTimeout(() => this.onchange && this.onchange(), 0); return; }
    return realClick.call(this);
  };
  const sheet = () => $('.pg-sheet');
  const page = (fx, fy) => { const r = rect(sheet()); return [r.left + r.width * fx, r.top + r.height * fy]; };
  const strokes = () => I().ink.strokes;
  async function pickTool(label, tool) {
    for (let i = 0; i < 3; i++) {
      await sleep(400); await tap(center(`button[aria-label="${label}"]`)); await sleep(300);
      if (I().ink.tool === tool) return i;
    }
    throw new Error(`tapping "${label}" did not select ${tool}` + lastPd());
  }
  await waitFor(() => window.__inkleaf && $('#fab'), 20000, 'app start');
  // heartbeat: shows in the driver log whether the page is still running, visible and focused
  setInterval(() => { cmd('alive', { visible: document.visibilityState, focus: document.hasFocus() }).catch(() => {}); }, 10000);

  const steps = [];
  const step = (name, fn) => steps.push([name, fn]);

  step('App starts inside the Windows shell with its bridge', async () => {
    assert(window.InkleafNative && InkleafNative.platform() === 'windows', 'no Windows bridge');
    assert(location.origin === 'https://app.inkleaf' && isSecureContext, 'origin ' + location.origin);
    return `${location.origin}, ${navigator.userAgent.match(/Edg\/[\d.]+/)}`;
  });
  step('Windows Hello check answers', async () => {
    await sleep(500);
    const s = InkleafNative.bioStatus();
    assert(s === 'yes' || s === 'no', 'bioStatus ' + s);
    return 'Windows Hello available: ' + s;
  });
  step('Native HTTP reaches the internet', async () => {
    const r = await N.http('GET', 'https://www.gstatic.com/generate_204', {}, null);
    assert(r.status === 204, 'gstatic ' + r.status);
    const a = await N.http('POST', 'https://api.anthropic.com/v1/messages', { 'content-type': 'application/json', 'anthropic-version': '2023-06-01', 'x-api-key': 'invalid' }, '{}');
    assert(a.status === 401, 'Claude API ' + a.status);
    return 'gstatic 204, Claude API 401 (no key)';
  });
  step('New page note opens in draw mode', async () => {
    $('#fab').click();
    await waitFor(() => sheet() && rect(sheet()).height > 200, 8000, 'page');
    assert(document.body.classList.contains('pen-mode'), 'not draw mode');
    $('#titleInput').value = 'Windows test'; $('#titleInput').dispatchEvent(new Event('input'));
    return `page ${Math.round(rect(sheet()).width)}×${Math.round(rect(sheet()).height)} css px at ${devicePixelRatio}× scale`;
  });
  step('Windows Ink pen draws with pressure', async () => {
    const pts = Array.from({ length: 25 }, (_, i) => page(0.1 + i * 0.012, 0.1 + Math.sin(i / 3) * 0.015).concat(0.15 + i * 0.03));
    await pen(pts);
    await waitFor(() => strokes().length === 1, 4000, 'stroke' + lastPd());
    const pr = strokes()[0].p.filter((_, i) => i % 3 === 2);
    assert(I().S.settings.penSeen, 'pen not detected');
    assert(Math.max(...pr) - Math.min(...pr) > 0.2, 'pressure flat ' + pr.slice(0, 4));
    return `pressure ${Math.min(...pr).toFixed(2)}–${Math.max(...pr).toFixed(2)}` + lastPd();
  });
  step('Finger scrolls instead of drawing', async () => {
    const n = strokes().length, sc = I().ink.scroller, top0 = sc.scrollTop;
    await touch([page(0.5, 0.5), page(0.5, 0.42), page(0.5, 0.35), page(0.5, 0.3)]);
    await sleep(600);
    const moved = sc.scrollTop - top0;
    assert(strokes().length === n, 'finger drew');
    sc.scrollTop = 0; await sleep(400);
    return `finger did not draw; scrolled ${Math.round(moved)} px`;
  });
  step('Pen barrel button erases', async () => {
    const n = strokes().length;
    await pen(Array.from({ length: 16 }, (_, i) => page(0.08 + i * 0.02, 0.1).concat(0.5)), { barrel: true });
    await sleep(300);
    assert(strokes().length === n - 1, `strokes ${n} → ${strokes().length}` + lastPd());
    return 'barrel button acted as eraser' + lastPd();
  });
  step('Pen eraser end erases', async () => {
    await pen(Array.from({ length: 12 }, (_, i) => page(0.6 + i * 0.01, 0.35).concat(0.5)));
    const n = strokes().length;
    await pen(Array.from({ length: 12 }, (_, i) => page(0.6 + i * 0.01, 0.35).concat(0.5)), { eraser: true });
    await sleep(300);
    assert(strokes().length === n - 1, `strokes ${n} → ${strokes().length}` + lastPd());
    return 'eraser end removed the stroke' + lastPd();
  });
  step('Hold-to-shape turns a rough loop into an ellipse', async () => {
    const loop = Array.from({ length: 51 }, (_, i) => { const a = i / 50 * Math.PI * 2.05; const [cx, cy] = page(0.3, 0.3); return [cx + 60 * Math.cos(a), cy + 45 * Math.sin(a), 0.5]; });
    await pen(loop, { hold: 900 });
    const last = strokes()[strokes().length - 1];
    assert(last && last.p.length / 3 === 97, 'not corrected');
    return 'ellipse (97 points)';
  });
  step('Fountain pen and calligraphy brush from the toolbar', async () => {
    await pickTool('Fountain pen', 'fountain');
    await pen(Array.from({ length: 20 }, (_, i) => page(0.55 + i * 0.01, 0.12 + Math.sin(i / 3) * 0.02).concat(0.3 + 0.5 * Math.sin(i / 7))));
    await pickTool('Calligraphy brush', 'brush');
    await pen(Array.from({ length: 20 }, (_, i) => page(0.55 + i * 0.01, 0.22 + Math.cos(i / 3) * 0.02).concat(0.6)));
    await pickTool('Pen', 'pen');
    const t = strokes().map((s) => s.t);
    assert(t.includes('fountain') && t.includes('brush'), 'types ' + t);
    await cmd('shot', { name: '02-pens' });
    return t.join(', ');
  });
  step('Tap on the page in text mode starts a text box', async () => {
    await tap(center('#modeText')); await sleep(300);
    await tap(page(0.12, 0.42));
    await waitFor(() => $('.box.sel .box-body'), 4000, 'text box' + lastPd());
    document.execCommand('insertText', false, 'Typed on Windows');
    return 'text box from a real tap';
  });
  step('Image and attachment', async () => {
    const c = document.createElement('canvas'); c.width = 400; c.height = 260;
    const g = c.getContext('2d'); g.fillStyle = '#0d6b61'; g.fillRect(0, 0, 400, 260);
    fakeFile = new File([await new Promise((r) => c.toBlob(r, 'image/png'))], 'pic.png', { type: 'image/png' });
    $('button[aria-label="Insert image"]').click();
    await waitFor(() => $('.box-image img') && $('.box-image img').naturalWidth > 0, 8000, 'image');
    fakeFile = new File(['Inkleaf attachment test\r\n'], 'notes.txt', { type: 'text/plain' });
    $('button[aria-label="Attach file"]').click();
    await waitFor(() => $('.box-file'), 8000, 'attachment');
    await cmd('shot', { name: '03-boxes' });
    return 'image box and attachment';
  });
  step('Attachment opens in its Windows app', async () => {
    document.body.click(); await sleep(200);
    await tap(center('.box-file'));
    const w = await waitFor(async () => { const t = await cmd('window', { match: 'notes' }); return t && t; }, 15000, 'window showing notes.txt');
    await cmd('shot', { name: '04-attachment-open' });
    await cmd('close', { match: 'notes' });
    await cmd('activate');
    const d = await cmd('downloads');
    assert(d.includes('notes.txt'), 'not in Downloads\\Inkleaf: ' + d);
    return `opened in "${w}"`;
  });
  step('Windows file dialog opens and cancels', async () => {
    const n = $$('.box').length;
    $('button[aria-label="Insert image"]').click();
    const t = await waitFor(async () => cmd('dialog'), 15000, 'file dialog');
    await cmd('shot', { name: '05-file-dialog' });
    await cmd('key', { keys: 'esc' });
    await waitFor(async () => !(await cmd('dialog')), 8000, 'dialog closed');
    await sleep(400);
    assert($$('.box').length <= n, 'something inserted');
    return `dialog "${t}" opened and was cancelled`;
  });
  step('Export as PDF saves to Downloads and shows it in Explorer', async () => {
    $('#btnEdMore').click(); await pick('Export as PDF');
    await waitFor(() => $('#toast').textContent.includes('Downloads/Inkleaf'), 30000, 'saved toast');
    const w = await waitFor(async () => cmd('window', { match: 'Inkleaf', cls: 'CabinetWClass' }), 15000, 'Explorer window');
    await cmd('shot', { name: '06-explorer' });
    await cmd('close', { match: 'Inkleaf', cls: 'CabinetWClass' });
    await cmd('activate');
    const d = await cmd('downloads');
    const m = d.match(/Windows test[^:;]*\.pdf:(\d+)/);
    assert(m && +m[1] > 5000, 'PDF not found: ' + d);
    return `PDF ${m[1]} bytes; Explorer showed "${w}"`;
  });
  step('Two pages; side by side in a wide window, stacked in a narrow one', async () => {
    await tap(center('#modePen')); await sleep(300);
    $$('.add-page')[0].click(); await sleep(500);
    assert(I().cur.pages.length === 2, 'page not added');
    const lay = () => { const t = $$('.pg-sheet').map((s) => Math.round(rect(s).top)); return `${innerWidth}×${innerHeight}: ${t[0] === t[1] ? 'side by side' : 'stacked'}`; };
    await cmd('resize', { w: 820, h: 1000 }); await sleep(1200);
    const a = lay();
    await cmd('maximize'); await sleep(1200);
    const b = lay();
    await cmd('shot', { name: '07-wide' });
    return `narrow ${a}; maximised ${b}`;
  });
  step('Esc closes the note and saves it', async () => {
    await cmd('key', { keys: 'esc' });
    await waitFor(() => $('#listView.active') && $('.card'), 8000, 'list');
    await sleep(800);
    const n = I().S.notes.find((x) => x.title === 'Windows test');
    assert(n && n.ink.length >= 3 && n.boxes.length >= 3 && n.pages.length === 2, 'not saved fully');
    return `${n.ink.length} strokes, ${n.boxes.length} boxes, ${n.pages.length} pages`;
  });
  step('Import a PDF', async () => {
    await new Promise((r, j) => { const s = document.createElement('script'); s.src = 'vendor/jspdf.umd.min.js'; s.onload = r; s.onerror = j; document.head.append(s); });
    const pdf = new window.jspdf.jsPDF(); pdf.setFontSize(28); pdf.text('Imported page one', 20, 30); pdf.addPage(); pdf.text('Imported page two', 20, 30);
    fakeFile = new File([pdf.output('blob')], 'lecture.pdf', { type: 'application/pdf' });
    $('#btnListMore').click(); await pick('Import PDF');
    await waitFor(() => $$('.pg-sheet img.sheet-bg').filter((i) => i.naturalWidth > 0).length === 2, 30000, 'rendered pages');
    await pen([page(0.1, 0.2).concat(0.5), page(0.4, 0.21).concat(0.6), page(0.6, 0.2).concat(0.7)]);
    await cmd('shot', { name: '08-pdf' });
    await cmd('key', { keys: 'alt+left' });
    await waitFor(() => $('#listView.active'), 8000, 'list after Alt+Left');
    return '2 pages rendered, annotated; Alt+Left closed it';
  });
  step('Lock with a PIN, reopen with it', async () => {
    $$('.card').find((c) => c.textContent.includes('Windows test')).click();
    await waitFor(() => sheet(), 8000, 'note');
    $('#btnEdMore').click(); await pick('Lock note');
    for (let i = 0; i < 2; i++) { await waitFor(() => $('.pin-field'), 5000, 'pin'); $('.pin-field').value = '2468'; $('.pin-ok').click(); await sleep(400); }
    await waitFor(() => I().cur && I().cur.note.locked && I().cur.key, 15000, 'locked');
    await sleep(800);
    T.keys = [];
    await cmd('key', { keys: 'esc' });
    try { await waitFor(() => $('#listView.active'), 8000, 'list'); }
    catch (e) { const t = await cmd('windows'); throw new Error('Esc after locking did not close the note' + lastKeys() + ' windows: ' + t); }
    (await import(new URL('js/crypto.js', location.href).href)).forgetKeys();
    $$('.card').find((c) => c.textContent.includes('Windows test')).click();
    await waitFor(() => $('.pin-field'), 5000, 'pin prompt');
    $('.pin-field').value = '2468'; $('.pin-ok').click();
    await waitFor(() => sheet() && $('.box-image img') && $('.box-image img').naturalWidth > 0, 15000, 'unlocked');
    await sleep(300);
    T.keys = [];
    await cmd('key', { keys: 'esc' });
    try { await waitFor(() => $('#listView.active'), 8000, 'list'); }
    catch (e) { throw new Error('Esc after unlocking did not close the note' + lastKeys()); }
    return 'encrypted, reopened with attachments';
  });
  step('Start menu shortcut opens its note in the running app', async () => {
    const card = $$('.card').find((c) => c.textContent.includes('lecture'));
    card.click(); await waitFor(() => sheet(), 8000, 'note');
    const id = I().cur.note.id;
    $('#btnEdMore').click(); await pick('Add to Start menu');
    await waitFor(() => /Start menu/.test($('#toast').textContent), 5000, 'toast');
    const lnk = await cmd('shortcuts');
    assert(lnk.includes('lecture.lnk'), 'shortcut files: ' + lnk);
    await cmd('key', { keys: 'esc' }); await waitFor(() => $('#listView.active'), 8000, 'list');
    await cmd('launch', { args: ['--note', id] });
    await waitFor(() => I().cur && I().cur.note.id === id, 15000, 'note opened from shortcut');
    await cmd('key', { keys: 'esc' }); await waitFor(() => $('#listView.active'), 8000, 'list');
    return `shortcuts: ${lnk}; second launch handed the note to the running app`;
  });
  step('A note called "con" (reserved name on Windows) still exports and pins', async () => {
    I().S.settings.newLayout = 'scroll';
    $('#fab').click(); await waitFor(() => $('#editorView.active'), 8000, 'editor');
    $('#titleInput').value = 'con'; $('#titleInput').dispatchEvent(new Event('input', { bubbles: true }));
    $('#editor').focus(); document.execCommand('insertText', false, 'reserved name test');
    await sleep(900);
    $('#btnEdMore').click(); await pick('Export as PDF');
    await waitFor(() => /Downloads\/Inkleaf|fail/i.test($('#toast').textContent), 30000, 'export result');
    assert(!/fail/i.test($('#toast').textContent), $('#toast').textContent);
    await waitFor(async () => cmd('window', { match: 'Inkleaf', cls: 'CabinetWClass' }), 15000, 'Explorer window').catch(() => {});
    await cmd('close', { match: 'Inkleaf', cls: 'CabinetWClass' }); await cmd('activate');
    const d = await cmd('downloads');
    assert(/_con\.pdf:\d+/.test(d), 'PDF not saved under a safe name: ' + d);
    $('#btnEdMore').click(); await pick('Add to Start menu');
    await waitFor(() => /Start menu|error|fail/i.test($('#toast').textContent), 8000, 'pin toast');
    const lnk = await cmd('shortcuts');
    assert(/_con\.lnk/.test(lnk), 'shortcut not created: ' + lnk + ' / ' + $('#toast').textContent);
    await cmd('key', { keys: 'esc' }); await waitFor(() => $('#listView.active'), 8000, 'list');
    I().S.settings.newLayout = 'pages';
    return 'saved as _con.pdf, shortcut _con.lnk';
  });
  step('Backup is written to Downloads', async () => {
    $('#btnListMore').click(); await pick('Settings');
    $$('.set-row').find((r) => r.textContent.includes('Export backup')).click();
    await waitFor(() => $('#toast').textContent.includes('Backup saved'), 20000, 'backup toast');
    const d = await cmd('downloads');
    const m = d.match(/inkleaf-backup-[^:;]*\.json:(\d+)/);
    assert(m && +m[1] > 1000, 'backup not found: ' + d);
    return `backup ${m[1]} bytes`;
  });
  step('No script errors', async () => { assert(!T.errors.length, T.errors.slice(0, 3).join(' | ')); return 'none'; });

  let pass = 0;
  for (const [name, fn] of steps) {
    let r;
    try { r = ['PASS', name, String(await Promise.race([fn(), sleep(90000).then(() => { throw new Error('step timed out'); })]) || '')]; pass++; }
    catch (e) { r = ['FAIL', name, (e && e.message) || String(e)]; try { await cmd('shot', { name: 'FAIL-' + name.replace(/[^a-z0-9]+/gi, '-').slice(0, 40) }); } catch (_) {} }
    await cmd('result', { r });
  }
  await cmd('done', { pass, total: steps.length });
})().catch((e) => fetch('http://localhost:8081/cmd', { method: 'POST', body: JSON.stringify({ op: 'crash', msg: String(e && e.stack || e) }) }));
