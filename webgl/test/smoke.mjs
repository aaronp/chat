// Opens the real page in Chromium (software GL) and uses it as a person would. Fails on any page error. Not part of
// `make test`, as it needs a browser and a local port: `make smoke`. CHROME overrides the browser; SMOKE_SHOTS sets where
// the screenshots go (default: a new folder under the temp directory).
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { extname, join, resolve, sep } from 'node:path';

const TIMEOUT_MS = 150_000;
const REPO = resolve(import.meta.dirname, '../..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let chrome = null, server = null, ws = null, profile = null;
function cleanup() {
  try { ws?.close(); } catch {}
  // Its own process group, so the helper processes go too.
  if (chrome?.pid) { try { process.kill(-chrome.pid, 'SIGKILL'); } catch {} }
  chrome = null;
  server?.closeAllConnections(); server?.close(); server = null;
  if (profile) { try { rmSync(profile, { recursive: true, force: true }); } catch {} profile = null; }
}
function die(message) { cleanup(); console.error('FAIL: ' + message); process.exit(1); }
process.on('exit', cleanup);
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => die('stopped by ' + sig));
setTimeout(() => die(`no result after ${TIMEOUT_MS / 1000} s`), TIMEOUT_MS);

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
function checkErrors() { if (!errorsExpected && errors.length > 0) throw new Error('page errors:\n  ' + errors.join('\n  ')); }

async function openBrowser(origin) {
  profile = mkdtempSync(join(tmpdir(), 'chat-smoke-'));
  chrome = spawn(findChrome(), ['--headless=new', '--remote-debugging-port=0', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--no-first-run', '--user-data-dir=' + profile, 'about:blank'], { stdio: 'ignore', detached: true });
  chrome.on('error', (e) => die('cannot start the browser: ' + e.message));
  const portFile = join(profile, 'DevToolsActivePort');
  let target;
  for (let i = 0; i < 80 && target === undefined; i++) {
    await sleep(250);
    if (!existsSync(portFile)) continue;
    const port = readFileSync(portFile, 'utf8').split('\n')[0];
    if (!port) continue;
    try { target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.type === 'page'); } catch {}
  }
  if (target === undefined) throw new Error('the browser did not offer a page to debug');
  ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = () => j(new Error('cannot reach the browser')); });
  const pending = new Map();
  let id = 0;
  ws.onmessage = (m) => {
    const d = JSON.parse(m.data);
    if (d.id !== undefined) {
      const p = pending.get(d.id); pending.delete(d.id);
      if (d.error) p.reject(new Error(d.error.message)); else p.resolve(d.result);
    } else if (d.method === 'Runtime.exceptionThrown') {
      const x = d.params.exceptionDetails;
      errors.push(x.exception?.description ?? x.text);
    } else if (d.method === 'Runtime.consoleAPICalled' && d.params.type === 'error') {
      errors.push(d.params.args.map((a) => a.value ?? a.description).join(' '));
    } else if (d.method === 'Log.entryAdded' && d.params.entry.level === 'error') {
      // A failed load of ours is an error; a web font that can't be reached (offline) isn't. Nor is the browser reading
      // the <x-dc> template's unfilled SVG attributes ("{{x}}") as HTML before the page mounts, as it always has.
      const e = d.params.entry;
      const foreign = e.source === 'network' && !e.url?.startsWith(origin);
      if (!foreign && !/^Error: <\w+> attribute .*"\{\{[^}]*\}\}"/.test(e.text)) errors.push(`${e.text} ${e.url ?? ''}`);
    }
  };
  return (method, params = {}) => new Promise((resolve, reject) => { pending.set(++id, { resolve, reject }); ws.send(JSON.stringify({ id, method, params })); });
}

async function main() {
  const port = await serve();
  const origin = `http://127.0.0.1:${port}/`;
  const send = await openBrowser(origin);
  const shots = process.env.SMOKE_SHOTS ?? mkdtempSync(join(tmpdir(), 'chat-smoke-shots-'));
  mkdirSync(shots, { recursive: true });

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
  const q = JSON.stringify;
  const click = async (sel) => { if (!(await ev(`(() => { const e = document.querySelector(${q(sel)}); if (!e) return false; e.click(); return true; })()`))) throw new Error('nothing to click: ' + sel); };
  const size = (width, height) => send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
  const type = async (text) => { await ev(`document.querySelector('#rt-msg').focus()`); await send('Input.insertText', { text }); await until('the box shows what was typed', `document.querySelector('#rt-msg').value === ${q(text)}`); };
  const enter = async () => {
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
  };
  const sent = (what) => until(`${what}: the box cleared with no error`, `document.querySelector('#rt-msg').value === '' && document.querySelector('[role=alert]') === null`);
  const shot = async (name) => {
    const { data } = await send('Page.captureScreenshot', { format: 'png' });
    writeFileSync(join(shots, name + '.png'), Buffer.from(data, 'base64'));
    return data;
  };
  // Decodes screenshots in the page, as Node has no PNG decoder: how many pixels differ between them.
  const compare = (a, b) => ev(`(async () => {
    const pixels = async (b64) => {
      const bmp = await createImageBitmap(await (await fetch('data:image/png;base64,' + b64)).blob());
      const c = new OffscreenCanvas(bmp.width, bmp.height).getContext('2d', { willReadFrequently: true });
      c.drawImage(bmp, 0, 0);
      return c.getImageData(0, 0, bmp.width, bmp.height).data;
    };
    const pa = await pixels(${q(a)}), pb = await pixels(${q(b)});
    let changed = 0;
    for (let i = 0; i < pa.length; i += 4) {
      if (Math.abs(pa[i] - pb[i]) + Math.abs(pa[i + 1] - pb[i + 1]) + Math.abs(pa[i + 2] - pb[i + 2]) > 24) changed++;
    }
    return { changed };
  })()`);
  const step = (name) => console.log('ok - ' + name);
  // Pixels of the 1280x800 layout with the panel closed, once the table has finished sliding back (software GL draws few
  // frames, so that's slow): a new bubble above the speaker's seat, the speaker's seat, Dee's seat opposite, which no bubble
  // of theirs reaches, and the pin on a poll card.
  const BUBBLE = [640, 498], ME = [640, 570], DEE = [640, 60], PINNED_TILE = [1060, 100], POLL_PIN = [760, 339];
  const mouse = (type, [x, y], o = {}) => send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1, ...o });

  try { await run(); } catch (e) {
    await shot('failed').then(() => console.error('screenshot of the failure: ' + join(shots, 'failed.png')), () => {});
    throw e;
  }
  async function run() {

  await send('Runtime.enable'); await send('Page.enable'); await send('Log.enable');
  await size(1280, 800);
  await send('Page.navigate', { url: origin + 'webgl/Main.dc.html' });
  await until('the page mounted', `!!document.querySelector('canvas') && !!document.querySelector('#rt-msg')`, 20000);
  await sleep(1500); // the first bubble's entrance
  if (await ev(`document.querySelector('[role=alert]')?.textContent ?? ''`)) throw new Error('the page shows an error: ' + await ev(`document.querySelector('[role=alert]').textContent`));
  step('the page loads');

  // The table draws: a new bubble changes far more than the idle stage does.
  const idleA = await shot('1-loaded');
  await sleep(800);
  const idleB = await shot('_idle');
  const idle = await compare(idleB, idleA);
  await type('hello table');
  await enter();
  await sent('a message');
  await sleep(1500);
  const after = await shot('2-sent');
  const moved = await compare(after, idleB);
  if (moved.changed < idle.changed + 500) throw new Error(`sending drew nothing: ${moved.changed} pixels changed, ${idle.changed} when idle`);
  step(`a message sends and draws (${moved.changed} pixels changed, ${idle.changed} when idle)`);

  await type('/poll Lunch? | A | B');
  await enter();
  await sent('a poll');
  await sleep(1000);
  await shot('3-poll');

  const closePanel = async () => { await click('button[aria-label="Close panel"]'); await until('the panel closes', `document.querySelector('.rt-panel') === null`); await until('the table settles', `Math.round(document.querySelector('canvas').getBoundingClientRect().width) === innerWidth`); await sleep(500); };
  const tab = async (label, expected) => {
    await ev(`[...document.querySelectorAll('.rt-tab')].find((t) => t.textContent.includes(${q(label)})).click()`);
    const panel = `document.querySelector('[role=tabpanel][aria-label=${q(label)}]')`;
    await until(`the ${label} tab opens showing "${expected}"`, `${panel}?.textContent.includes(${q(expected)})`);
  };
  await click('button[aria-label="People, pinned, topics and chat history"]');
  await until('the panel opens', `!!document.querySelector('.rt-panel')`);
  await tab('Pinned', 'Nothing pinned yet');
  // The card is only on the canvas, so use it: its pin button, at this spot in the 1280x800 layout, works only if it's drawn.
  await closePanel();
  await mouse('mousePressed', POLL_PIN);
  await mouse('mouseReleased', POLL_PIN);
  await click('button[aria-label="People, pinned, topics and chat history"]');
  await until('the panel opens', `!!document.querySelector('.rt-panel')`);
  await tab('Pinned', 'Lunch?');
  step('a poll sends, and its card is on the table');
  await tab('Topics', 'Friday lunch');
  await tab('Themes', 'Rainy ocean');
  await tab('Chat', 'minuting');
  await sleep(500);
  await shot('4-panel');
  step('the Pinned, Topics, Themes and Chat tabs open');

  await click('.rt-rec');
  await until('minuting turns on', `document.querySelector('.rt-rec').getAttribute('aria-pressed') === 'true'`);
  await type('for the record');
  await enter();
  await sent('a minuted message');
  await tab('Chat', 'for the record');
  step('a minuted message appears in the Chat tab');


  await closePanel();
  await type('pin me');
  await enter();
  await sent('a message to pin');
  await sleep(900);
  await mouse('mousePressed', BUBBLE);
  await mouse('mouseMoved', [BUBBLE[0] + 40, BUBBLE[1]]);
  await until('dragging the bubble shows the drop tiles', `document.body.textContent.includes('Pin it to the table')`);
  await mouse('mouseMoved', PINNED_TILE);
  await mouse('mouseReleased', PINNED_TILE);
  await tab('Pinned', 'pin me');
  const pinned = `[...document.querySelectorAll('[role=tabpanel] article')].find((a) => a.textContent.includes('pin me')).textContent`;
  if (!(await ev(pinned)).includes('in the chat')) throw new Error('a new pin should read "in the chat": ' + await ev(pinned));
  // The status goes by the stage's clock: nothing is sent here, and the pin still fades once its bubble has gone.
  for (const end = Date.now() + 25000; ;) {
    await tab('People', 'at the table');
    await tab('Pinned', 'pin me');
    if ((await ev(pinned)).includes('faded from the chat')) break;
    if (Date.now() > end) throw new Error('the pin never read "faded from the chat"');
    await sleep(500);
  }
  await shot('4a-pinned');
  step('a dragged bubble pins, and its status follows the clock');

  // A bubble dropped on the "As an outcome" tile. The tile is drawn in the page, so ask it where the tile is.
  const saveOutcome = async (from, tile = 'As an outcome of “Friday lunch”') => {
    await mouse('mousePressed', from);
    await mouse('mouseMoved', [from[0] + 40, from[1]]);
    await until('dragging the bubble shows the drop tiles', `document.body.textContent.includes(${q(tile)})`);
    await sleep(300);
    const { x, y } = await ev(`(() => { const b = [...document.querySelectorAll('*')].find((e) => e.children.length === 0 && e.textContent.includes('As an outcome')).getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; })()`);
    await mouse('mouseMoved', [x, y]);
    await mouse('mouseReleased', [x, y]);
  };
  await closePanel();
  await type('no topic yet');
  await enter();
  await sent('a message to save with no topic');
  await sleep(900);
  await saveOutcome(BUBBLE, 'As an outcome, with no topic');
  await tab('Topics', 'no topic yet');
  if (!(await ev(`document.querySelector('[role=tabpanel][aria-label="Topics"] [aria-label="Outcomes of No topic"]')?.textContent.includes('no topic yet')`))) throw new Error('the outcome should be listed under No topic');
  step('with no topic set, a bubble saves as an outcome under No topic');

  await tab('Topics', 'Friday lunch');
  await click('[aria-label="Set topic Friday lunch"]');
  await until('the topic becomes current', `!!document.querySelector('[aria-label="Clear topic: Friday lunch"]')`);
  await closePanel();
  await type('we decided');
  await enter();
  await sent('a message to save');
  await sleep(900);
  await saveOutcome(BUBBLE);
  await tab('Topics', 'we decided');
  await closePanel();
  await type('/poll Which? | Ramen | Tacos');
  await enter();
  await sent('a poll to save');
  await sleep(1000);
  await saveOutcome([640, 345]);
  await tab('Topics', 'Ramen 0 · Tacos 0  →  no votes');
  await sleep(500);
  await shot('4a-topics-outcomes');
  step('a saved message and a saved poll show as outcomes of the topic');

  await closePanel();
  await mouse('mousePressed', DEE, { modifiers: 8 });
  await mouse('mouseReleased', DEE, { modifiers: 8 });
  await until('shift-clicking a seat starts a room', `!!document.querySelector('input[aria-label="Room name"]')`);
  await type('in the room');
  await enter();
  await sent('a room message');
  await click('.rt-max');
  await until('maximising shows the way back', `!!document.querySelector('.rt-crumb[aria-label="Back to Everyone"]')`);
  await sleep(1400);
  await shot('4b-room');
  await click('button[aria-label="People, pinned, topics and chat history"]');
  await tab('Chat', 'Rooms over time');
  const cols = `document.querySelectorAll('.rt-col')`;
  if (await ev(`${cols}.length`) !== 2) throw new Error('expected a column for Everyone and one for the room');
  const roomColour = await ev(`getComputedStyle(${cols}[1]).backgroundColor`);
  if (roomColour !== 'rgb(255, 181, 71)') throw new Error('the first room should have the first lane colour, not ' + roomColour);
  await ev(`${cols}[1].click()`);
  await until("the room's column shows its chat", `document.querySelector('section[aria-label^="Room: "]')?.parentElement.textContent.includes('in the room')`);
  await click('[aria-label^="Exit"]');
  await until('back at the overview', `${cols}.length === 2`);
  await ev(`${cols}[0].click()`);
  await until("Everyone's column shows the main table's chat", `document.querySelector('[role=tabpanel]').textContent.includes('for the record') && !document.querySelector('[role=tabpanel]').textContent.includes('in the room')`);
  await shot('4c-columns');
  await closePanel();
  await click('.rt-crumb[aria-label="Back to Everyone"]');
  await until('leaving returns to the main table', `document.querySelector('.rt-crumb[aria-label="Back to Everyone"]') === null`);
  step('a room starts and maximises, and its chat has its own column');

  await sleep(1400); // the zoom back to the main table
  await mouse('mousePressed', ME);
  await mouse('mouseMoved', [ME[0] + 30, ME[1] - 60]);
  await mouse('mouseMoved', [ME[0] + 60, ME[1] - 100]);
  await mouse('mouseReleased', [ME[0] + 60, ME[1] - 100]);
  await click('button[aria-label="People, pinned, topics and chat history"]');
  await tab('People', 'moved');
  await shot('4c-people');
  step('dragging your seat moves it');

  // Anonymous for yourself: the tray's toggle, then the chip beside the box, a sent message, and the People tab's sub-line.
  const tray = () => click('button[aria-label^="More: poll"]');
  const anonButton = `[...document.querySelectorAll('button[aria-pressed]')].find((b) => b.textContent.trim() === 'Anonymous')`;
  const chip = `document.querySelector('button[aria-label="Stop being anonymous"]')`;
  const peopleText = async () => { await tab('People', 'at the table'); return ev(`document.querySelector('[role=tabpanel][aria-label="People"]').textContent`); };
  await tray();
  await until('the tray shows Anonymous', `!!(${anonButton})`);
  await ev(`(${anonButton}).click()`);
  await until('the chip shows you are anonymous', `${chip}?.textContent.includes('Anonymous')`);
  await tray();
  await type('who said this');
  await enter();
  await sent('an anonymous message');
  await until('the chip stays after sending', `!!${chip}`);
  if (!/you · [^\n]*anonymous/.test(await peopleText())) throw new Error('the People tab should say you are anonymous: ' + await peopleText());
  await sleep(500);
  await shot('4c-anonymous');
  await click('button[aria-label="Stop being anonymous"]');
  await until('the chip goes', `${chip} === null`);
  if ((await peopleText()).includes('anonymous')) throw new Error('the People tab still says anonymous');
  step('being anonymous shows the chip and the People sub-line, and turning it off clears both');

  const input = async (sel, text) => { await ev(`document.querySelector(${q(sel)}).focus()`); await send('Input.insertText', { text }); await until('the field shows what was typed', `document.querySelector(${q(sel)}).value === ${q(text)}`); };
  const button = async (text) => { if (!(await ev(`(() => { const b = [...document.querySelectorAll('[role=tabpanel] button')].find((x) => x.textContent.includes(${q(text)})); if (!b) return false; b.click(); return true; })()`))) throw new Error('no button: ' + text); };
  const noError = () => until('no error shows', `document.querySelector('[role=alert]') === null`);
  await tab('Topics', 'Friday lunch');
  await input('#rt-new-topic', 'Smoke topic');
  await button('Set now');
  await until('"Set now" adds the topic and makes it current', `!!document.querySelector('[aria-label="Clear topic: Smoke topic"]') && document.querySelector('[aria-label="Set topic Smoke topic"]')?.disabled === true`);
  await noError();
  await tab('Themes', 'Rainy ocean');
  await button('New theme');
  await input('#rt-theme-name', 'Smoke theme');
  await button('Add & use now');
  await until('"Add & use now" saves the theme and uses it', `document.querySelector('[aria-label="Use theme Smoke theme"]')?.disabled === true && document.querySelector('#rt-theme-name') === null`);
  await noError();
  await sleep(800);
  await shot('4d-topic-theme');
  step('"Set now" and "Add & use now" add the topic and theme and use them');

  const refused = '/poll Refused? | A | B';
  await click('.rt-wheel-btn');
  await click('[aria-label="Turn to Shout"]');
  await until('the wheel lands on Shout', `!!document.querySelector('[aria-label="Send (Shout)"]')`);
  await type(refused);
  await click('[aria-label="Send (Shout)"]');
  await until('the reason shows', `document.querySelector('[role=alert]')?.textContent.includes('poll')`);
  await sleep(300);
  await until('the typed text stays in the box', `document.querySelector('#rt-msg').value === ${q(refused)}`);
  console.log('   refusal: ' + await ev(`document.querySelector('[role=alert]').textContent`));
  await shot('5-refused');
  step('a refusal shows the reason and keeps the text');

  const canvas = `(() => { const c = document.querySelector('canvas'), b = c.getBoundingClientRect(); return { w: Math.round(b.width), h: Math.round(b.height), bw: c.width, bh: c.height }; })()`;
  const before = await ev(canvas);
  await size(1024, 640);
  await until('the canvas follows the window', `(() => { const c = document.querySelector('canvas'), b = c.getBoundingClientRect(); return Math.round(b.width) !== ${before.w} && c.width === Math.round(b.width) && c.height === Math.round(b.height); })()`);
  await sleep(500);
  await shot('6-resized');
  console.log('   canvas: ' + q(before) + ' -> ' + q(await ev(canvas)));
  step('the canvas follows a resize');

  // A fresh table, so nothing else is in the line of fire once the first bubble has gone.
  await size(1280, 800);
  await send('Page.navigate', { url: origin + 'webgl/Main.dc.html' });
  await until('the page mounted again', `!!document.querySelector('canvas') && !!document.querySelector('#rt-msg')`, 20000);
  // Pulls the middle token straight back, which aims at the seat opposite, and reads the aim's label without letting go there.
  const aimOpposite = async (pull) => {
    const rest = await ev(`(() => { const b = document.querySelectorAll('.rt-ammo')[2].getBoundingClientRect(); return [b.x + b.width / 2, b.y + b.height / 2]; })()`);
    await mouse('mousePressed', rest);
    await mouse('mouseMoved', [rest[0], rest[1] + pull]);
    await sleep(150);
    const label = await ev(`document.querySelector('[role=status]')?.textContent ?? ''`);
    await mouse('mouseMoved', rest);
    await mouse('mouseReleased', rest);
    return label;
  };
  const reaches = async (what, pull) => {
    let label;
    for (const end = Date.now() + 20000; Date.now() < end; await sleep(500)) { // the first bubble is in the way until it fades
      label = await aimOpposite(pull);
      if (label.includes('Dee')) return;
    }
    throw new Error(`${what}: a shot should reach Dee, across the table, but the aim reads "${label}"`);
  };
  await reaches('half a pull at 1280x800', 80);
  await size(1920, 1080);
  await until('the canvas follows', `document.querySelector('canvas').getBoundingClientRect().width === 1920`);
  await sleep(1500);
  await reaches('a full pull at 1920x1080', 140);
  // Letting go, in both cases: straight across at Dee, then a full-power miss, far off to the side, which must be accepted.
  const release = async (dx, dy) => {
    const rest = await ev(`(() => { const b = document.querySelectorAll('.rt-ammo')[2].getBoundingClientRect(); return [b.x + b.width / 2, b.y + b.height / 2]; })()`);
    await mouse('mousePressed', rest);
    await mouse('mouseMoved', [rest[0] + dx, rest[1] + dy]);
    await sleep(150);
    const label = await ev(`document.querySelector('[role=status]')?.textContent ?? ''`);
    await mouse('mouseReleased', [rest[0] + dx, rest[1] + dy]);
    await sleep(300);
    const refused = await ev(`document.querySelector('[role=alert]')?.textContent ?? ''`);
    if (refused) throw new Error(`the shot (${label}) was refused: ${refused}`);
    return label;
  };
  await release(0, 140);
  await shot('8-shot-across');
  await sleep(1500);
  if (!(await release(130, 40)).startsWith('Miss')) throw new Error('that shot should have been a miss');
  await shot('8-shot-miss');
  step('the slingshot reaches across the table, in a normal window and a large one');
  await size(1280, 800);
  await sleep(1500);

  await click('button[aria-label^="More: poll"]');
  await ev(`[...document.querySelectorAll('.rt-tray button')].find((b) => b.textContent.includes('Poll')).click()`);
  const fill = async (sel, text) => { await ev(`(() => { const all = document.querySelectorAll(${q(sel)}); all[all.length - 1].focus(); })()`); await send('Input.insertText', { text }); await sleep(60); };
  await fill('input[aria-label="Poll question"]', 'Where should we go for the team lunch next Friday?');
  for (let i = 1; i <= 12; i++) await fill('.rt-tray input[aria-label^="Option"], .rt-tray input[aria-label="Next option"]', `Restaurant number ${i} on the list`);
  if (await ev(`document.querySelectorAll('.rt-tray input[aria-label^="Option"], .rt-tray input[aria-label="Next option"]').length`) !== 12) throw new Error('the poll form should stop at 12 options');
  await until('the form says 12 is the limit', `document.querySelector('.rt-tray').textContent.includes('Polls take up to 12 options.')`);
  await shot('8-poll-form');
  await ev(`[...document.querySelectorAll('.rt-tray button')].find((b) => b.textContent.includes('Send poll')).click()`);
  await until('the poll sends', `document.querySelector('.rt-tray') === null`);
  await sleep(1500);
  const big = await ev(`document.querySelector('[role=alert]')?.textContent ?? ''`);
  if (big) throw new Error('a 12-option poll was refused: ' + big);
  await shot('8-poll-12');
  // The card is only on the canvas: vote on the twelfth option (bottom right), then pin the poll, to read the vote back.
  const TWELFTH = [720, 448], BIG_POLL_PIN = [785, 150];
  await mouse('mousePressed', TWELFTH);
  await mouse('mouseReleased', TWELFTH);
  await sleep(500);
  await shot('8-poll-12-voted');
  await mouse('mousePressed', BIG_POLL_PIN);
  await mouse('mouseReleased', BIG_POLL_PIN);
  await click('button[aria-label="People, pinned, topics and chat history"]');
  await until('the panel opens', `!!document.querySelector('.rt-panel')`);
  await tab('Pinned', 'Restaurant number 12 on the list');
  const card = await ev(`document.querySelector('[role=tabpanel][aria-label="Pinned"]').textContent`);
  if (!card.includes('Restaurant number 12 on the list — 1')) throw new Error('the vote on the twelfth option should count');
  await shot('8-poll-12-pinned');
  await closePanel();
  await size(375, 667);
  await sleep(1500);
  await shot('8-poll-12-phone');
  await size(1280, 800);
  step('a 12-option poll sends from the form, and its twelfth option takes a vote');

  checkErrors();
  rmSync(join(shots, '_idle.png'), { force: true });

  // From file:// the browser refuses the modules, which logs an error, and the page has to say what to do instead.
  errorsExpected = true;
  await send('Page.navigate', { url: 'file://' + join(REPO, 'webgl/Main.dc.html') });
  await until('opening from file:// says to serve the folder', `document.querySelector('body > [role=alert]')?.textContent.includes('make dev')`);
  console.log('   file://: ' + await ev(`document.querySelector('body > [role=alert]').textContent`));
  await shot('7-file');
  step('from file://, the page says to serve the folder');

  console.log('screenshots: ' + shots);
  console.log('PASS');
  }
}

main().then(() => { cleanup(); process.exit(0); }, (e) => die(e.message));
