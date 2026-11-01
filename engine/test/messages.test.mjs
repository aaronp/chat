import { test } from 'node:test';
import assert from 'node:assert/strict';
import { replay } from '../chat.mjs';
import * as messages from '../messages.mjs';
import * as metadata from '../metadata.mjs';

let n = 0;
const ev = (kind, data, author = 'p1', room = null, at = 0) => ({ v: 1, id: 'e' + ++n, chat: 'c', room, author, at, kind, data });
const join = (id, name) => ev('participant.joined', { id, name }, id);
const body = (text) => ({ kind: 'text', text, link: null, poll: null });
const say = (id, text, { author = 'p1', room = null, target = null, meta = null, at = 0 } = {}) => ev('message.sent', { id, body: body(text), target, meta }, author, room, at);
const start = (id, members) => ev('room.started', { id, parent: null, name: id, private: false, members });
const setting = (key, scope, value) => ev('setting.set', { key, scope, value }, scope.participant ?? 'p1');
const people = [join('p1', 'Ada'), join('p2', 'Bo'), join('p3', 'Cy'), join('p4', 'Di')];
const run = (...events) => replay([...people, ...events]);
const lastReason = (s) => s.log.rejected.at(-1)?.reason;

test('a message is stored with its author, room, body and seq', () => {
  const s = run(start('r1', ['p1', 'p2']), say('m1', 'hi', { room: 'r1', at: 9 }));
  assert.deepEqual(messages.get(s, 'm1'), { id: 'm1', seq: 6, at: 9, author: 'p1', room: 'r1', body: body('hi'), target: null, anon: false });
  assert.deepEqual(messages.inRoom(s, 'r1').map((m) => m.id), ['m1']);
  assert.deepEqual(messages.inRoom(s, null), []);
  assert.equal(messages.get(s, 'constructor'), null);
});

test('list keeps send order', () => {
  const s = run(say('m1', 'a'), say('m2', 'b', { author: 'p2' }));
  assert.deepEqual(messages.list(s).map((m) => m.id), ['m1', 'm2']);
});

test('messages stay after any amount of time', () => {
  const s = run(say('m1', 'a', { at: 0 }), say('m2', 'b', { at: 1e12 }));
  assert.equal(messages.list(s).length, 2);
});

test('an unknown author or room is rejected', () => {
  const s = run(say('m1', 'a', { author: 'ghost' }), say('m2', 'b', { room: 'nope' }));
  assert.equal(messages.list(s).length, 0);
  assert.equal(s.log.rejected.length, 2);
});

test('a duplicate message ID is rejected', () => {
  const s = run(say('m1', 'a'), say('m1', 'b'));
  assert.equal(messages.get(s, 'm1').body.text, 'a');
  assert.match(lastReason(s), /already exists/);
});

test('a message into an ended room is accepted into that room', () => {
  const s = run(start('r1', ['p1', 'p2']), ev('room.ended', { room: 'r1' }), say('m1', 'late', { room: 'r1' }));
  assert.equal(messages.get(s, 'm1').room, 'r1');
  assert.equal(s.log.rejected.length, 0);
});

test("a message is anonymous if the room's or the author's setting was on when it was sent", () => {
  const s = run(
    start('r1', ['p1', 'p2']),
    say('m0', 'open'),
    setting('anonymous.room', { room: 'r1' }, true), say('m1', 'room anon', { room: 'r1' }),
    say('m2', 'main', { author: 'p2' }),
    setting('anonymous.self', { participant: 'p2' }, true), say('m3', 'self anon', { author: 'p2' }),
  );
  assert.deepEqual(['m0', 'm1', 'm2', 'm3'].map((id) => messages.get(s, id).anon), [false, true, false, true]);
});

test('turning anonymity off never unmasks earlier messages', () => {
  const s = run(setting('anonymous.self', { participant: 'p1' }, true), say('m1', 'a'), setting('anonymous.self', { participant: 'p1' }, false), say('m2', 'b'));
  assert.equal(messages.get(s, 'm1').anon, true);
  assert.equal(messages.get(s, 'm2').anon, false);
});

test('directing at yourself is rejected', () => {
  const s = run(say('m1', 'a', { target: { kind: 'participant', id: 'p1' } }));
  assert.equal(messages.list(s).length, 0);
  assert.match(lastReason(s), /itself/);
});

test('directing at someone at another table is rejected', () => {
  const s = run(start('r1', ['p3', 'p4']), ev('room.maximised', { room: 'r1' }), say('m1', 'a', { target: { kind: 'participant', id: 'p3' } }), say('m2', 'b', { target: { kind: 'participant', id: 'p2' } }));
  assert.match(s.log.rejected[0].reason, /at another table/);
  assert.equal(messages.get(s, 'm1'), null);
  assert.equal(messages.get(s, 'm2').target.id, 'p2');
});

test('a closed room talks at the table its nearest maximised ancestor is, however deep', () => {
  const s = run(
    ev('room.started', { id: 'outer', parent: null, name: 'Outer', private: false, members: ['p1', 'p2', 'p3'] }),
    ev('room.maximised', { room: 'outer' }),
    ev('room.started', { id: 'inner', parent: 'outer', name: 'Inner', private: false, members: ['p1', 'p2'] }),
    say('m1', 'deep', { room: 'inner' }),
    ev('room.closed', { room: 'outer' }),
    say('m2', 'from the main table', { author: 'p4', target: { kind: 'message', id: 'm1' } }),
  );
  assert.deepEqual(s.log.rejected, []);
  assert.equal(messages.get(s, 'm2').target.id, 'm1');
});

test('replying to a message at another table is rejected', () => {
  const s = run(start('r1', ['p3', 'p4']), ev('room.maximised', { room: 'r1' }),
    say('m1', 'inside', { author: 'p3', room: 'r1' }), say('m2', 'outside', { author: 'p2' }),
    say('m3', 'reply', { target: { kind: 'message', id: 'm1' } }),
    say('m4', 'reply', { author: 'p3', room: 'r1', target: { kind: 'message', id: 'm2' } }),
    say('m5', 'reply', { author: 'p4', room: 'r1', target: { kind: 'message', id: 'm1' } }),
    say('m6', 'reply', { target: { kind: 'message', id: 'm2' } }));
  assert.deepEqual(s.log.rejected.map((r) => r.reason), ['that bubble is at another table', 'that bubble is at another table']);
  assert.deepEqual(messages.list(s).map((m) => m.id), ['m1', 'm2', 'm5', 'm6']);
});

test('an unknown target ID is rejected', () => {
  const s = run(say('m1', 'a', { target: { kind: 'participant', id: 'ghost' } }), say('m2', 'b', { target: { kind: 'message', id: 'ghost' } }));
  assert.equal(messages.list(s).length, 0);
  assert.equal(s.log.rejected.length, 2);
});

test('meta on message.sent lands in metadata in the same step', () => {
  const delivery = { effect: 'shout', volume: 0.9, look: null };
  const s = run(say('m', 'HEY', { meta: { delivery } }));
  assert.deepEqual(metadata.get(s, 'message:m', 'delivery'), delivery);
  assert.deepEqual(metadata.get(s, metadata.target.message('m'), 'delivery'), delivery);
});

test('a rejected message writes no metadata', () => {
  const s = run(say('m', 'a', { author: 'ghost', meta: { delivery: 1 } }));
  assert.equal(metadata.get(s, 'message:m', 'delivery'), undefined);
  assert.deepEqual(metadata.all(s, 'message:m'), {});
});

const LINK = { url: 'https://a.io/x', domain: 'a.io', title: 'X' }, POLL = { question: 'Q?', options: ['A', 'B'] };
for (const [name, b] of [
  ['a poll with no poll', { kind: 'poll', text: '', link: null, poll: null }],
  ['a link with no link', { kind: 'link', text: '', link: null, poll: null }],
  ['a text with a poll', { kind: 'text', text: 'x', link: null, poll: POLL }],
  ['an emoji with a link', { kind: 'emoji', text: '👍', link: LINK, poll: null }],
  ['a poll with a link', { kind: 'poll', text: '', link: LINK, poll: POLL }],
  ['a link with a poll', { kind: 'link', text: '', link: LINK, poll: POLL }],
]) {
  test(`${name} is rejected and not stored`, () => {
    const s = run(ev('message.sent', { id: 'm1', body: b, target: null, meta: null }));
    assert.equal(messages.get(s, 'm1'), null);
    assert.equal(s.log.rejected.length, 1);
  });
}
