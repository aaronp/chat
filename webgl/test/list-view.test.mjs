import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSession } from '../session.mjs';
import { createMemoryHub } from '../../transport/memory.mjs';
import { livesOf } from '../stage-model.mjs';
import { listView } from '../list-view.mjs';
import '../chatgl.mjs';

const world = () => {
  let n = 0;
  const s = createSession({ seed: 7, epochMs: 1_750_000_000_000, seats: ['Ada', 'Bo', 'Cam'], newId: () => `x${++n}` });
  const seat = (name) => s.model().seats.find((x) => x.name === name).id;
  const say = (who, text) => ({ type: 'say', seat: seat(who), text, effect: 'auto', target: null, look: null, volume: 0.5 });
  const ok = (a, at) => assert.deepEqual(s.dispatch(a, at), {});
  const msg = (text) => s.model().messages.find((m) => m.text === text);
  const view = (level, now, self = null) => { const v = listView(s.model(), { level, self, now }); return { ...v, items: v.items.filter((i) => i.kind !== 'note') }; };
  const texts = (v) => v.items.map((i) => i.text);
  return { s, seat, say, ok, msg, view, texts };
};

test('kept while off, fading after', () => {
  const { s, say, ok, msg, view, texts } = world();
  ok({ type: 'record', on: true }, 1); ok(say('Ada', 'a'), 2); ok(say('Ada', 'b'), 3);
  ok({ type: 'record', on: false }, 4); ok(say('Ada', 'c'), 5);
  let v = view(null, 60);
  assert.deepEqual(texts(v), ['a', 'b']);
  assert.ok(v.items.every((i) => !i.live && i.kept));
  const lives = livesOf(s.model()), die = (x) => lives.get(msg(x).id).dieAt;
  const now = Math.max(die('a'), die('b')) + 0.01; // a and b have faded, c has not
  assert.ok(die('c') > now);
  v = view(null, now);
  assert.deepEqual(texts(v), ['a', 'b', 'c']);
  assert.deepEqual(v.items.map((i) => i.live), [false, false, true]);
  assert.equal(v.items[2].kept, false);
});

test('disappearing on: a dead bubble leaves the list', () => {
  const { s, say, ok, msg, view } = world();
  ok(say('Ada', 'a'), 1);
  const die = livesOf(s.model()).get(msg('a').id).dieAt;
  assert.equal(view(null, die - 0.1).items.length, 1);
  assert.deepEqual(view(null, die + 0.1).items, []);
});

test('breakout messages carry the room name, and breakout is set while one runs', () => {
  const { s, seat, say, ok, view } = world();
  assert.equal(view(null, 1).breakout, null);
  ok({ type: 'breakout', level: null, members: [seat('Ada'), seat('Bo')], room: { name: 'Side', private: false } }, 1);
  ok(say('Ada', 'in side'), 2);
  const v = view(null, 2.1, seat('Ada'));
  assert.equal(v.items[0].roomName, 'Side');
  assert.equal(v.items[0].mine, true);
  const room = s.model().rooms[0];
  assert.deepEqual({ ...v.breakout }, { room: room.id, name: 'Side', private: false, members: room.members });
});

test("a maximised room's members see its level; crumbs are Everyone > name", () => {
  const { s, seat, say, ok, view, texts } = world();
  ok({ type: 'breakout', level: null, members: [seat('Ada'), seat('Bo')], room: { name: 'Side', private: false } }, 1);
  const id = s.model().rooms[0].id;
  ok({ type: 'maximise', room: id }, 2); ok(say('Ada', 'inside'), 3);
  assert.deepEqual(texts(view(id, 3.1)), ['inside']);
  assert.deepEqual(view(id, 3.1).crumbs, [{ name: 'Everyone', room: null }, { name: 'Side', room: id }]);
  assert.deepEqual(view(null, 3.1).crumbs, [{ name: 'Everyone', room: null }]);
  assert.deepEqual(view(null, 3.1).items, []);
});

test('private room messages are never kept', () => {
  const { s, seat, say, ok, view } = world();
  ok({ type: 'record', on: true }, 1);
  ok({ type: 'breakout', level: null, members: [seat('Ada'), seat('Bo')], room: { name: 'Hush', private: true } }, 2);
  ok(say('Ada', 'secret'), 3);
  const id = s.model().rooms[0].id;
  assert.equal(s.model().history.length, 0);
  assert.deepEqual(view(null, 100).items, []);
  assert.equal(view(null, 3.1).items[0].kept, false);
  assert.ok(id);
});

test('an anonymous message is Someone with no colour', () => {
  const { s, say, ok, view } = world();
  ok({ type: 'anon', seat: null, on: true }, 1); ok(say('Ada', 'who'), 2);
  const i = view(null, 2.1).items[0];
  assert.equal(i.name, 'Someone'); assert.equal(i.color, null);
});

test("only a peer's http(s) link becomes a link: javascript: and other schemes never do", () => {
  const { s, seat, view } = world();
  const sent = (id, url) => s.chat.send({ v: 1, id: 'peer-' + id, chat: s.chat.ctx.chat, room: null, author: seat('Bo'), at: 1_750_000_001_000, kind: 'message.sent',
    data: { id, body: { kind: 'link', text: id, poll: null, link: { url, domain: 'x.test', title: 'T' } }, target: null, meta: null } });
  sent('bad', 'javascript:alert(1)'); sent('data', 'data:text/html,hi'); sent('good', 'HTTPS://x.test/a');
  const links = Object.fromEntries(view(null, 1.5).items.map((i) => [i.text, i.link]));
  assert.equal(links.bad, null);
  assert.equal(links.data, null);
  assert.deepEqual(links.good, { url: 'HTTPS://x.test/a', domain: 'x.test', title: 'T' });
});

test('joins, exits, rejoins and the disappearing switch are notes that never fade', async () => {
  const hub = createMemoryHub();
  let n = 0;
  const peer = () => createSession({ seed: 7, epochMs: Date.now() - 1000, newId: () => `n${++n}`, transport: hub.connect() });
  const a = peer(), b = peer();
  const ida = (await a.join('Ada', '0xAda')).id; await b.join('Bo', '0xBo');
  assert.equal((await b.leaveChat()).error, undefined);
  await b.join('Bo', '0xBo');
  assert.deepEqual(a.dispatch({ type: 'record', on: true }, 5), {});
  assert.deepEqual(a.dispatch({ type: 'record', on: false }, 6), {});
  const notes = listView(a.model(), { level: null, self: ida, now: 1e6 }).items.filter((i) => i.kind === 'note');
  assert.deepEqual(notes.map((i) => i.text), ['Ada joined', 'Bo joined', 'Bo left', 'Bo rejoined', 'Ada turned disappearing messages off', 'Ada turned disappearing messages on']);
  assert.ok(notes.every((i) => i.kept && !i.live));
  assert.equal(a.model().seats.length, 2, 'rejoining keeps the one seat');
});

test('someone who opens the room later sees the same notes, joins included', async () => {
  const hub = createMemoryHub();
  let n = 0;
  const peer = (epochMs) => createSession({ seed: 7, epochMs, newId: () => `l${++n}`, transport: hub.connect() });
  const a = peer(Date.now() - 1000), b = peer(Date.now() - 1000);
  const ida = (await a.join('Ada', '0xAda')).id; await b.join('Bo', '0xBo');
  await b.leaveChat();
  const late = peer(Date.now() + 60_000); // its epoch is after every event, as when the room page connects later
  const texts = (s, self) => listView(s.model(), { level: null, self, now: 1e9 }).items.filter((i) => i.kind === 'note').map((i) => i.text);
  assert.deepEqual(texts(late, null), ['Ada joined', 'Bo joined', 'Bo left']);
  assert.deepEqual(texts(late, null), texts(a, ida));
});

test('in an anonymous room, the disappearing switch says Someone turned it', () => {
  const { s, ok } = world();
  ok({ type: 'anon', seat: null, on: true }, 1);
  ok({ type: 'record', on: true }, 2);
  const notes = listView(s.model(), { level: null, self: null, now: 10 }).items.filter((i) => i.kind === 'note');
  assert.deepEqual(notes.map((i) => i.text), ['Someone turned disappearing messages off']);
});

test('someone who left and then says something is back: rejoined, then their message', async () => {
  const hub = createMemoryHub();
  let n = 0;
  const peer = () => createSession({ seed: 7, epochMs: Date.now() - 1000, newId: () => `r${++n}`, transport: hub.connect() });
  const a = peer(), b = peer();
  const ida = (await a.join('Ada', '0xAda')).id; const idb = (await b.join('Bo', '0xBo')).id;
  await b.leaveChat();
  assert.deepEqual(b.dispatch({ type: 'say', seat: idb, text: 'still here', effect: 'auto', target: null, look: null, volume: 0.5 }, 5), {});
  const items = listView(a.model(), { level: null, self: ida, now: 5.1 }).items.map((i) => i.text);
  assert.deepEqual(items.slice(-3), ['Bo left', 'Bo rejoined', 'still here']);
  assert.equal(a.chat.state().participants.byId[idb].left, undefined);
});
