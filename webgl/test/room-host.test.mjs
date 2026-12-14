import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chatInfo, newId, participants } from '../../engine/index.mjs';
import { createMemoryHub } from '../../transport/memory.mjs';
import { parseRoomLink, shareLink, stripInvite } from '../../transport/room-link.mjs';
import { privateKeySigner, generatePrivateKey } from '../../transport/room.mjs';
import { savedKey } from '../../store/saved.mjs';
import { createSession } from '../session.mjs';
import { MAX_SEATS } from '../stage-model.mjs';
import * as entry from '../entry.mjs';
import * as identity from '../identity.mjs';
import { createRoomHost } from '../room-host.mjs';

const PAGE = 'https://chat.example/webgl/Main.dc.html';
const tick = () => new Promise((r) => setTimeout(r, 0));
const storage = () => {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), values: () => [...m.values()] };
};

// One host on `hash`. `transport(hub)` can wrap the hub's transport, e.g. to hold `onReady` or capture `onLost`.
function host(hash, { hub = createMemoryHub(), local = storage(), session = storage(), transport = (t) => t, page = PAGE } = {}) {
  const loc = { hash: '#' + hash, pathname: new URL(page).pathname, search: '', href: page + '#' + hash };
  const replaced = [], codes = [];
  const h = createRoomHost({
    route: parseRoomLink(loc.hash), storage: { local, session }, location: loc,
    replaceHash: (x) => { replaced.push(x); loc.hash = '#' + x; loc.href = page + '#' + x; },
    room: {
      connectRoom: async ({ code }) => { codes.push(code); return { ...transport(hub.connect()), address: 'room-addr' }; },
      roomLimits: async () => ({ retentionSecs: 3600 }),
      shareLink, stripInvite, privateKeySigner, generatePrivateKey, savedKey, toDataURL: async (s) => 'qr:' + s,
    },
    identity, entry, createSession, newChatId: newId, maxSeats: MAX_SEATS,
  });
  return { h, hub, local, session, replaced, codes };
}
const until = async (h, phase) => { for (let i = 0; i < 50 && h.state().phase !== phase; i++) await tick(); assert.equal(h.state().phase, phase); };
const handover = (session, room, code, fromLanding = true) => session.setItem('chat.handover', JSON.stringify({ room, code, fromLanding }));

test('invalid link fails with the link reason', () => {
  const { h } = host('room=%20');
  h.open();
  assert.equal(h.state().phase, 'failed');
  assert.match(h.state().reason, /^This chat link doesn’t work/);
});

test('private link without a code asks for one', async () => {
  const { h, codes } = host('room=red-fox&private=1');
  h.open();
  assert.equal(h.state().phase, 'code');
  h.submitCode('  ');
  assert.equal(h.state().phase, 'code');
  assert.equal(h.state().entryError, 'Type the code first.');
  h.submitCode('c');
  assert.equal(h.state().phase, 'loading');
  await until(h, 'entry');
  assert.deepEqual(codes, ['c']);
  assert.equal(h.state().entry.screen, 'unstarted');
  assert.equal(h.state().hasCode, true);
});

test('code is asked again after reload and never stored', async () => {
  const local = storage(), session = storage(), hub = createMemoryHub();
  handover(session, 'room=red-fox&private=1', 'sekrit');
  local.setItem('chat.name', 'Ann');
  const a = host('room=red-fox&private=1', { hub, local, session });
  a.h.open();
  await until(a.h, 'seated');
  a.h.setShare({ includeCode: true });
  await tick();
  for (const v of [...local.values(), ...session.values()]) assert.ok(!v.includes('sekrit'), v);
  const b = host('room=red-fox&private=1', { hub, local, session });
  b.h.open();
  assert.equal(b.h.state().phase, 'code');
});

test('handOver passes the code to the next page once, as the landing page does', async () => {
  const local = storage(), session = storage(), hub = createMemoryHub();
  handover(session, 'room=red-fox&private=1', 'sekrit');
  local.setItem('chat.name', 'Ann');
  const a = host('room=red-fox&private=1', { hub, local, session });
  a.h.open();
  await until(a.h, 'seated');
  a.h.handOver();
  const b = host('room=red-fox&private=1', { hub, local, session });
  b.h.open();
  await until(b.h, 'seated');
  assert.deepEqual(b.codes, ['sekrit']);
  for (const v of [...local.values(), ...session.values()]) assert.ok(!v.includes('sekrit'), v);
});

test('after Exit chat, opening the room again says they rejoined', async () => {
  const local = storage(), session = storage(), hub = createMemoryHub();
  local.setItem('chat.name', 'Ann');
  handover(session, 'room=red-fox', '');
  const a = host('room=red-fox', { hub, local, session });
  a.h.open();
  await until(a.h, 'seated');
  assert.equal((await a.h.session.leaveChat()).error, undefined);
  const me = a.h.state().self;
  assert.equal(a.h.session.chat.state().participants.byId[me].left, true);
  const b = host('room=red-fox', { hub, local });
  b.h.open();
  await until(b.h, 'seated');
  for (let i = 0; i < 20 && b.h.session.chat.state().participants.byId[me].left; i++) await tick();
  assert.equal(b.h.session.chat.state().participants.byId[me].left, undefined);
});

test('invite code and name are stripped from the hash', async () => {
  const hub = createMemoryHub();
  const a = host('room=red-fox', { hub, local: storage() }); a.h.open(); await until(a.h, 'entry');
  a.h.start('Ann'); await until(a.h, 'seated');
  const b = host('room=red-fox&code=c&name=Bob', { hub });
  b.h.open();
  assert.equal(b.replaced.length, 1);
  assert.doesNotMatch(b.replaced[0], /code=|name=/);
  assert.match(b.replaced[0], /private=1/);
  assert.deepEqual(b.codes, ['c']);
  await until(b.h, 'seated');
  assert.equal(participants.get(b.h.session.chat.state(), b.h.state().self).name, 'Bob');
  assert.equal(b.local.getItem('chat.name'), null); // a link's name is never saved
});

test('empty room from the landing page with a saved name auto-starts', async () => {
  const local = storage(), session = storage();
  local.setItem('chat.name', 'Ann');
  handover(session, 'room=red-fox', '');
  const { h } = host('room=red-fox', { local, session });
  h.open();
  await until(h, 'seated');
  assert.equal(entry.entryScreen(h.session.chat.state(), { ready: true, self: h.state().self, maxSeats: MAX_SEATS }).screen, 'seated');
  assert.equal(chatInfo.title(h.session.chat.state()), 'red-fox');
});

test('lost before ready fails, after ready is lost', async () => {
  let lose;
  const held = (t) => ({ ...t, subscribe: ({ onPayload, onLost }) => { lose = onLost; return t.subscribe({ onPayload }); } });
  const a = host('room=red-fox', { transport: held });
  a.h.open(); await tick(); await tick();
  assert.equal(a.h.state().phase, 'loading');
  lose('gone');
  await until(a.h, 'failed');
  assert.equal(a.h.state().reason, 'Could not open this chat: gone.');

  const ready = (t) => ({ ...t, subscribe: (fns) => { lose = fns.onLost; return t.subscribe(fns); } });
  const b = host('room=red-fox', { transport: ready });
  b.h.open(); await until(b.h, 'entry');
  lose('gone');
  await until(b.h, 'lost');
  assert.equal(b.h.state().reason, 'gone');
  assert.equal(b.h.state().entry.screen, 'unstarted');
});

test('share link has private=1 and no code unless includeCode', async () => {
  const { h } = host('room=red-fox&code=sekrit&name=Ann');
  h.open();
  // nobody started it, so start it as Ann
  await until(h, 'entry');
  h.start('Ann'); await until(h, 'seated');
  let sh = h.state().share;
  assert.match(sh.link, /private=1/); assert.doesNotMatch(sh.link, /sekrit|name=/);
  assert.equal(sh.includeCode, false);
  await tick();
  assert.equal(h.state().share.qr, 'qr:' + sh.link);
  h.setShare({ includeCode: true, name: ' Bo ' });
  sh = h.state().share;
  assert.match(sh.link, /code=sekrit/); assert.match(sh.link, /name=Bo(&|$)/);
  assert.equal(sh.name, ' Bo ');
  assert.equal(sh.qr, null);
});

test('a share link made on the HTML page points at the WebGL page (its redirect does the rest)', async () => {
  const { h } = host('room=red-fox', { page: 'https://chat.example/html/Main.dc.html' });
  h.open(); await until(h, 'entry');
  h.start('Ann'); await until(h, 'seated');
  assert.match(h.state().share.link, /^https:\/\/chat\.example\/webgl\/Main\.dc\.html#/);
});

test('savedChat never contains the code', async () => {
  const { h } = host('room=red-fox&code=sekrit');
  h.open(); await until(h, 'entry');
  h.start('Ann'); await until(h, 'seated');
  h.setShare({ includeCode: true });
  const saved = h.savedChat();
  assert.doesNotMatch(JSON.stringify(saved), /sekrit/);
  assert.equal(saved.title, 'red-fox');
  assert.equal(saved.needsCode, true);
  assert.equal(saved.key, savedKey('room-addr', saved.events[0].chat));
  assert.equal(saved.self, h.state().self);
});

test('subscribers hear state changes and session changes; clearError', async () => {
  const { h } = host('room=red-fox');
  let n = 0; const off = h.subscribe(() => n++);
  h.open(); await until(h, 'entry');
  assert.ok(n > 0);
  h.join('  ');
  assert.equal(h.state().entryError, 'Type your name first.');
  off(); const before = n; h.clearError(); assert.equal(n, before);
});
