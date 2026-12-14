// Two browsers meet in a coded room on a local relay: A starts the chat from the landing page, B opens A's share link
// and is asked for the code. Then a reload, an invite link with the code and a name, a wrong code and a save. Fails on any page error. Needs the parent repo's
// local server (`cd .. && make dev`: ws://127.0.0.1:3025, aaronp-relay), a browser and a local port, so it runs from
// `make relay-test`, not `make test`. Each person is an isolated browser context: the chat key is per browser, so two
// tabs of one browser would be one person. Harness and settings: browser.mjs.
import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CODE_WARNING, parseRoomLink, randomPhrase } from '../../transport/room-link.mjs';
import { checkErrors, cleanup, die, sleep, start } from './browser.mjs';

const SERVER = 'ws://127.0.0.1:3025', DB = 'aaronp-relay', CODE = 'k3y';
const q = JSON.stringify;
const step = (name) => console.log('ok - ' + name);
// Finds the page's logic (the Design Component runtime keeps it as `logic`) through React's fiber on the canvas, and
// binds its `model`.
const MODEL = `const el = document.querySelector('canvas');
  let f = el && el[Object.keys(el).find((k) => k.startsWith('__reactFiber'))];
  while (f && !f.stateNode?.logic) f = f.return;
  const logic = f ? f.stateNode.logic : null, model = logic ? logic.model : null`;
// The entry fields once the page has mounted: until then the document holds the raw template, fields and all.
const PROMPT = '#dc-root #rt-join-name', CODE_FIELD = '#dc-root #rt-room-code', TITLE = '#dc-root #rt-start-title';
const has = (text) => `(document.body?.innerText ?? '').includes(${q(text)})`;

async function main() {
  const { origin, shots, open } = await start({ timeoutMs: 180_000 });
  const pages = {};
  const person = async (name) => {
    const p = pages[name] = await open(name, { isolated: true });
    await p.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
    p.go = (url) => p.send('Page.navigate', { url });
    // The page's own model, read from the component that holds it (null until this person is seated).
    p.seats = () => p.ev(`(() => { ${MODEL}; return model ? model.seats.map((x) => x.name).join(',') : null; })()`);
    p.hasSeats = async (names) => {
      for (const end = Date.now() + 15000; (await p.seats()) !== names; await sleep(100)) {
        checkErrors();
        if (Date.now() > end) throw new Error(`${name} should read the seats ${names}, not ${await p.seats()}`);
      }
    };
    p.seated = (what) => p.until(`${name}: ${what}`, `(() => { ${MODEL}; return !!model; })()`, 20000);
    p.panel = async () => { if (!(await p.ev(`!!document.querySelector('.rt-panel')`))) await p.click('button[aria-label="People, pinned, topics and chat history"]'); await p.until(`${name}: the panel opens`, `!!document.querySelector('.rt-panel')`); };
    p.tab = async (label, expected) => {
      await p.panel();
      await p.ev(`[...document.querySelectorAll('.rt-tab')].find((t) => t.textContent.includes(${q(label)})).click()`);
      await p.until(`${name}: the ${label} tab shows "${expected}"`, `document.querySelector('[role=tabpanel][aria-label=${q(label)}]')?.textContent.includes(${q(expected)})`, 15000);
    };
    // Types into a field as a person would, replacing what it held, waits for the page to take it, then presses Enter.
    p.enter = async (sel, text) => {
      await p.until(`${name}: ${sel} is there`, `!!document.querySelector(${q(sel)})`, 20000);
      await p.ev(`(() => { const f = document.querySelector(${q(sel)}); f.focus(); f.select(); })()`);
      await p.send('Input.insertText', { text });
      await p.until(`${name}: the field shows "${text}"`, `document.querySelector(${q(sel)})?.value === ${q(text)}`);
      await p.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' });
      await p.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
    };
    p.say = async (text) => {
      await p.enter('#rt-msg', text);
      await p.until(`${name}: "${text}" sent with no error`, `document.querySelector('#rt-msg').value === '' && document.querySelector('[role=alert]') === null`);
    };
    // The bubble for a message, on this page's own table (bubbleBox is null when the stage isn't drawing it).
    p.bubble = async (text) => { await p.send('Page.bringToFront'); return p.until(`${name}: the bubble "${text}" is on the table`, `(() => { ${MODEL}; const m = model?.messages.find((x) => x.text === ${q(text)}); return !!m && logic.stage.bubbleBox(m.id) !== null; })()`, 15000); };
    p.askedForCode = () => p.until(`${name} is asked for the code`, `${has('This room needs its code.')} && !!document.querySelector(${q(CODE_FIELD)})`, 20000);
    return p;
  };

  const A = await person('A');
  try { await run(); } catch (e) {
    for (const [name, p] of Object.entries(pages)) await p.shot('failed-' + name).catch(() => {});
    console.error('screenshots of the failure: ' + shots);
    throw e;
  }

  async function run() {
    // A phrase with a space and an ampersand, which the link must carry intact.
    const phrase = randomPhrase() + ' & co';
    await A.go(origin + 'index.html');
    await A.until('the landing page loads', `!!document.getElementById('room-phrase')?.value`); // its script has run
    await A.ev(`(() => { const v = { 'room-phrase': ${q(phrase)}, 'room-code': ${q(CODE)}, 'room-name': 'Ana', 'room-server': ${q(SERVER)}, 'room-db': ${q(DB)} };
      for (const [id, x] of Object.entries(v)) document.getElementById(id).value = x;
      document.getElementById('create').click(); })()`);
    const click = (id) => A.ev(`document.getElementById(${q(id)}).click()`);
    const shown = (id) => `!document.getElementById(${q(id)}).hidden`;
    await A.until('the name step shows, with the share card under it', `${shown('step-name')} && !!document.getElementById('share-link').textContent`);
    // The share card: no code by default; "Include the code" adds it with the warning, and unticking removes both.
    const card = () => A.ev(`({ link: document.getElementById('share-link').textContent, warn: document.getElementById('share-warning').hidden ? '' : document.getElementById('share-warning').textContent })`);
    let c = await card();
    if (c.link.includes('code=') || c.warn) throw new Error('the share card should start without the code: ' + q(c));
    await click('opt-code');
    c = await card();
    if (!c.link.includes('code=') || c.warn !== CODE_WARNING) throw new Error('ticking "Include the code" should add code= and the warning: ' + q(c));
    await click('opt-code');
    c = await card();
    if (c.link.includes('code=') || c.warn) throw new Error('unticking should remove code= and the warning: ' + q(c));
    step('the landing share card adds code= and the warning when "Include the code" is on, and removes both when off');
    await click('enter');
    await A.until('A lands on the chat page', `location.pathname.endsWith('/webgl/Main.dc.html')`, 20000);
    await A.seated('seated with no start screen');
    if (await A.ev(`!!document.querySelector(${q(TITLE)})`)) throw new Error('A was shown the start screen');
    await A.hasSeats('Ana');
    step(`A's chat in the coded room "${phrase}" starts by itself from the landing page, titled with the phrase, seated as Ana`);

    await A.tab('People', phrase);
    const link = await A.ev(`document.querySelector('#rt-join-link').value`);
    const route = parseRoomLink(new URL(link).hash);
    if (!link.includes('private=1') || link.includes(CODE) || route.kind !== 'room' || route.link.phrase !== phrase)
      throw new Error('the share link should carry the phrase and private=1, and not the code: ' + link);
    await A.until('the QR code shows', `document.querySelector('img[alt^="QR code"]')?.src.startsWith('data:image/png')`, 15000);
    const ttl = await A.ev(`[...document.querySelectorAll('[role=tabpanel] p')].map((x) => x.textContent).find((t) => t.startsWith('Messages')) ?? ''`);
    if (!/^(Messages vanish \d+ \w+ after they're sent\. Save to keep a copy\.|Messages are kept\.)$/.test(ttl)) throw new Error('no TTL notice: ' + q(ttl));
    console.log('   link: ' + link + '\n   ttl: ' + ttl);
    step('the People tab shows the share link (private=1, no code), its QR code and the TTL notice');

    const B = await person('B');
    await B.go(link);
    await B.askedForCode();
    await B.enter(CODE_FIELD, CODE);
    await B.until('B is asked to join the room', `${has('You’re joining ' + phrase)} && !!document.querySelector(${q(PROMPT)})`, 20000);
    await B.enter(PROMPT, 'Ben');
    await B.seated('seated as Ben');
    for (const p of [A, B]) await p.hasSeats('Ana,Ben');
    step('B opens the link, is asked for the code, types it and joins as Ben; both read the seats Ana and Ben');

    await A.ev(`document.querySelector('button[aria-label="Close panel"]')?.click()`);
    await A.say('hello from Ana');
    await B.say('hello from Ben');
    for (const p of [A, B]) for (const m of ['hello from Ana', 'hello from Ben']) await p.bubble(m);
    step('a message from each shows on both tables');

    // The terminal client in the same room: `chat join` (piped, so no TTY) and a one-shot `chat say`, each with its own HOME.
    const chat = (...args) => {
      const c = spawn(process.execPath, ['cli/chat.mjs', ...args, '--code', CODE, '--server', SERVER, '--db', DB], { env: { ...process.env, HOME: mkdtempSync(join(tmpdir(), 'chat-e2e-')) }, stdio: ['pipe', 'pipe', 'pipe'] });
      c.out = ''; c.err = '';
      c.stdout.on('data', (d) => { c.out += d; }); c.stderr.on('data', (d) => { c.err += d; });
      c.done = new Promise((res) => c.on('close', res));
      return c;
    };
    const exits = async (c, what) => {
      const code = await Promise.race([c.done, sleep(20000).then(() => 'timeout')]);
      if (code !== 0) { c.kill(); throw new Error(`${what} should exit 0, not ${code}: ${c.err}${c.out}`); }
    };
    const term = chat('join', link, '--name', 'Term');
    try {
      await A.until('A sees the seat Term', `(() => { ${MODEL}; return !!model && model.seats.some((x) => x.name === 'Term'); })()`, 20000);
      term.stdin.write('hello from the terminal\n');
      await A.bubble('hello from the terminal');
      await A.say('hi terminal');
      for (const end = Date.now() + 15000; !term.out.includes('Ana: hi terminal'); await sleep(100))
        if (Date.now() > end) throw new Error('the terminal should print "Ana: hi terminal": ' + q(term.out + term.err));
      term.stdin.write('/quit\n');
      await exits(term, 'chat join after /quit');
      const one = chat('say', link, 'one-shot', '--name', 'Term2');
      await exits(one, 'chat say');
      await A.bubble('one-shot');
    } finally { term.kill(); }
    step('chat join seats Term, its line shows on A\'s table, A\'s reply prints as "Ana: hi terminal", /quit exits 0, and chat say shows too');

    // Too big for a room (about 3.4 KB: a poll's text may run to 1000 characters, and each control character is 6 bytes
    // of JSON). Relay's text shows in the error slot and the state doesn't change.
    const count = await A.ev(`(() => { ${MODEL}; return model.messages.length; })()`);
    await A.ev(`(() => { ${MODEL}; logic.apply({ type: 'say', seat: logic.st().speaker, text: '/poll Big? | a' + '\\u0001'.repeat(480) + ' | b' + '\\u0001'.repeat(480), effect: 'auto', target: null, look: null, volume: 0.5 }); })()`);
    await A.until('A is told the payload is too large', `[...document.querySelectorAll('[role=alert]')].some((x) => x.textContent.includes('payload too large'))`, 15000);
    if ((await A.ev(`(() => { ${MODEL}; return model.messages.length; })()`)) !== count) throw new Error('the refused message changed the state');
    step('a message too large for a room shows relay\'s "payload too large" and changes nothing');

    // Page.reload returns as the reload starts, so mark this document and wait for its replacement to mount.
    await B.ev('window.__old = 1');
    await B.send('Page.reload');
    await B.until('B reloads', `!window.__old && !!document.getElementById('dc-root')`, 20000);
    await B.askedForCode();
    await B.enter(CODE_FIELD, CODE);
    await B.seated('back in the seat after a reload');
    if (await B.ev(`!!document.querySelector(${q(PROMPT)})`)) throw new Error('B was asked for a name again');
    await B.hasSeats('Ana,Ben,Term,Term2');
    // Replayed, not necessarily still on screen: a bubble fades after its reading time, and a slow reload can outlast it.
    await B.until('B: A\'s message is replayed', `(() => { ${MODEL}; return !!model?.messages.some((x) => x.text === 'hello from Ana'); })()`, 15000);
    step('B reloads: asked for the code again, then seated with no name prompt, and A\'s message is replayed');

    // A's ✎ options: the code (with its warning) and a name. Typing goes through the page like a person's.
    await A.tab('People', phrase);
    await A.click('button[aria-label="Link options"]');
    await A.until('A sees "Include the code"', `!!document.querySelector('#rt-share-code')`);
    await A.ev(`document.querySelector('#rt-share-code').click()`);
    await A.until('A sees the code warning', `document.querySelector('[role=note]')?.textContent === ${q(CODE_WARNING)}`);
    await A.ev(`(() => { const f = document.querySelector('#rt-share-name'); f.focus(); f.select(); })()`);
    await A.send('Input.insertText', { text: 'Cy' });
    await A.until('the link carries the code and Cy', `(() => { const h = new URLSearchParams(new URL(document.querySelector('#rt-join-link').value).hash.slice(1)); return h.get('code') === ${q(CODE)} && h.get('name') === 'Cy' && !h.has('private'); })()`);
    const invite = await A.ev(`document.querySelector('#rt-join-link').value`);
    step('A turns on "Include the code" (the warning shows) and "Join as" Cy: ' + invite);

    const C = await person('C');
    await C.go(invite);
    await C.seated('seated as Cy from the invite');
    if (await C.ev(`!!document.querySelector(${q(PROMPT)}) || !!document.querySelector(${q(CODE_FIELD)})`)) throw new Error('C was prompted');
    for (const p of [A, C]) await p.hasSeats('Ana,Ben,Term,Term2,Cy');
    const hash = await C.ev('location.hash');
    if (/(^|[#&])(code|name)=/.test(hash) || !hash.includes('private=1')) throw new Error('the address bar still has the invite: ' + hash);
    step('C opens the invite and is seated as Cy with no prompt; the address bar has no code= or name= (' + hash + ')');

    await C.ev('window.__old = 1');
    await C.send('Page.reload');
    await C.until('C reloads', `!window.__old && !!document.getElementById('dc-root')`, 20000);
    await C.askedForCode();
    await C.enter(CODE_FIELD, CODE);
    await C.seated('back in the seat after a reload');
    if (await C.ev(`!!document.querySelector(${q(PROMPT)})`)) throw new Error('C was asked for a name again');
    step('C reloads: asked for the code, then seated again with no name prompt');

    // The HTML view in the same room: the link with ?view=html (before the #) hands E to html/Main.dc.html.
    const E = await person('E');
    await E.go(link.replace('#', '?view=html#'));
    await E.until('E lands on the HTML page', `location.pathname.endsWith('/html/Main.dc.html')`, 20000);
    await E.enter('#dc-root #room-code', CODE);
    await E.enter('#dc-root #join-name', 'Eve');
    await E.until('E is seated on the HTML page', `!!document.querySelector('#dc-root #msg')`, 30000);
    const listed = (text) => `[...document.querySelectorAll('#dc-root .msg')].some((li) => li.querySelector('.msg-text')?.textContent === ${q(text)})`;
    await E.enter('#dc-root #msg', 'from html');
    await A.bubble('from html'); // promptly: a short message's bubble fades after ~4.5s
    await A.say('to html');
    await E.until('E\'s list shows "to html"', listed('to html'), 15000);
    step('E opens the link with ?view=html and lands on the HTML page; E\'s "from html" shows on A\'s table and A\'s "to html" in E\'s list');

    const D = await person('D');
    await D.go(link);
    await D.askedForCode();
    await D.enter(CODE_FIELD, 'nope');
    await D.until('D sees that nobody has started this room', has('Nobody has started this chat yet. If you were given a code, check it'), 20000);
    if (await D.ev(`!!document.querySelector(${q(TITLE)}) || [...document.querySelectorAll('#dc-root button')].some((b) => b.textContent.trim() === 'Start')`)) throw new Error('D was offered Start');
    step('D types the wrong code: "Nobody has started this chat yet…", and no Start');

    await A.tab('People', phrase);
    await A.ev(`[...document.querySelectorAll('[role=tabpanel] button')].find((b) => b.textContent === 'Save').click()`);
    await A.until('A\'s chat is saved', `[...document.querySelectorAll('[role=tabpanel] button')].some((b) => b.textContent === 'Saved')`, 15000);
    await A.go(origin + 'index.html');
    await A.until('the landing page lists the chat', `[...document.querySelectorAll('#saved li')].some((li) => li.textContent.startsWith(${q(phrase)}))`, 15000);
    step('A saves the chat, and the landing page lists it');

    for (const [name, p] of [['B', B], ['C', C], ['D', D]]) { await p.send('Page.bringToFront'); await p.shot('room-' + name); }
    console.log('screenshots: ' + shots);
    checkErrors();
    console.log('PASS');
  }
}

main().then(() => { cleanup(); process.exit(0); }, (e) => die(e.message));
