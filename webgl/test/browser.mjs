// The browser harness for the page tests: a static server for the repo, headless Chromium (software GL) driven over CDP,
// and every page error collected. `start()` once, then `open()` a page per person: each is its own tab, so its own
// sessionStorage, and `open(label, { isolated: true })` its own localStorage and IndexedDB too. CHROME overrides the
// browser; SMOKE_SHOTS sets where screenshots go (default: a new temp folder).
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { extname, join, resolve, sep } from 'node:path';

export const REPO = resolve(import.meta.dirname, '../..');
const SEND_TIMEOUT_MS = 30_000;
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let chrome = null, server = null, profile = null;
const sockets = [];
export function cleanup() {
  for (const ws of sockets.splice(0)) { try { ws.close(); } catch {} }
  // Its own process group, so the helper processes go too.
  if (chrome?.pid) { try { process.kill(-chrome.pid, 'SIGKILL'); } catch {} }
  chrome = null;
  server?.closeAllConnections(); server?.close(); server = null;
  if (profile) { try { rmSync(profile, { recursive: true, force: true }); } catch {} profile = null; }
}
export function die(message) { cleanup(); console.error('FAIL: ' + message); process.exit(1); }

function findChrome() {
  if (process.env.CHROME) return process.env.CHROME;
  const cache = join(homedir(), 'Library/Caches/ms-playwright');
  const newest = existsSync(cache) ? readdirSync(cache).filter((d) => /^chromium-\d+$/.test(d)).sort((a, b) => b.slice(9) - a.slice(9))[0] : undefined;
  if (newest === undefined) throw new Error('no Playwright Chromium in ' + cache + '; set CHROME to a browser binary');
  const bin = join(cache, newest, 'chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing');
  if (!existsSync(bin)) throw new Error('expected a browser at ' + bin + '; set CHROME to a browser binary');
  return bin;
}

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css' };
function serve() {
  server = createServer((req, res) => {
    const path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    const file = join(REPO, path);
    if (path === '/favicon.ico') { res.writeHead(204).end(); return; }
    if (!file.startsWith(REPO + sep) || !existsSync(file)) { res.writeHead(404).end(); return; }
    res.writeHead(200, { 'content-type': MIME[extname(file)] ?? 'application/octet-stream' }).end(readFileSync(file));
  });
  return new Promise((r) => server.listen(0, '127.0.0.1', () => r(server.address().port)));
}

const errors = [];
let errorsExpected = false;
export function checkErrors() { if (!errorsExpected && errors.length > 0) throw new Error('page errors:\n  ' + errors.join('\n  ')); }
export function expectErrors(on = true) { errorsExpected = on; if (!on) errors.length = 0; }

async function connect(target, origin, label) {
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  sockets.push(ws);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = () => j(new Error('cannot reach the browser')); });
  const pending = new Map();
  let id = 0;
  const report = (text) => errors.push(label ? `${label}: ${text}` : text);
  ws.onmessage = (m) => {
    const d = JSON.parse(m.data);
    if (d.id !== undefined) {
      const p = pending.get(d.id); pending.delete(d.id);
      if (!p) return; // answered after it timed out
      if (d.error) p.reject(new Error(d.error.message)); else p.resolve(d.result);
    } else if (d.method === 'Runtime.exceptionThrown') {
      const x = d.params.exceptionDetails;
      report(x.exception?.description ?? x.text);
    } else if (d.method === 'Runtime.consoleAPICalled' && d.params.type === 'error') {
      report(d.params.args.map((a) => a.value ?? a.description).join(' '));
    } else if (d.method === 'Log.entryAdded' && d.params.entry.level === 'error') {
      // A failed load of ours is an error; a web font that can't be reached (offline) isn't. Nor is the browser reading
      // the <x-dc> template's unfilled SVG attributes ("{{x}}") as HTML before the page mounts, as it always has.
      const e = d.params.entry;
      const foreign = e.source === 'network' && !e.url?.startsWith(origin);
      if (!foreign && !/^Error: <\w+> attribute .*"\{\{[^}]*\}\}"/.test(e.text)) report(`${e.text} ${e.url ?? ''}`);
    }
  };
  // A browser that dies or stops answering fails the call, naming it, instead of hanging until the overall timeout.
  ws.onclose = () => { for (const p of pending.values()) p.reject(new Error('browser connection closed')); pending.clear(); };
  return (method, params = {}) => new Promise((resolve, reject) => {
    const n = ++id;
    const timer = setTimeout(() => { pending.delete(n); reject(new Error(`no answer from the browser to ${method} after ${SEND_TIMEOUT_MS / 1000} s`)); }, SEND_TIMEOUT_MS);
    const done = (fn) => (v) => { clearTimeout(timer); fn(v); };
    pending.set(n, { resolve: done(resolve), reject: done(reject) });
    ws.send(JSON.stringify({ id: n, method, params }));
  });
}

// A page's CDP calls and the helpers every test uses on it.
function pageOf(send, shots) {
  const ev = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result.value;
  };
  const until = async (what, expression, ms = 8000) => {
    const end = Date.now() + ms;
    for (;;) {
      checkErrors();
      if (await ev(expression)) return;
      if (Date.now() > end) throw new Error(`never happened: ${what}`);
      await sleep(100);
    }
  };
  const click = async (sel) => { if (!(await ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return false; e.click(); return true; })()`))) throw new Error('nothing to click: ' + sel); };
  const shot = async (name) => {
    const { data } = await send('Page.captureScreenshot', { format: 'png' });
    writeFileSync(join(shots, name + '.png'), Buffer.from(data, 'base64'));
    return data;
  };
  return { send, ev, until, click, shot };
}

// Starts the server and the browser, and stops both on exit, on a signal, or after `timeoutMs`.
export async function start({ timeoutMs }) {
  process.on('exit', cleanup);
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => die('stopped by ' + sig));
  setTimeout(() => die(`no result after ${timeoutMs / 1000} s`), timeoutMs);
  const origin = `http://127.0.0.1:${await serve()}/`;
  const shots = process.env.SMOKE_SHOTS ?? mkdtempSync(join(tmpdir(), 'chat-smoke-shots-'));
  mkdirSync(shots, { recursive: true });

  profile = mkdtempSync(join(tmpdir(), 'chat-smoke-'));
  chrome = spawn(findChrome(), ['--headless=new', '--remote-debugging-port=0', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--no-first-run', '--user-data-dir=' + profile, 'about:blank'], { stdio: 'ignore', detached: true });
  chrome.on('error', (e) => die('cannot start the browser: ' + e.message));
  const portFile = join(profile, 'DevToolsActivePort');
  let first, debug;
  for (let i = 0; i < 80 && first === undefined; i++) {
    await sleep(250);
    if (!existsSync(portFile)) continue;
    const port = readFileSync(portFile, 'utf8').split('\n')[0];
    if (!port) continue;
    debug = `http://127.0.0.1:${port}`;
    try { first = (await (await fetch(`${debug}/json`, { signal: AbortSignal.timeout(2000) })).json()).find((t) => t.type === 'page'); } catch {}
  }
  if (first === undefined) throw new Error('the browser did not offer a page to debug');

  // The first page is the tab the browser opened with; each later one is a new tab. An `isolated` page gets its own
  // browser context (its own localStorage and IndexedDB), as if it were another browser.
  let browserSend = null;
  const open = async (label, { isolated = false } = {}) => {
    let target;
    if (isolated) {
      browserSend ??= await connect(await (await fetch(`${debug}/json/version`)).json(), origin, 'browser');
      const { browserContextId } = await browserSend('Target.createBrowserContext');
      const { targetId } = await browserSend('Target.createTarget', { url: 'about:blank', browserContextId });
      target = { webSocketDebuggerUrl: `${debug.replace('http', 'ws')}/devtools/page/${targetId}` };
    } else {
      target = first ?? await (await fetch(`${debug}/json/new?about:blank`, { method: 'PUT' })).json();
      first = null;
    }
    const send = await connect(target, origin, label);
    await send('Runtime.enable'); await send('Page.enable'); await send('Log.enable');
    return pageOf(send, shots);
  };
  return { origin, shots, open };
}
