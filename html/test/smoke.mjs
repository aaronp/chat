// The HTML chat page at phone size, as two people would use it: Ada comes from the landing page on an iPhone (so the
// WebGL page hands her to this one), Bo opens her share link in his own browser. They talk, Ada starts a breakout,
// maximises it and leaves it, and keeps a message with disappearing messages off. Fails on any page error, on
// sideways scrolling, a composer off screen, or a button under 44px. Needs the parent's local relay
// (`cd .. && make dev`: ws://127.0.0.1:3025, aaronp-relay), a browser and a local port: `make html-smoke`.
// Harness and settings: ../../webgl/test/browser.mjs.
import { randomPhrase } from '../../transport/room-link.mjs';
import { checkErrors, cleanup, die, expectErrors, sleep, start } from '../../webgl/test/browser.mjs';

const SERVER = 'ws://127.0.0.1:3025', DB = 'aaronp-relay', W = 390, H = 760;
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
const q = JSON.stringify;
const step = (name) => console.log('ok - ' + name);
// The list item whose text is exactly `text`, as an expression (null when there's none).
const note = (start) => `[...document.querySelectorAll('#dc-root .note-line')].some((li) => li.querySelector('.msg-text')?.textContent.startsWith(${q(start)}))`;
const item = (text) => `[...document.querySelectorAll('#dc-root .msg')].find((li) => li.querySelector('.msg-text')?.textContent === ${q(text)}) ?? null`;
const button = (label) => `[...document.querySelectorAll('#dc-root button')].find((b) => b.textContent.trim() === ${q(label)} || b.getAttribute('aria-label') === ${q(label)})`;

async function main() {
  const { origin, shots, open } = await start({ timeoutMs: 240_000 });
  const pages = {};
  const person = async (name) => {
    const p = pages[name] = await open(name, { isolated: true });
    await p.send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 2, mobile: true });
    await p.send('Emulation.setUserAgentOverride', { userAgent: IPHONE });
    p.go = (url) => p.send('Page.navigate', { url });
    p.tap = async (label) => { await p.until(`${name}: "${label}" is there`, `!!(${button(label)})`, 15000); await p.ev(`(${button(label)}).click()`); };
    // Types into a field (by id) as a person would, replacing what it held, then presses Enter.
    p.enter = async (field, text) => {
      const sel = '#dc-root ' + field; // the raw template holds the same ids until the page mounts
      await p.until(`${name}: ${sel} is there`, `!!document.querySelector(${q(sel)})`, 20000);
      await p.ev(`(() => { const f = document.querySelector(${q(sel)}); f.focus(); f.select(); })()`);
      await p.send('Input.insertText', { text });
      await p.until(`${name}: the field shows "${text}"`, `document.querySelector(${q(sel)})?.value === ${q(text)}`);
      await p.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' });
      await p.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
    };
    p.say = async (text) => {
      await p.enter('#msg', text);
      await p.until(`${name}: "${text}" sent with no error`, `document.querySelector('#dc-root #msg').value === '' && !document.querySelector('#dc-root [role=alert]')`);
      await p.until(`${name}: "${text}" is in the list`, `!!(${item(text)})`, 15000);
    };
    p.seated = () => p.until(`${name} is seated`, `!!document.querySelector('#dc-root #msg')`, 30000);
    p.people = async () => { if (!(await p.ev(`!!document.querySelector('#dc-root .people')`))) await p.tap('People'); };
    p.closePeople = async () => { if (await p.ev(`!!document.querySelector('#dc-root .people')`)) await p.tap('Close people'); };
    // The phone layout holds: nothing scrolls sideways, the composer is on screen, and every button is a 44px target.
    p.layout = async (when) => {
      const r = await p.ev(`(() => {
        const c = document.querySelector('#dc-root #msg')?.closest('form')?.getBoundingClientRect();
        const small = [...document.querySelectorAll('#dc-root button')].map((b) => [b, b.getBoundingClientRect()]).filter(([, r]) => r.height > 0 && r.height < 44).map(([b, r]) => (b.getAttribute('aria-label') || b.textContent.trim()) + ' ' + r.height);
        return { sw: document.documentElement.scrollWidth, bottom: c ? c.bottom : null, ih: innerHeight, small };
      })()`);
      if (r.sw > W) throw new Error(`${name} (${when}): the page scrolls sideways (${r.sw}px wide)`);
      if (r.bottom === null || r.bottom > r.ih) throw new Error(`${name} (${when}): the composer is off screen (bottom ${r.bottom} of ${r.ih})`);
      if (r.small.length) throw new Error(`${name} (${when}): buttons under 44px: ${r.small.join(', ')}`);
    };
    return p;
  };

  try { await run(); } catch (e) {
    for (const [name, p] of Object.entries(pages)) await p.shot('failed-' + name).catch(() => {});
    console.error('screenshots of the failure: ' + shots);
    throw e;
  }

  async function run() {
    const phrase = randomPhrase();
    const A = await person('Ada');
    await A.go(origin + 'index.html');
    await A.until('the landing page loads', `!!document.getElementById('room-phrase')?.value`);
    await A.ev(`(() => { const v = { 'room-phrase': ${q(phrase)}, 'room-code': '', 'room-name': 'Ada', 'room-server': ${q(SERVER)}, 'room-db': ${q(DB)} };
      for (const [id, x] of Object.entries(v)) document.getElementById(id).value = x;
      document.getElementById('create').click(); })()`);
    await A.until('the name step shows', `!document.getElementById('step-name').hidden`);
    await A.ev(`document.getElementById('enter').click()`);
    await A.until('Ada lands on the HTML page', `location.pathname.endsWith('/html/Main.dc.html')`, 20000);
    await A.seated();
    await A.until('the header shows the title', `document.querySelector('#dc-root header')?.textContent.includes(${q(phrase)})`);
    await A.layout('seated');
    step(`Ada's iPhone opens the HTML page from the landing page, and the chat "${phrase}" starts with her in it`);

    await A.people();
    await A.until('the share link shows', `!!document.querySelector('#dc-root #join-link')?.value`);
    const link = await A.ev(`document.querySelector('#dc-root #join-link').value`);
    await A.until('the QR code shows', `document.querySelector('#dc-root img[alt^="QR code"]')?.src.startsWith('data:image/png')`, 15000);
    await A.layout('People open');
    await A.shot('html-Ada-people');
    await A.closePeople();
    step('People holds the share link and its QR code: ' + link);

    const B = await person('Bo');
    await B.go(link);
    await B.enter('#join-name', 'Bo');
    await B.seated();
    step('Bo opens the link and joins as Bo');

    await A.say('hi');
    if (!(await A.ev(`(${item('hi')}).dataset.mine === 'true' && (${item('hi')}).getBoundingClientRect().left > ${W / 4}`))) throw new Error('Ada\'s "hi" should be on the right');
    await B.until('Bo sees "hi" from Ada', `(${item('hi')})?.querySelector('.msg-name')?.textContent === 'Ada'`, 15000);
    await B.say('hello Ada');
    await A.until('Ada sees Bo\'s reply on the left', `(${item('hello Ada')})?.dataset.mine === 'false' && (${item('hello Ada')}).getBoundingClientRect().left < ${W / 4}`, 15000);
    await B.layout('talking');
    step('Ada\'s "hi" is on her right, Bo sees it with her name, and his reply is on Ada\'s left');

    await A.people();
    await A.until('Bo is in People', `!!document.querySelector('#dc-root .people input[type=checkbox][aria-label="Bo"]')`);
    await A.ev(`document.querySelector('#dc-root .people input[type=checkbox][aria-label="Bo"]').click()`);
    await A.tap('Start breakout');
    await A.closePeople();
    await A.until('the banner names both', `(() => { const b = document.querySelector('#dc-root [aria-label="Breakout room"]'); return !!b && b.textContent.includes('Ada') && b.textContent.includes('Bo'); })()`);
    const room = await A.ev(`document.querySelector('#dc-root input[aria-label="Room name"]').value`);
    await A.layout('breakout');
    await A.tap('Maximise');
    await A.until('the breadcrumb reads Everyone › room', `document.querySelector('#dc-root nav[aria-label="Rooms you are in"]')?.textContent.replace(/\\s+/g, ' ').trim() === ${q('Everyone › ' + room)}`);
    await A.tap('Back to Everyone');
    await A.until('the crumb is gone and the banner offers to end the breakout', `!document.querySelector('#dc-root nav[aria-label="Rooms you are in"]') && !!(${button('Back to everyone')})`);
    step(`Ada ticks Bo and starts a breakout ("${room}"), maximises it (Everyone › ${room}), and leaves it from the crumb`);

    await A.until('"hi" has faded', `!(${item('hi')})`, 20000);
    await A.people();
    await A.tap('Disappearing messages on');
    await A.until('the toggle reads off', `!!(${button('Disappearing messages off')})`);
    await A.closePeople();
    await A.say('kept');
    await sleep(9000); // past a short message's reading time
    await A.until('"kept" is still there, no longer live', `(${item('kept')})?.dataset.live === 'false'`, 10000);
    step('"hi" leaves after its lifetime; with disappearing messages off, "kept" stays after its own');
    await A.until('the list notes who joined and the switch', `${note('Bo joined')} && ${note('Ada turned disappearing messages off')}`);
    step('the list notes "Bo joined" and "Ada turned disappearing messages off"');

    if (await A.ev(`!!(${item('kept')}).querySelector('[aria-label="Message actions"]')`)) throw new Error('a faded message should have no actions');
    await A.say('react to me');
    await A.ev(`(${item('react to me')}).querySelector('[aria-label="Message actions"]').click()`);
    await A.until('the actions menu opens', `!!document.querySelector('#dc-root [role=menu]')`);
    await A.layout('menu open');
    await A.ev(`document.querySelector('#dc-root [role=menu] [aria-label="React 👍"]').click()`);
    await A.until('the reaction shows', `(${item('react to me')})?.querySelector('.msg-reacts')?.textContent.includes('👍')`, 15000);
    await B.until('Bo sees the reaction', `(${item('react to me')})?.querySelector('.msg-reacts')?.textContent.includes('👍')`, 15000);
    await A.layout('end');
    step('a faded message has no ⋯; on a live one, ⋯ → 👍 shows the reaction for both');

    // A tap that lands after the bubble died: the menu's own Pin handler, kept from before, runs once it has gone.
    await A.say('pin me');
    await A.ev(`(${item('pin me')}).querySelector('[aria-label="Message actions"]').click()`);
    await A.until('the actions menu opens', `!!document.querySelector('#dc-root [role=menu]')`);
    await A.ev(`(() => { const b = [...document.querySelectorAll('#dc-root [role=menu] button')].find((x) => x.textContent.trim() === 'Pin');
      window.__pin = b[Object.keys(b).find((k) => k.startsWith('__reactProps'))].onClick; })()`);
    await A.until('"pin me" has faded and its menu with it', `(${item('pin me')})?.dataset.live === 'false' && !document.querySelector('#dc-root [role=menu]')`, 20000);
    await A.ev('window.__pin()');
    await A.until('the refusal shows as text', `/fading|no longer on stage/.test(document.querySelector('#dc-root [role=alert]')?.textContent ?? '')`);
    if (await A.ev(`(${item('pin me')}).querySelector('[aria-label="Pinned"]') !== null`)) throw new Error('a faded bubble was pinned');
    step('a Pin tapped after its bubble faded is refused, and the refusal shows: ' + await A.ev(`document.querySelector('#dc-root [role=alert]').textContent`));

    for (const [name, p] of Object.entries(pages)) { await p.send('Page.bringToFront'); await p.shot('html-' + name); }
    await A.send('Emulation.setDeviceMetricsOverride', { width: 1000, height: H, deviceScaleFactor: 1, mobile: false });
    await A.until('People sits beside the list', `(() => { const a = document.querySelector('#dc-root aside.people'), l = document.querySelector('#dc-root .list');
      return !!a && !!l && a.getBoundingClientRect().left >= l.getBoundingClientRect().right - 1 && !(${button('People')}); })()`);
    await A.shot('html-Ada-wide');
    step('wider than 600px, People is a panel beside the list');
    await A.tap('Close people');
    await A.until('the panel collapses and People comes back', `!document.querySelector('#dc-root aside.people') && !!(${button('People')})`);
    await A.tap('Share');
    await A.until('Share opens the panel at the join link', `document.activeElement?.id === 'join-link' && !!document.querySelector('#dc-root aside.people.side')`);
    step('the wide panel collapses, and Share beside the title opens it at the join link');
    await B.people();
    await B.ev(`[...document.querySelectorAll('#dc-root a')].find((a) => a.textContent.trim() === 'Exit chat').click()`);
    await A.until('Ada sees that Bo left', note('Bo left'), 15000);
    step('Bo taps Exit chat: Ada\'s list notes "Bo left"');
    checkErrors();

    // The room client fails to load (blocked here): the page shows the host's card instead of failing to render.
    expectErrors();
    const C = await person('Cy');
    await C.send('Network.enable');
    await C.send('Network.setBlockedURLs', { urls: ['*transport/room.mjs'] });
    await C.go(link);
    await C.until('the "did not load" card shows', `document.querySelector('#dc-root')?.textContent.includes('The relay client did not load')`, 15000);
    step('with the relay client blocked, a room link shows "The relay client did not load…"');
    console.log('screenshots: ' + shots);
    console.log('PASS');
  }
}

main().then(() => { cleanup(); process.exit(0); }, (e) => die(e.message));
