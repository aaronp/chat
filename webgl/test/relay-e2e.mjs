// Two browsers meet over a local relay: the dashboard starts a chat, others open its join link, and each sees the
// others' seats and messages. Fails on any page error. Needs the local server and `make relay-setup` (README.md), a
// browser and a local port, so it runs from `make relay-test`, not `make test`. Harness and settings: browser.mjs.
import { DEFAULT_DB, DEFAULT_SERVER } from '../../transport/relay-link.mjs';
import { checkErrors, cleanup, die, sleep, start } from './browser.mjs';

const q = JSON.stringify;
const step = (name) => console.log('ok - ' + name);
// Finds the page's logic (the Design Component runtime keeps it as `logic`) through React's fiber on the canvas, and
// binds its `model`.
const MODEL = `const el = document.querySelector('canvas');
  let f = el && el[Object.keys(el).find((k) => k.startsWith('__reactFiber'))];
  while (f && !f.stateNode?.logic) f = f.return;
  const logic = f ? f.stateNode.logic : null, model = logic ? logic.model : null`;
// The name prompt once the page has mounted: until then the document holds the raw template, prompt and all.
const PROMPT = '#dc-root #rt-join-name';

async function main() {
  const { origin, shots, open } = await start({ timeoutMs: 180_000 });
  const pages = {};
  const person = async (name) => {
    const p = pages[name] = await open(name);
    await p.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
    p.go = (url) => p.send('Page.navigate', { url });
    p.text = () => p.ev("document.body?.innerText ?? ''");
    // The page's own model, read from the component that holds it (null until this person is seated).
    p.seats = () => p.ev(`(() => { ${MODEL}; return model ? model.seats.map((x) => x.name).join(',') : null; })()`);
    p.hasSeats = async (names) => {
      for (const end = Date.now() + 15000; (await p.seats()) !== names; await sleep(100)) {
        checkErrors();
        if (Date.now() > end) throw new Error(`${name} should read the seats ${names}, not ${await p.seats()}`);
      }
    };
    p.seated = (what) => p.until(`${name}: ${what}`, `(() => { ${MODEL}; return !!model && !document.querySelector(${q(PROMPT)}); })()`, 20000);
    p.panel = async () => { if (!(await p.ev(`!!document.querySelector('.rt-panel')`))) await p.click('button[aria-label="People, pinned, topics and chat history"]'); await p.until(`${name}: the panel opens`, `!!document.querySelector('.rt-panel')`); };
    p.tab = async (label, expected) => {
      await p.panel();
      await p.ev(`[...document.querySelectorAll('.rt-tab')].find((t) => t.textContent.includes(${q(label)})).click()`);
      await p.until(`${name}: the ${label} tab shows "${expected}"`, `document.querySelector('[role=tabpanel][aria-label=${q(label)}]')?.textContent.includes(${q(expected)})`, 15000);
    };
    p.closePanel = async () => { if (await p.ev(`!!document.querySelector('.rt-panel')`)) await p.click('button[aria-label="Close panel"]'); await p.until(`${name}: the panel closes`, `document.querySelector('.rt-panel') === null`); };
    // Types into a field as a person would, waits for the page to take it, then presses Enter.
    const enter = async (sel, text) => {
      await p.ev(`document.querySelector(${q(sel)}).focus()`);
      await p.send('Input.insertText', { text });
      await p.until(`${name}: the field shows "${text}"`, `document.querySelector(${q(sel)})?.value === ${q(text)}`);
      await p.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' });
      await p.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
    };
    p.say = async (text) => {
      await enter('#rt-msg', text);
      await p.until(`${name}: "${text}" sent with no error`, `document.querySelector('#rt-msg').value === '' && document.querySelector('[role=alert]') === null`);
    };
    // The bubble for a message, on this page's own table (bubbleBox is null when the stage isn't drawing it).
    p.bubble = async (text) => { await p.send('Page.bringToFront'); return p.until(`${name}: the bubble "${text}" is on the table`, `(() => { ${MODEL}; const m = model?.messages.find((x) => x.text === ${q(text)}); return !!m && logic.stage.bubbleBox(m.id) !== null; })()`, 15000); };
    // Each person's table is turned so their own seat is at the bottom, like the demo's first seat.
    p.atBottom = async (who) => { await p.send('Page.bringToFront'); return p.until(`${name}: ${who} sits at the bottom`, `(() => { ${MODEL}; const c = document.querySelector('canvas').getBoundingClientRect(), R = Math.min(c.width, c.height) * 0.405; const h = logic.stage.hitTest(c.width / 2, c.height / 2 + R); return h?.kind === 'seat' && model.seats.find((x) => x.id === h.seat)?.name === ${q(who)}; })()`); };
    p.join = (who) => enter(PROMPT, who);
    return p;
  };

  const A = await person('A');
  try { await run(); } catch (e) {
    for (const [name, p] of Object.entries(pages)) await p.shot('failed-' + name).catch(() => {});
    console.error('screenshots of the failure: ' + shots);
    throw e;
  }

  async function run() {
    await A.go(origin + 'index.html');
    await A.until('the dashboard loads', `!!document.getElementById('start-group')?.value`); // its script has run
    const group = await A.ev(`document.getElementById('start-group').value`), topic = await A.ev(`document.getElementById('start-topic').value`);
    await A.ev(`document.getElementById('start-title').value = 'Friday plans'; document.getElementById('start-name').value = 'Ada'; document.querySelector('#start button').click()`);
    await A.until('A lands in the chat', `location.pathname.endsWith('/webgl/Main.dc.html')`, 20000);
    await A.seated('seated with no name prompt');
    await A.hasSeats('Ada');
    step(`A starts "Friday plans" from the dashboard (${group}.${topic}) and is seated as Ada with no prompt`);

    await A.tab('People', 'Friday plans');
    const link = await A.ev(`document.querySelector('#rt-join-link').value`);
    const want = new URL('webgl/Main.dc.html', origin);
    for (const [k, v] of Object.entries({ server: DEFAULT_SERVER, db: DEFAULT_DB, group, topic })) want.searchParams.set(k, v);
    if (link !== want.toString()) throw new Error(`the join link should be ${want}, not ${link}`);
    step('the People tab shows the join link');

    const B = await person('B');
    await B.go(link);
    await B.until('B is asked to join', `(document.body?.innerText ?? '').includes('You’re joining Friday plans') && !!document.querySelector(${q(PROMPT)})`, 20000);
    await B.join('Ada');
    await B.until('B is told the name is taken', `!!document.querySelector(${q(PROMPT)}) && document.querySelector('[role=alert]')?.textContent.includes('there is already someone called Ada')`, 15000);
    step('B opens the link, and the name "Ada" is refused: there is already someone called Ada');

    await B.ev(`document.querySelector(${q(PROMPT)}).select()`); // typing replaces the refused name
    await B.join('Bo');
    await B.seated('seated as Bo');
    await A.hasSeats('Ada,Bo');
    await B.hasSeats('Ada,Bo');
    step('B joins as Bo, and both pages read two seats, Ada and Bo');

    // The Chat tab keeps only what's minuted. Minuting is the table's setting, so A turning it on reaches B too.
    await A.closePanel();
    await A.click('.rt-rec');
    for (const p of [A, B]) await p.until('minuting is on', `document.querySelector('.rt-rec')?.getAttribute('aria-pressed') === 'true'`, 15000);
    await A.say('hello from A');
    await B.say('hello from B');
    for (const p of [A, B]) for (const m of ['hello from A', 'hello from B']) await p.bubble(m);
    for (const [p, who] of [[A, 'Ada'], [B, 'Bo']]) await p.atBottom(who);
    for (const p of [A, B]) for (const m of ['hello from A', 'hello from B']) await p.tab('Chat', m);
    step('each sees both bubbles on a table turned so their own seat is at the bottom, and both messages in the Chat tab');

    // Page.reload returns as the reload starts, so mark this document and wait for its replacement to mount.
    await B.ev('window.__old = 1');
    await B.send('Page.reload');
    await B.until('B reloads', `!window.__old && !!document.getElementById('dc-root')`, 20000);
    await B.seated('back in the seat after a reload');
    await B.hasSeats('Ada,Bo');
    await B.tab('Chat', 'hello from A');
    if (await B.ev(`!!document.querySelector(${q(PROMPT)})`)) throw new Error('B was asked for a name again');
    step('B reloads: no prompt, still two seats, and A\'s message is in the history');

    const C = await person('C');
    await C.go(link);
    await C.until('C is asked to join', `!!document.querySelector(${q(PROMPT)})`, 20000);
    await C.join('Cam');
    await C.seated('seated as Cam');
    for (const p of [A, B, C]) await p.hasSeats('Ada,Bo,Cam');
    for (const [p, who] of [[A, 'Ada'], [B, 'Bo'], [C, 'Cam']]) await p.atBottom(who); // B's is a reloaded page
    for (const m of ['hello from A', 'hello from B']) await C.tab('Chat', m);
    step('C joins late as Cam: three seats on all three pages, each facing its own seat, and both earlier messages are in C\'s history');

    const D = await person('D');
    const BACK = `!!document.querySelector('a[href="../index.html"]')`;
    const missing = new URL(link); missing.searchParams.set('topic', 'missing');
    await D.go(missing.toString());
    await D.until('a missing topic shows a reason naming it', `(document.body?.innerText ?? '').includes(${q(group + '.missing')}) && ${BACK}`, 20000);
    console.log('   missing topic: ' + (await D.text()).split('\n').filter((l) => l.includes('missing'))[0]);
    step('a link to a missing topic shows a reason naming the topic, and the way back to the dashboard');

    const noDb = new URL(link); noDb.searchParams.delete('db');
    await D.go(noDb.toString());
    await D.until('a link with no db shows a reason naming db', `(document.body?.innerText ?? '').includes('missing db') && ${BACK}`, 20000);
    console.log('   no db: ' + (await D.text()).split('\n').filter((l) => l.includes('missing db'))[0]);
    step('a link with no db shows a reason naming db, and the way back to the dashboard');

    await C.go(origin + 'index.html');
    await C.until('the dashboard loads', `!!document.getElementById('start-group')?.value`); // its script has run
    await C.ev(`document.getElementById('list-group').value = ${q(group)}; document.querySelector('#list button').click()`);
    await C.until('the group lists "Friday plans"', `[...document.querySelectorAll('#list-out a')].some((a) => a.textContent === 'Friday plans')`, 20000);
    await C.ev(`[...document.querySelectorAll('#list-out a')].find((a) => a.textContent === 'Friday plans').click()`);
    await C.seated('the listed chat opens in Cam\'s seat');
    await C.hasSeats('Ada,Bo,Cam');
    const route = await C.ev(`JSON.stringify(ChatRoute.link)`);
    if (route !== q({ server: DEFAULT_SERVER, db: DEFAULT_DB, group, topic })) throw new Error('the listed link opened ' + route);
    step('the dashboard lists "Friday plans" for the group, and its link opens the same chat');

    for (const [name, p] of [['A', A], ['B', B]]) {
      await p.send('Page.bringToFront'); // a background tab doesn't run the panel's slide
      await p.closePanel();
      await p.until(`${name}: the table settles`, `Math.round(document.querySelector('#dc-root canvas').getBoundingClientRect().width) === innerWidth`);
      await p.shot('relay-' + name);
    }
    step('screenshots of A\'s and B\'s tables');
    console.log('screenshots: ' + shots);
    checkErrors();
    console.log('PASS');
  }
}

main().then(() => { cleanup(); process.exit(0); }, (e) => die(e.message));
