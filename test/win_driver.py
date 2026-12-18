# Windows functional test driver for Inkleaf. Launches the installed Inkleaf.exe with test/windows-suite.js, then does
# what the page asks over http://localhost:8081/cmd: real Windows Ink pen and touch input (InjectSyntheticPointerInput),
# keys, window size, screenshots, other windows, files. Afterwards restarts the app and checks the notes are still there.
# Usage: python win_driver.py <path to Inkleaf.exe> <out dir>
import ctypes, json, os, subprocess, sys, tempfile, threading, time, glob
from ctypes import wintypes as W
from http.server import ThreadingHTTPServer, BaseHTTPRequestHandler
from PIL import ImageGrab

EXE, OUT = os.path.abspath(sys.argv[1]), os.path.abspath(sys.argv[2])
os.makedirs(OUT, exist_ok=True)
HERE = os.path.dirname(os.path.abspath(__file__))
DATA = os.path.join(tempfile.gettempdir(), 'inkleaf-test-data')
u32 = ctypes.WinDLL('user32', use_last_error=True)
try: u32.SetProcessDpiAwarenessContext(ctypes.c_void_p(-4))
except Exception: pass

# ---------------------------------------------------------------- pointer injection structures
class POINT(ctypes.Structure): _fields_ = [('x', ctypes.c_long), ('y', ctypes.c_long)]
class RECT(ctypes.Structure): _fields_ = [('l', ctypes.c_long), ('t', ctypes.c_long), ('r', ctypes.c_long), ('b', ctypes.c_long)]
class POINTER_INFO(ctypes.Structure):
    _fields_ = [('pointerType', ctypes.c_uint32), ('pointerId', ctypes.c_uint32), ('frameId', ctypes.c_uint32), ('pointerFlags', ctypes.c_uint32),
                ('sourceDevice', ctypes.c_void_p), ('hwndTarget', ctypes.c_void_p), ('ptPixelLocation', POINT), ('ptHimetricLocation', POINT),
                ('ptPixelLocationRaw', POINT), ('ptHimetricLocationRaw', POINT), ('dwTime', ctypes.c_uint32), ('historyCount', ctypes.c_uint32),
                ('InputData', ctypes.c_int32), ('dwKeyStates', ctypes.c_uint32), ('PerformanceCount', ctypes.c_uint64), ('ButtonChangeType', ctypes.c_int)]
class POINTER_PEN_INFO(ctypes.Structure):
    _fields_ = [('pointerInfo', POINTER_INFO), ('penFlags', ctypes.c_uint32), ('penMask', ctypes.c_uint32), ('pressure', ctypes.c_uint32),
                ('rotation', ctypes.c_uint32), ('tiltX', ctypes.c_int32), ('tiltY', ctypes.c_int32)]
class POINTER_TOUCH_INFO(ctypes.Structure):
    _fields_ = [('pointerInfo', POINTER_INFO), ('touchFlags', ctypes.c_uint32), ('touchMask', ctypes.c_uint32), ('rcContact', RECT),
                ('rcContactRaw', RECT), ('orientation', ctypes.c_uint32), ('pressure', ctypes.c_uint32)]
class _PU(ctypes.Union): _fields_ = [('touchInfo', POINTER_TOUCH_INFO), ('penInfo', POINTER_PEN_INFO)]
class POINTER_TYPE_INFO(ctypes.Structure): _fields_ = [('type', ctypes.c_uint32), ('u', _PU)]

u32.CreateSyntheticPointerDevice.restype = ctypes.c_void_p
u32.CreateSyntheticPointerDevice.argtypes = [ctypes.c_uint32, ctypes.c_ulong, ctypes.c_uint32]
u32.InjectSyntheticPointerInput.argtypes = [ctypes.c_void_p, ctypes.POINTER(POINTER_TYPE_INFO), ctypes.c_uint32]
PT_TOUCH, PT_PEN = 2, 3
F_INRANGE, F_INCONTACT, F_FIRSTBUTTON, F_PRIMARY, F_DOWN, F_UPDATE, F_UP = 0x2, 0x4, 0x10, 0x2000, 0x10000, 0x20000, 0x40000
PEN_BARREL, PEN_INVERTED, PEN_ERASER = 0x1, 0x2, 0x4
PEN_DEV = u32.CreateSyntheticPointerDevice(PT_PEN, 1, 1)
TOUCH_DEV = u32.CreateSyntheticPointerDevice(PT_TOUCH, 1, 1)
frame = [0]

def inject(dev, kind, x, y, flags, pressure=0, pen_flags=0, change=0):
    frame[0] += 1
    p = POINTER_TYPE_INFO(); p.type = kind
    info = p.u.penInfo.pointerInfo if kind == PT_PEN else p.u.touchInfo.pointerInfo
    info.pointerType = kind; info.pointerId = 1 if kind == PT_PEN else 0; info.frameId = frame[0]
    info.pointerFlags = flags | F_PRIMARY; info.ptPixelLocation = POINT(int(x), int(y)); info.ButtonChangeType = change
    if kind == PT_PEN:
        p.u.penInfo.penFlags = pen_flags; p.u.penInfo.penMask = 0x1; p.u.penInfo.pressure = max(0, min(1024, int(pressure * 1024)))
    else:
        t = p.u.touchInfo; t.touchMask = 0x1 | 0x4; t.rcContact = RECT(int(x) - 4, int(y) - 4, int(x) + 4, int(y) + 4); t.pressure = 512
    if not u32.InjectSyntheticPointerInput(dev, ctypes.byref(p), 1):
        raise OSError('InjectSyntheticPointerInput failed, error %d' % ctypes.get_last_error())

# ---------------------------------------------------------------- windows
WNDENUMPROC = ctypes.WINFUNCTYPE(W.BOOL, W.HWND, W.LPARAM)
def windows():
    found = []
    def cb(h, _):
        if u32.IsWindowVisible(h):
            b = ctypes.create_unicode_buffer(512); u32.InternalGetWindowText(h, b, 512)   # never sends a message, so a busy window can't block us
            c = ctypes.create_unicode_buffer(256); u32.GetClassNameW(h, c, 256)
            pid = W.DWORD(); u32.GetWindowThreadProcessId(h, ctypes.byref(pid))
            found.append((h, b.value, c.value, pid.value))
        return True
    u32.EnumWindows(WNDENUMPROC(cb), 0)
    return found

state = {'proc': None, 'hwnd': None, 'results': [], 'done': False, 'check': None}
def app_hwnd():
    for h, t, c, pid in windows():
        if t == 'Inkleaf' and pid == state['proc'].pid: return h
    return None

def origin():
    p = POINT(0, 0); u32.ClientToScreen(state['hwnd'], ctypes.byref(p)); return p.x, p.y

def to_screen(pt, dpr):
    ox, oy = origin(); return ox + pt[0] * dpr, oy + pt[1] * dpr

def activate(h=None):
    # bring Inkleaf to the front without a lone Alt key press (that would put the window into menu-keyboard mode)
    h = h or state['hwnd']
    if u32.GetForegroundWindow() == h: return
    if not u32.SetForegroundWindow(h) or u32.GetForegroundWindow() != h:
        maxed = u32.IsZoomed(h)
        u32.ShowWindow(h, 6); time.sleep(0.2); u32.ShowWindow(h, 3 if maxed else 9); u32.SetForegroundWindow(h)
    time.sleep(0.4)

def keys(spec):
    seq = {'esc': [0x1B], 'alt+left': [0x12, 0x25]}[spec]
    for k in seq: u32.keybd_event(k, 0, 1 if k == 0x25 else 0, 0)
    for k in reversed(seq): u32.keybd_event(k, 0, (1 if k == 0x25 else 0) | 2, 0)
    time.sleep(0.3)

def downloads():
    d = os.path.join(os.path.expanduser('~'), 'Downloads', 'Inkleaf')
    return ';'.join(f'{os.path.basename(f)}:{os.path.getsize(f)}' for f in sorted(glob.glob(os.path.join(d, '*'))))

def shortcuts():
    start = os.path.join(os.environ['APPDATA'], 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Inkleaf notes')
    desk = os.path.join(os.path.expanduser('~'), 'Desktop')
    return ';'.join(['start/' + os.path.basename(f) for f in glob.glob(os.path.join(start, '*.lnk'))] +
                    ['desktop/' + os.path.basename(f) for f in glob.glob(os.path.join(desk, '*.lnk'))])

def do(c):
    op, dpr = c.get('op'), c.get('dpr', 1)
    if op == 'pen':
        pts = [to_screen(p, dpr) + (p[2],) for p in c['pts']]
        pf = PEN_BARREL if c.get('barrel') else (PEN_INVERTED | PEN_ERASER) if c.get('eraser') else 0
        hf = PEN_INVERTED if c.get('eraser') else pf
        x, y, pr = pts[0]
        for _ in range(3): inject(PEN_DEV, PT_PEN, x, y, F_INRANGE | F_UPDATE, 0, hf); time.sleep(0.01)
        inject(PEN_DEV, PT_PEN, x, y, F_INRANGE | F_INCONTACT | F_FIRSTBUTTON | F_DOWN, pr, pf, 1)
        for x, y, pr in pts[1:]:
            time.sleep(0.008); inject(PEN_DEV, PT_PEN, x, y, F_INRANGE | F_INCONTACT | F_FIRSTBUTTON | F_UPDATE, pr, pf)
        t0 = time.time()
        while time.time() - t0 < c.get('hold', 0) / 1000:
            time.sleep(0.05); inject(PEN_DEV, PT_PEN, x, y, F_INRANGE | F_INCONTACT | F_FIRSTBUTTON | F_UPDATE, pr, pf)
        inject(PEN_DEV, PT_PEN, x, y, F_INRANGE | F_UP, 0, hf, 2)
        inject(PEN_DEV, PT_PEN, x, y, F_UPDATE, 0, 0)
        time.sleep(0.15); return 'ok'
    if op == 'touch':
        pts = [to_screen(p, dpr) for p in c['pts']]
        inject(TOUCH_DEV, PT_TOUCH, *pts[0], F_INRANGE | F_INCONTACT | F_DOWN)
        for x, y in pts[1:]: time.sleep(0.012); inject(TOUCH_DEV, PT_TOUCH, x, y, F_INRANGE | F_INCONTACT | F_UPDATE)
        inject(TOUCH_DEV, PT_TOUCH, *pts[-1], F_UP)
        time.sleep(0.15); return 'ok'
    if op == 'key': keys(c['keys']); return 'ok'
    if op == 'shot': ImageGrab.grab().save(os.path.join(OUT, c['name'] + '.png')); return c['name']
    if op == 'downloads': return downloads()
    if op == 'shortcuts': return shortcuts()
    if op == 'activate': activate(); return 'ok'
    if op == 'window':
        for h, t, cl, pid in windows():
            if h != state['hwnd'] and c['match'].lower() in t.lower() and (not c.get('cls') or cl == c['cls']): return t
        return ''
    if op == 'close':
        for h, t, cl, pid in windows():
            if h != state['hwnd'] and c['match'].lower() in t.lower() and (not c.get('cls') or cl == c['cls']): u32.PostMessageW(h, 0x10, 0, 0)
        time.sleep(0.8); return 'ok'
    if op == 'windows':
        fg = u32.GetForegroundWindow()
        return '; '.join(f"{t or '(no title)'}[{cl}]{' *front*' if h == fg else ''}" for h, t, cl, pid in windows()[:25])
    if op == 'dialog':
        for h, t, cl, pid in windows():
            if cl == '#32770' and pid == state['proc'].pid: return t or '(untitled)'
        return ''
    if op == 'resize':
        u32.ShowWindow(state['hwnd'], 9); u32.MoveWindow(state['hwnd'], 0, 0, int(c['w']), int(c['h']), True); return 'ok'
    if op == 'maximize': u32.ShowWindow(state['hwnd'], 3); return 'ok'
    if op == 'launch':
        subprocess.Popen([EXE, '--data', DATA] + c['args']); time.sleep(2); return 'ok'
    if op == 'result':
        s, n, m = c['r']; line = f'{s}  {n} — {m}'; print(line, flush=True); state['results'].append(line); return 'ok'
    if op == 'done': state['done'] = True; return 'ok'
    if op == 'alive':
        fg = u32.GetForegroundWindow()
        return 'foreground' if fg == state['hwnd'] else 'background'
    if op == 'check': state['check'] = c; return 'ok'
    if op == 'crash': print('FAIL  Test script crashed — ' + c.get('msg', ''), flush=True); state['results'].append('FAIL  crash'); state['done'] = True; return 'ok'
    return 'unknown op'

class H(BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def cors(self):
        self.send_header('Access-Control-Allow-Origin', '*'); self.send_header('Access-Control-Allow-Headers', '*')
        self.send_header('Access-Control-Allow-Methods', 'POST, OPTIONS'); self.send_header('Access-Control-Allow-Private-Network', 'true')
    def do_OPTIONS(self):
        self.send_response(204); self.cors(); self.end_headers()
    def do_POST(self):
        state['last'] = time.time()
        c = json.loads(self.rfile.read(int(self.headers.get('Content-Length', 0))) or b'{}')
        t = time.time()
        try: ans = do(c)
        except Exception as e: ans = 'error: ' + str(e); print('driver error in', c.get('op'), e, flush=True)
        if c.get('op') == 'alive': print(f"  - alive: page {c.get('visible')}, focus {c.get('focus')}, window {ans}", flush=True)
        elif c.get('op') not in ('result',): print(f"  - {c.get('op')} {c.get('match', c.get('keys', c.get('name', '')))} -> {ans[:80]!r} ({time.time() - t:.2f}s)", flush=True)
        b = ans.encode()
        self.send_response(200); self.cors(); self.send_header('Content-Type', 'text/plain'); self.send_header('Content-Length', str(len(b))); self.end_headers(); self.wfile.write(b)

srv = ThreadingHTTPServer(('127.0.0.1', 8081), H); threading.Thread(target=srv.serve_forever, daemon=True).start()

def start(script):
    state['proc'] = subprocess.Popen([EXE, '--data', DATA, '--selftest', script])
    t0 = time.time()
    state['hwnd'] = None
    while not state['hwnd']:
        state['hwnd'] = app_hwnd()
        if state['hwnd']: break
        if time.time() - t0 > 60: raise SystemExit('Inkleaf window did not appear')
        time.sleep(0.5)
    u32.ShowWindow(state['hwnd'], 3); activate()

print('pen device', bool(PEN_DEV), 'touch device', bool(TOUCH_DEV), flush=True)
start(os.path.join(HERE, 'windows-suite.js'))
t0 = state['last'] = time.time()
while not state['done'] and time.time() - t0 < 1500 and state['proc'].poll() is None and time.time() - state['last'] < 150: time.sleep(0.5)
if not state['done']:
    state['results'].append('FAIL  suite did not finish')
    print('FAIL  suite stopped answering (app exited: %s, last command %.0f s ago)' % (state['proc'].poll(), time.time() - state['last']), flush=True)
ImageGrab.grab().save(os.path.join(OUT, '98-end.png'))

# restart the app: are the notes still there?
u32.PostMessageW(state['hwnd'], 0x10, 0, 0)
try: state['proc'].wait(20)
except Exception: state['proc'].kill()
chk = os.path.join(OUT, 'check.js')
with open(chk, 'w') as f:
    f.write("(async()=>{for(let i=0;i<100&&!window.__inkleaf;i++)await new Promise(r=>setTimeout(r,100));"
            "await fetch('http://localhost:8081/cmd',{method:'POST',body:JSON.stringify({op:'check',notes:window.__inkleaf.S.notes.filter(n=>!n.deleted).map(n=>n.title+(n.locked?' (locked)':''))})});})();")
start(chk)
t0 = time.time()
while not state['check'] and time.time() - t0 < 60: time.sleep(0.5)
ImageGrab.grab().save(os.path.join(OUT, '99-restart.png'))
notes = (state['check'] or {}).get('notes', [])
line = ('PASS' if any(n.startswith('Windows test') for n in notes) else 'FAIL') + f'  Notes kept after closing and restarting the app — {notes}'
print(line, flush=True); state['results'].append(line)
u32.PostMessageW(state['hwnd'], 0x10, 0, 0)

with open(os.path.join(OUT, 'results.txt'), 'w', encoding='utf-8') as f: f.write('\n'.join(state['results']) + '\n')
if os.environ.get('GITHUB_STEP_SUMMARY'):
    with open(os.environ['GITHUB_STEP_SUMMARY'], 'a', encoding='utf-8') as f: f.write('## Inkleaf on Windows\n\n```\n' + '\n'.join(state['results']) + '\n```\n')
sys.exit(0 if state['results'] and all(r.startswith('PASS') for r in state['results']) else 1)
