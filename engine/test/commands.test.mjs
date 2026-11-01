import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as c from '../commands.mjs';
import { apply, initialState, isRejected } from '../chat.mjs';
import * as messages from '../messages.mjs';

let n = 0;
const ctx = { chat: 'c', newId: () => 'id' + ++n, now: () => 5 };
const ok = (r) => { assert.equal(r.error, undefined, r.error); return r.event; };
const step = (s, r) => apply(s, ok(r));
const initialWith = (s) => step(s, c.endRoom(s, { author: 'p1', room: 'r1' }, ctx));
const world = () => {
  let s = initialState();
  for (const [id, name] of [['p1', 'Ada'], ['p2', 'Bo'], ['p3', 'Cy']]) s = step(s, c.join(s, { author: id, name }, ctx));
  s = step(s, c.startBreakout(s, { author: 'p1', id: 'r1', name: 'Side', members: ['p1', 'p2'] }, ctx));
  s = step(s, c.say(s, { author: 'p3', id: 'm0', text: 'hello' }, ctx));
  s = step(s, c.say(s, { author: 'p1', id: 'm1', text: 'in room' }, ctx));
  s = step(s, c.addTopic(s, { author: 'p1', id: 't1', title: 'Plans' }, ctx));
  s = step(s, c.say(s, { author: 'p3', id: 'pl', text: '/poll Q? | a | b' }, ctx));
  return s;
};

test('a command returns an event that apply accepts', () => {
  const s = world();
  const event = ok(c.say(s, { author: 'p3', text: 'again' }, ctx));
  assert.deepEqual([event.v, event.chat, event.at, event.kind, event.author], [1, 'c', 5, 'message.sent', 'p3']);
  assert.equal(isRejected(apply(s, event), event.id), false);
});

test('a command that would be rejected returns the reason, and no event', () => {
  const r = c.join(world(), { author: 'p9', name: 'Ada' }, ctx);
  assert.equal(r.event, undefined);
  assert.match(r.error, /./);
  const dry = apply(world(), { v: 1, id: 'x', chat: 'c', room: null, author: 'p9', at: 5, kind: 'participant.joined', data: { id: 'p9', name: 'Ada' } });
  assert.equal(r.error, dry.log.rejected.at(-1).reason);
});

test('say parses the text, fills room from roomFor, and carries delivery in meta', () => {
  const s = world();
  const e = ok(c.say(s, { author: 'p1', text: 'hi', effect: 'shout', volume: 0.9, meta: { x: 1 } }, ctx));
  assert.equal(e.room, 'r1');
  assert.deepEqual(e.data.body, { kind: 'text', text: 'hi', link: null, poll: null });
  assert.deepEqual(e.data.meta, { x: 1, delivery: { effect: 'shout', volume: 0.9, look: null } });
  assert.equal(ok(c.say(s, { author: 'p3', text: 'hi' }, ctx)).room, null);
  assert.equal(ok(c.say(s, { author: 'p3', text: 'hi' }, ctx)).data.meta, null);
  assert.equal(ok(c.say(s, { author: 'p3', text: 'hi', id: 'mine' }, ctx)).data.id, 'mine');
  assert.match(c.say(s, { author: 'p3', text: '' }, ctx).error, /empty/);
});

test("say infers the effect when given 'auto'", () => {
  assert.equal(ok(c.say(world(), { author: 'p3', text: 'STOP THAT!!', effect: 'auto' }, ctx)).data.meta.delivery.effect, 'slam');
});

test('effects only work on text', () => {
  const r = c.say(world(), { author: 'p3', text: '/poll Q? | a | b', effect: 'shout' }, ctx);
  assert.match(r.error, /works on text messages/);
});

test("fonts and colours don't apply to polls or emoji-only messages", () => {
  const look = { font: 'serif', color: 'gold', bold: false, italic: false, strike: false };
  for (const text of ['/poll Q? | a | b', '🎉']) assert.match(c.say(world(), { author: 'p3', text, look }, ctx).error, /apply to written messages/);
  assert.ok(ok(c.say(world(), { author: 'p3', text: 'words', look }, ctx)));
});

test('room lifecycle, participant, topic and setting events use room null', () => {
  const s = world();
  const cases = [
    c.join(s, { author: 'p4', name: 'Di' }, ctx),
    c.changeMembers(s, { author: 'p1', room: 'r1', members: ['p1'] }, ctx),
    c.updateRoom(s, { author: 'p1', room: 'r1', name: 'New' }, ctx),
    c.maximise(s, { author: 'p1', room: 'r1' }, ctx),
    c.endRoom(s, { author: 'p1', room: 'r1' }, ctx),
    c.addTopic(s, { author: 'p1', title: 'More' }, ctx),
    c.setTopic(s, { author: 'p1', topic: 't1' }, ctx),
    c.setSetting(s, { author: 'p1', key: 'messages.duration', scope: { room: null }, value: 2 }, ctx),
    c.setMetadata(s, { author: 'p1', target: 'chat', key: 'k', value: 1 }, ctx),
  ];
  for (const r of cases) assert.equal(ok(r).room, null, r.event?.kind);
  const base = world();
  assert.equal(ok(c.startBreakout(initialWith(base), { author: 'p3', name: 'Other', members: ['p3'] }, ctx)).room, null);
});

test("events about a message use that message's room", () => {
  const s = world();
  const cases = [
    c.vote(s, { author: 'p1', message: 'pl', option: 0 }, ctx),
    c.react(s, { author: 'p2', message: 'm1', emoji: '👍' }, ctx),
    c.rate(s, { author: 'p2', message: 'm1', dir: 1 }, ctx),
    c.pin(s, { author: 'p2', message: 'm1' }, ctx),
    c.closePoll(s, { author: 'p3', message: 'pl' }, ctx),
    c.addOutcome(s, { author: 'p1', topic: 't1', message: 'm1' }, ctx),
    c.setMetadata(s, { author: 'p1', target: 'message:m1', key: 'k', value: 1 }, ctx),
  ];
  const expected = ['pl', 'm1', 'm1', 'm1', 'pl', 'm1', 'm1'].map((id) => messages.get(s, id).room);
  assert.deepEqual(cases.map((r) => ok(r).room), expected);
  assert.deepEqual(expected, [null, 'r1', 'r1', 'r1', null, 'r1', 'r1']);
  const s2 = step(s, c.pin(s, { author: 'p2', message: 'm1' }, ctx));
  assert.equal(ok(c.unpin(s2, { author: 'p2', message: 'm1' }, ctx)).room, 'r1');
});

test('a message that does not exist gives room null and the rejection supplies the error', () => {
  const r = c.react(world(), { author: 'p1', message: 'nope', emoji: '👍' }, ctx);
  assert.match(r.error, /nope/);
});
