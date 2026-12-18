# iPadOS Safari test on a macOS runner: boots an iPad simulator, opens the app in Mobile Safari with the suite
# (test/ipad-suite.js) injected, collects the results the page posts back, screenshots the simulator after every
# step, then checks a reload and an offline start with the file server stopped. Output: test/out/.
import json, os, subprocess, sys, threading, time
from http.server import ThreadingHTTPServer, SimpleHTTPRequestHandler, BaseHTTPRequestHandler
from urllib.parse import urlparse, parse_qs

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, 'test', 'out'); os.makedirs(OUT, exist_ok=True)
events = []
FP = int(os.environ.get('FPORT', 8080))  # file server port (results server is always 8081)
def sh(*a, check=True):
    r = subprocess.run(a, capture_output=True, text=True)
    if check and r.returncode: raise SystemExit(f'{a} failed: {r.stderr[-800:]}')
    return r.stdout


class Files(SimpleHTTPRequestHandler):
    def __init__(self, *a, **k): super().__init__(*a, directory=ROOT, **k)
    def log_message(self, *a): pass
    def do_GET(self):
        u = urlparse(self.path); q = parse_qs(u.query)
        if u.path in ('/app/', '/app/index.html') and 'selftest' in q:
            html = open(os.path.join(ROOT, 'app', 'index.html')).read()
            add = '<script src="/test/ipad-suite.js"></script>'
            b = html.replace('</body>', add + '</body>').encode()
            self.send_response(200); self.send_header('Content-Type', 'text/html'); self.send_header('Cache-Control', 'no-store')
            self.send_header('Content-Length', str(len(b))); self.end_headers(); self.wfile.write(b); return
        return super().do_GET()


class Results(BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def do_OPTIONS(self):
        self.send_response(204); self.send_header('Access-Control-Allow-Origin', '*'); self.send_header('Access-Control-Allow-Headers', '*'); self.end_headers()
    def do_POST(self):
        body = self.rfile.read(int(self.headers.get('Content-Length', 0)))
        try:
            e = json.loads(body)
            if 'r' in e:  # screenshot this step before the page moves on (the page waits for this reply)
                n = sum(1 for x in events if 'r' in x) + 1
                shot(f"{n:02d}-{e['r'][0]}")
            events.append(e)
        except Exception as x: print('result server:', x, flush=True)
        self.send_response(204); self.send_header('Access-Control-Allow-Origin', '*'); self.end_headers()


files = ThreadingHTTPServer(('127.0.0.1', FP), Files); threading.Thread(target=files.serve_forever, daemon=True).start()
res = ThreadingHTTPServer(('127.0.0.1', 8081), Results); threading.Thread(target=res.serve_forever, daemon=True).start()

devs = json.loads(sh('xcrun', 'simctl', 'list', 'devices', 'available', '-j'))['devices']
ipads = [(rt, d) for rt, ds in devs.items() for d in ds if d['name'].startswith('iPad')]
ipads.sort(key=lambda x: (x[0], 'Pro 13' in x[1]['name'], 'Pro' in x[1]['name']))
rt, dev = ipads[-1]
udid = dev['udid']
print(f"Simulator: {dev['name']} ({rt.split('.')[-1]})", flush=True)
sh('xcrun', 'simctl', 'boot', udid, check=False)
sh('xcrun', 'simctl', 'bootstatus', udid, '-b')
shot = lambda name: sh('xcrun', 'simctl', 'io', udid, 'screenshot', os.path.join(OUT, name + '.png'), check=False)
def open_url(u):
    # a freshly booted simulator can time out launching Safari the first time: retry
    for i in range(4):
        r = subprocess.run(['xcrun', 'simctl', 'openurl', udid, u], capture_output=True, text=True)
        if r.returncode == 0: return
        print(f'openurl attempt {i + 1} failed: {r.stderr.strip()[:160]}', flush=True); time.sleep(15)
    raise SystemExit('Safari did not open ' + u)
time.sleep(20)  # let SpringBoard finish starting after boot

lines, fails = [], 0
def out(s):
    global fails
    print(s, flush=True); lines.append(s); fails += s.startswith('FAIL')

open_url(f'http://localhost:{FP}/app/?selftest=1')
t0, k, n, finished = time.time(), 0, 0, False
while time.time() - t0 < 1500 and not finished:
    while k < len(events):
        e = events[k]; k += 1
        if 'ua' in e: out(f"Safari: {e['ua']} · {e['touch']} touch points · {e['size']} css px")
        if 'r' in e:
            n += 1; s, name, msg = e['r']; out(f'{s}  {name} — {msg}')
        if e.get('done'): finished = True
    time.sleep(0.3)
if not finished: out('FAIL  Suite did not finish in Mobile Safari (no result for 25 minutes)'); shot('timeout')

k = len(events)
open_url(f'http://localhost:{FP}/test/check.html'); time.sleep(10)
chk = next((e['check'] for e in events[k:] if 'check' in e), None)
shot('98-storage-check')
ok = bool(chk and any(t.startswith('iPad test') for t in chk['notes']) and chk['worker'])
out(('PASS' if ok else 'FAIL') + f"  Stored notes read back by a fresh page; offline worker active — {chk}")
files.shutdown(); files.server_close(); time.sleep(1)
open_url(f'http://localhost:{FP}/app/'); time.sleep(8)
shot('99-offline-start')
out('INFO  Offline start: file server stopped, app reopened — see 99-offline-start.png')

with open(os.path.join(OUT, 'results.txt'), 'w') as f: f.write('\n'.join(lines) + '\n')
if os.environ.get('GITHUB_STEP_SUMMARY'):
    with open(os.environ['GITHUB_STEP_SUMMARY'], 'a') as f: f.write('## Inkleaf on iPadOS Safari\n\n```\n' + '\n'.join(lines) + '\n```\n')
sys.exit(1 if fails else 0)
