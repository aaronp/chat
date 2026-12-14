// What the session adds on top of the behaviour both drivers pin: nothing half-applied, what goes over the transport, and that
// a second session given the same events gets the same stage model.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { apply, chatInfo, commands, initialState, messages, pins, polls, topics } from '../../engine/index.mjs';
import { createSession } from '../session.mjs';
import { createMemoryHub } from '../../transport/memory.mjs';
import { createStageModel, levelKey, levelPath, levelRoom, levelView, livesOf, scoreAt, seatLevel } from '../stage-model.mjs';
import { translate } from '../actions.mjs';
import '../chatgl.mjs';

const EPOCH = 1_750_000_000_000;
const counter = (prefix) => { let n = 0; return () => `${prefix}${++n}`; };
const world = (o = {}) => {
  const s = createSession({ seed: 7, epochMs: EPOCH, seats: ['Ada', 'Bo', 'Cam'], newId: counter('x'), ...o });
  const seat = (name) => s.model().seats.find((x) => x.name === name).id;
  const say = (who, text, o2 = {}) => ({ type: 'say', seat: seat(who), text, effect: 'auto', target: null, look: null, volume: 0.5, ...o2 });
  const msg = (text) => s.model().messages.find((m) => m.text === text);
  return { s, seat, say, msg };
};
const replica = (s) => {
  const copy = createSession({ seed: 7, epochMs: EPOCH, newId: counter('never') });
  for (const e of s.chat.events()) copy.chat.send(e);
  return copy;
};
const DESIGN = {
  name: 'Sunset', mood: 'colour', moodColor: '#2B3A55', table: 'felt', tableColor: '#2F6B4F', image: null,
  accents: ['#F07167', '#5BC0EB', '#F7D94C'],
  fx: { rain: { amount: 0.4, speed: 0.5 }, sky: { cover: 0.5, speed: 0.3 }, sunset: { glow: 0.6 }, balls: { count: 24, size: 0.5, bounce: 0.5, colors: 'accents' }, ocean: { waves: 0.5, speed: 0.5 }, smoke: { density: 0.5, speed: 0.4 } },
};

test('a refused action applies nothing and returns the reason', () => {
  const { s, seat, say } = world();
  const before = [s.model(), s.chat.state(), s.chat.events().length];
  assert.deepEqual(s.dispatch(say('Ada', '   '), 1), { error: 'message is empty' });
  assert.equal(s.model(), before[0]); assert.equal(s.chat.state(), before[1]); assert.equal(s.chat.events().length, before[2]);
  assert.match(s.dispatch({ type: 'pin', msg: seat('Ada') }, 2).error, /is no longer on stage$/);
  assert.equal(s.model(), before[0]);
});

test('a batch with a refused action applies none of it', () => {
  const { s, say } = world();
  const before = [s.model(), s.chat.state(), s.chat.events().length];
  assert.deepEqual(s.dispatch([say('Ada', 'fine'), say('Bo', 'also fine'), say('Cam', '/nope')], 1), { error: 'unknown command /nope — the only command is /poll' });
  assert.equal(s.model(), before[0]); assert.equal(s.chat.state(), before[1]); assert.equal(s.chat.events().length, before[2]);
});

test('later actions in a batch see the earlier ones, and events are sent once, in order', () => {
  const { s, say } = world();
  const events = s.chat.events().length;
  let seen = 0; s.chat.subscribe(() => { seen++; });
  const r = s.dispatch([{ type: 'record', on: true }, say('Ada', 'filed'), { type: 'addSeat', name: 'Dee' }, { type: 'addSeat', name: 'dee' }], 1);
  assert.deepEqual(r, { error: 'there is already someone called dee' });
  assert.equal(seen, 0);
  assert.deepEqual(s.dispatch([{ type: 'record', on: true }, say('Ada', 'filed'), { type: 'addSeat', name: 'Dee' }], 1), {});
  assert.deepEqual(s.chat.events().slice(events).map((e) => e.kind), ['setting.set', 'message.sent', 'participant.joined']);
  assert.equal(seen, 3);
  assert.deepEqual(s.model().history.map((h) => h.text), ['filed']);
});

test('a rejection by the engine counts as a refusal, with its reason, even in a batch', () => {
  const ids = ['same-id', 'e1', 'same-id', 'e2', 'e3'];
  const s = createSession({ seed: 7, epochMs: EPOCH, newId: () => ids.shift() });
  const add = (name) => ({ type: 'addSeat', name });
  assert.deepEqual(s.dispatch([add('Ada'), add('Bo')], 1), { error: 'same-id has already joined' }); // only the batch's copy of the state knows
  assert.equal(s.model().seats.length, 0); assert.equal(s.chat.events().length, 0);
});

test('a reply reaches a bubble in a closed nested room from the table it shows at', () => {
  const { s, seat, say, msg } = world({ seats: ['Ada', 'Bo', 'Cam', 'Dee'] });
  const ok = (a, at) => assert.deepEqual(s.dispatch(a, at), {});
  ok({ type: 'breakout', level: null, members: ['Ada', 'Bo', 'Cam'].map(seat), room: { name: 'Outer', private: false } }, 1);
  const outer = s.model().rooms[0].id;
  ok({ type: 'maximise', room: outer }, 2);
  ok({ type: 'breakout', level: outer, members: ['Ada', 'Bo'].map(seat), room: { name: 'Inner', private: false } }, 3);
  ok(say('Ada', 'deep'), 4); ok({ type: 'leave', room: outer }, 5);
  ok(say('Dee', 'answer', { target: { kind: 'msg', id: msg('deep').id } }), 6);
});

test('an instant seat move sends no event; the final one sends one', () => {
  const { s, seat } = world();
  const ada = seat('Ada'), events = s.chat.events().length;
  const state = s.chat.state();
  assert.deepEqual(s.dispatch({ type: 'moveSeat', seat: ada, to: { x: 0.1, y: 0 }, instant: true }, 1), {});
  assert.deepEqual(s.dispatch({ type: 'moveSeat', seat: ada, to: { x: 0.2, y: 0 }, instant: true }, 1.1), {});
  assert.equal(s.chat.events().length, events); assert.equal(s.chat.state(), state);
  assert.deepEqual({ ...s.model().levels.main.seatMoves[ada].to }, { x: 0.2, y: 0 });
  assert.deepEqual(s.dispatch({ type: 'moveSeat', seat: ada, to: { x: 0.3, y: 0 }, instant: false }, 1.2), {});
  assert.equal(s.chat.events().length, events + 1);
  const mv = s.model().levels.main.seatMoves[ada];
  assert.deepEqual({ ...mv.from }, { x: 0.2, y: 0 }); assert.deepEqual({ ...mv.to }, { x: 0.3, y: 0 }); assert.equal(mv.instant, false);
  assert.deepEqual(replica(s).model(), s.model()); // the drag was local, and the final move carries where it glides from
});

test('a second session given the same events gets the same stage model', () => {
  const { s, seat, say, msg } = world();
  const ok = (a, at) => assert.equal(s.dispatch(a, at).error, undefined);
  const launch = (who, kind, target) => ({ type: 'launch', seat: seat(who), kind, target, from: { x: 0, y: 1.3 }, to: { x: 0, y: 0 }, flight: 0.5 });
  ok({ type: 'addSeat', name: 'Dee' }, 0.5);
  ok({ type: 'addTopic', title: 'Lunch' }, 1); ok({ type: 'setTopic', topic: topics.list(s.chat.state())[0].id }, 1);
  ok({ type: 'addTheme', theme: DESIGN }, 1); ok({ type: 'setTheme', theme: s.model().themes[0].id }, 1.1);
  ok({ type: 'updateTheme', theme: s.model().themes[0].id, design: { ...DESIGN, name: 'Dusk' } }, 1.2);
  ok({ type: 'record', on: true }, 1.3); ok({ type: 'settings', settings: { ttlScale: 2, stacking: 'orbit' } }, 1.4);
  ok(say('Ada', 'hello'), 2); ok(say('Bo', '/poll Q | A | B'), 2.1); ok(say('Cam', 'reply', { target: { kind: 'msg', id: msg('hello').id } }), 2.2);
  const poll = s.model().messages[1].id;
  ok({ type: 'vote', seat: seat('Cam'), msg: poll, option: 1 }, 3); ok({ type: 'addOutcome', topic: topics.list(s.chat.state())[0].id, msg: poll }, 3.1); ok({ type: 'closePoll', msg: poll }, 3.2);
  ok({ type: 'react', seat: seat('Bo'), msg: msg('hello').id, emoji: '🔥' }, 3.3); ok({ type: 'rate', seat: seat('Bo'), msg: msg('hello').id, dir: 1 }, 3.4);
  ok({ type: 'pin', msg: msg('hello').id }, 3.5); ok({ type: 'hold', msg: msg('hello').id, on: true }, 3.6); ok({ type: 'hold', msg: msg('hello').id, on: false }, 3.7);
  ok({ type: 'breakout', level: null, members: [seat('Ada'), seat('Bo')], room: { name: 'Side', private: true } }, 4);
  ok(say('Ada', 'hush'), 4.1); ok({ type: 'maximise', room: s.model().rooms[0].id }, 4.2);
  ok({ type: 'moveSeat', seat: seat('Ada'), to: { x: 0.1, y: 0.2 }, instant: false }, 4.3);
  ok({ type: 'roomSettings', room: s.model().rooms[0].id, name: 'Open', private: false }, 4.4); ok({ type: 'recordMsg', msg: msg('hush').id }, 4.5);
  ok({ type: 'leave', room: s.model().rooms[0].id }, 4.6); ok({ type: 'breakout', level: null, members: null, room: null }, 4.7);
  ok({ type: 'anon', seat: null, on: true }, 5); ok({ type: 'anon', seat: seat('Cam'), on: true }, 5); ok(say('Cam', 'masked'), 5.1);
  ok(launch('Ada', 'upvote', { kind: 'msg', id: msg('reply').id }), 5.2); ok(launch('Bo', 'fire', { kind: 'msg', id: msg('reply').id }), 5.3); ok(launch('Ada', 'bomb', { kind: 'seat', id: seat('Bo') }), 5.4); ok(launch('Ada', 'snowball', null), 5.5);
  ok({ type: 'emote', seat: seat('Dee'), kind: 'blush' }, 5.6); ok({ type: 'caption', text: 'demo' }, 5.7); ok({ type: 'clear' }, 5.8);
  ok(say('Dee', 'much later'), 100);
  const copy = replica(s);
  assert.deepEqual(copy.model(), s.model());
  assert.deepEqual(copy.chat.state(), s.chat.state());
  assert.deepEqual(JSON.parse(JSON.stringify(copy.chat.events())), s.chat.events()); // every event survives JSON
});

test('ratings landing in the future don\'t move lastAt backwards on later events', () => {
  const { s, seat, say, msg } = world();
  assert.equal(s.dispatch(say('Ada', 'target'), 0).error, undefined);
  const id = msg('target').id;
  assert.deepEqual(s.dispatch({ type: 'launch', seat: seat('Bo'), kind: 'upvote', target: { kind: 'msg', id }, from: { x: 0, y: 1 }, to: { x: 0, y: 0 }, flight: 0.5 }, 1), {});
  assert.equal(s.model().lastAt, 1.5);
  assert.equal(s.model().ratings[id][0].at, 1.5);
  assert.deepEqual(s.dispatch(say('Bo', 'while it flies'), 1.2), {}); // the shot's landing must not refuse this as "earlier"
  assert.equal(s.model().lastAt, 1.5);
  assert.equal(msg('while it flies').at, 1.2);
  assert.match(s.dispatch(say('Bo', 'really earlier'), 1.1).error, /^action at 1\.100 s is earlier than the previous one \(1\.200 s\); stage time must not go backwards$/);
});

test('consecutive anonymous messages get consecutive sendIndex values, whatever their IDs look like', () => {
  const { s, say } = world({ newId: () => crypto.randomUUID() });
  assert.deepEqual(s.dispatch({ type: 'anon', seat: null, on: true }, 0), {});
  for (const [i, t] of ['a', 'b', 'c'].entries()) assert.deepEqual(s.dispatch(say('Ada', t), i), {});
  assert.deepEqual(s.model().messages.map((m) => m.sendIndex), [1, 2, 3]);
  assert.ok(s.model().messages.every((m) => m.anon && !/^m\d+$/.test(m.id)));
});

test('stage times survive the conversion to event time and back', () => {
  const { s, say, msg } = world();
  for (const t of [0.1 + 0.2, 1.4, 5.49, 9.6, 1234.567]) {
    assert.deepEqual(s.dispatch(say('Ada', 't' + t), t), {});
    assert.equal(msg('t' + t).at, Math.round(t * 1000) / 1000);
  }
  const e = s.chat.events().at(-1);
  assert.ok(Number.isInteger(e.at)); assert.equal(e.at, EPOCH + 1234567);
});

test('seats given at start-up are already seated: the ring does not slide in', () => {
  const { s } = world();
  assert.deepEqual({ ...s.model().seatsChange }, { at: 0, prevCount: 3 });
  assert.deepEqual(s.model().seats.map((x) => [x.index, x.name]), [[0, 'Ada'], [1, 'Bo'], [2, 'Cam']]);
  assert.deepEqual(s.participantIds(), s.model().seats.map((x) => x.id));
});

test('settings are read through the engine, snapshotted on each message, and the same keys any view would read', () => {
  const { s, say, msg } = world();
  s.dispatch({ type: 'settings', settings: { ttlScale: 2, expiry: 'next-speaker', stacking: 'orbit', replyKeepsAlive: false } }, 0);
  s.dispatch(say('Ada', 'x'), 1);
  assert.deepEqual({ ...msg('x').settings }, { stacking: 'orbit', expiry: 'next-speaker', ttlScale: 2, replyKeepsAlive: false });
  assert.deepEqual(s.chat.events().filter((e) => e.kind === 'setting.set').map((e) => e.data.key).sort(), ['messages.duration', 'messages.expiry', 'messages.replyKeepsAlive', 'messages.stacking']);
});

test('settings refuses expiry both', () => {
  const { s } = world();
  assert.match(s.dispatch({ type: 'settings', settings: { expiry: 'both' } }, 0).error, /expiry/);
});

test('translate refuses what today\'s reducer refuses, including limits the engine does not have', () => {
  const { s, say } = world();
  assert.match(s.dispatch({ type: 'addTopic', title: 'x'.repeat(81) }, 1).error, /^invalid action\(addTopic\)\.title: must be at most 80 characters/);
  assert.match(s.dispatch(say('Ada', 'x'.repeat(281)), 1).error, /^invalid action\(say\)\.text: must be at most 280 characters/);
  const twelve = Array.from({ length: 12 }, (_, i) => String(i).padEnd(40, 'x')).join(' | ');
  assert.equal(s.dispatch(say('Ada', '/poll ' + 'q'.repeat(120) + ' | ' + twelve), 1).error, undefined); // the longest the poll dialogs can send
  assert.match(s.dispatch(say('Bo', '/nope ' + 'x'.repeat(280)), 1.5).error, /^invalid action\(say\)\.text: must be at most 280 characters/);
  assert.match(s.dispatch({ type: 'nope' }, 1).error, /^invalid action: unknown type "nope"/);
  assert.match(s.dispatch({ type: 'clear' }, -1).error, /^invalid action\(clear\)\.at: must be ≥ 0/);
  assert.equal(s.dispatch(say('Ada', 'x', { seat: 'nobody' }), 1).error, `no seat "nobody" (this room has ${s.participantIds().join(', ')})`);
  assert.equal(s.dispatch({ type: 'maximise', room: 'nope' }, 1).error, 'no room "nope"');
  assert.equal(s.dispatch({ type: 'addSeat', name: '   ' }, 1).error, 'a participant needs a name');
  const r = translate({ type: 'clear', at: 1 }, { state: initialState(), stage: createStageModel({ seed: 1, epochMs: 0 }), ctx: { chat: 'c', newId: counter('e') }, clock: 2 });
  assert.equal(r.error, 'action at 1.000 s is earlier than the previous one (2.000 s); stage time must not go backwards');
});

test('the stage ignores rejected events, duplicates and display data it cannot read', () => {
  const { s, seat, say, msg } = world();
  s.dispatch(say('Ada', 'hello'), 1);
  const copy = replica(s);
  const base = s.model();
  const ctx = { chat: 'c', newId: counter('peer'), now: () => EPOCH + 2000 };
  const meta = (target, key, value) => ({ v: 1, id: ctx.newId(), chat: 'c', room: null, author: seat('Ada'), at: EPOCH + 2000, kind: 'metadata.set', data: { target, key, value } });
  const msgTarget = `message:${msg('hello').id}`, seatTarget = `participant:${seat('Ada')}`;
  const garbage = [
    meta(msgTarget, 'webgl.hold', 'yes'), meta('message:gone', 'webgl.hold', { on: true }),
    meta(seatTarget, 'webgl.shot', { kind: 'laser' }), meta('participant:nobody', 'webgl.emote', { kind: 'blush' }),
    meta(seatTarget, 'webgl.seatMove', { to: 3 }), meta('chat', 'webgl.theme:th', { name: 'not a theme' }),
    meta('chat', 'webgl.caption', 7), meta('message:gone', 'webgl.minuted', true),
    { v: 1, id: 'bad-vote', chat: 'c', room: null, author: seat('Ada'), at: EPOCH + 2000, kind: 'poll.voted', data: { message: 'gone', option: 0 } },
    { v: 1, id: 'future', chat: 'c', room: null, author: seat('Ada'), at: EPOCH + 2000, kind: 'kind.from.the.future', data: {} },
  ];
  for (const e of garbage) copy.chat.send(e);
  const { lastAt, ...rest } = copy.model(), { lastAt: _, ...want } = base;
  assert.deepEqual(rest, want);
  const dup = s.chat.events().at(-1), at = copy.model();
  copy.chat.send(dup);
  assert.equal(copy.model(), at);
});

test('a peer can still act on a message that has left this stage without breaking it', () => {
  const { s, seat, say, msg } = world();
  s.dispatch(say('Ada', 'old'), 0); const id = msg('old').id;
  s.dispatch(say('Bo', 'later'), 100);
  const ctx = { chat: s.chat.ctx.chat, newId: counter('peer'), now: () => EPOCH + 101000 };
  const voteless = commands.rate(s.chat.state(), { author: seat('Bo'), message: id, dir: 1 }, ctx);
  s.chat.send(voteless.event);
  assert.equal(s.model().ratings[id], undefined);
  const pin = commands.pin(s.chat.state(), { author: seat('Bo'), message: id }, ctx);
  s.chat.send(pin.event);
  assert.equal(messages.get(s.chat.state(), pins.list(s.chat.state())[0]).body.text, 'old');
  assert.ok(livesOf(s.model()).get(msg('later').id));
});

test('ids that look like Object properties are just ids', () => {
  const { s, seat, say, msg } = world();
  const ctx = { chat: s.chat.ctx.chat, newId: counter('peer'), now: () => EPOCH + 1000 };
  const r = commands.say(s.chat.state(), { author: seat('Ada'), id: 'constructor', text: '/poll Q | A | B', effect: 'auto', volume: 0.5, look: null }, ctx);
  s.chat.send(r.event);
  assert.equal(msg('').id, 'constructor');
  const q = { seat: seat('Bo'), msg: 'constructor' };
  assert.deepEqual(s.dispatch({ type: 'vote', ...q, option: 0 }, 2), {});
  assert.deepEqual(s.dispatch({ type: 'react', ...q, emoji: '🔥' }, 2), {});
  assert.deepEqual(s.dispatch({ type: 'rate', ...q, dir: 1 }, 2), {});
  const m = s.model();
  assert.equal(m.pollCounts.constructor.total, 1); assert.equal(m.reactions.constructor.length, 1); assert.equal(scoreAt(m, 'constructor', 3), 1);
  assert.equal(scoreAt(m, 'toString', 3), 0);
  assert.deepEqual(s.dispatch(say('Ada', 'still fine'), 3), {});
  assert.equal(apply(s.chat.state(), s.chat.events().at(-1)), s.chat.state()); // and redelivery changes nothing
});

const peerEvent = (s, kind, data, author, at = 5000) => ({ v: 1, id: `peer-${s.chat.events().length}-${kind}`, chat: s.chat.ctx.chat, room: null, author, at: EPOCH + at, kind, data });

for (const id of ['main', 'main#']) {
  test(`a room a peer calls "${id}" is an ordinary room, apart from the main table`, () => {
    const { s, seat, say, msg } = world({ seats: ['Ada', 'Bo', 'Cam'] });
    const [ada, bo, cam] = ['Ada', 'Bo', 'Cam'].map(seat);
    s.dispatch({ type: 'moveSeat', seat: ada, to: { x: 0.1, y: 0 }, instant: false }, 1);
    s.chat.send(peerEvent(s, 'room.started', { id, parent: null, name: 'Peer', private: false, members: [ada, bo] }, ada));
    s.chat.send(peerEvent(s, 'room.maximised', { room: id }, ada));
    assert.deepEqual(s.dispatch(say('Ada', 'in the room'), 6), {});
    assert.deepEqual(s.dispatch(say('Cam', 'at the table'), 6), {});
    assert.deepEqual(s.dispatch({ type: 'moveSeat', seat: ada, to: { x: 0.2, y: 0 }, instant: false }, 6), {});
    assert.deepEqual(s.dispatch({ type: 'launch', seat: bo, kind: 'snowball', target: null, from: { x: 0, y: 1 }, to: { x: 0, y: 0 }, flight: 0.5 }, 6), {});
    const m = s.model();
    assert.equal(seatLevel(m, ada), id); assert.equal(seatLevel(m, cam), null);
    assert.deepEqual(levelPath(m, id), [id]); assert.deepEqual(levelPath(m, null), []);
    const room = levelView(m, id), main = levelView(m, null);
    assert.deepEqual(room.seats.map((x) => x.id), [ada, bo]); assert.deepEqual(main.seats.map((x) => x.id), [cam]);
    assert.deepEqual(room.messages.map((x) => x.text), ['in the room']); assert.deepEqual(main.messages.map((x) => x.text), ['at the table']);
    assert.equal(room.shots.length, 1); assert.equal(main.shots.length, 0);
    assert.equal(main.level, 'main'); assert.equal(levelRoom(room.level), id); assert.notEqual(msg('in the room').level, msg('at the table').level);
    assert.equal(room.seatMoves[ada].to.x, 0.2); assert.equal(main.seatMoves[ada].to.x, 0.1); // each table keeps its own
    assert.equal(main.breakout.members, null); // maximised away
    assert.deepEqual(s.dispatch({ type: 'breakout', level: id, members: [ada], room: { name: 'Inner', private: false } }, 7), {});
    assert.deepEqual([...levelView(s.model(), id).breakout.members], [ada]);
    assert.deepEqual(s.dispatch({ type: 'leave', room: id }, 8), {});
    assert.deepEqual(s.dispatch({ type: 'breakout', level: null, members: null, room: null }, 9), {});
    assert.deepEqual(replica(s).model(), s.model());
  });
}

test('level keys: the main table alone is "main", and no two rooms share a key', () => {
  assert.equal(levelKey(null), 'main');
  for (const id of ['r1', 'main', 'main#', 'main##', 'mainly', '#main', 'constructor']) {
    assert.notEqual(levelKey(id), 'main'); assert.equal(levelRoom(levelKey(id)), id);
  }
  assert.equal(levelKey('r1'), 'r1'); assert.equal(levelRoom('main'), null);
  assert.equal(new Set(['main', 'main#', 'main##'].map(levelKey)).size, 3);
});

for (const id of ['constructor', '__proto__']) {
  test(`an author called ${id} who never joined is rejected, and the stage is untouched`, () => {
    const { s } = world();
    const before = s.model();
    const event = peerEvent(s, 'message.sent', { id: 'sneak', body: { kind: 'text', text: 'hi', link: null, poll: null }, target: null, meta: null }, id);
    s.chat.send(event);
    assert.equal(s.chat.state().log.rejected.at(-1).reason, `${id} is not in the chat`);
    assert.equal(s.model(), before);
  });

  test(`a participant whose ID really is ${id} can join, speak and appear on stage`, () => {
    const ids = [id, 'e1', 'e2', 'e3', 'e4'];
    const s = createSession({ seed: 7, epochMs: EPOCH, newId: () => ids.shift() ?? `n${s.chat.events().length}` });
    assert.deepEqual(s.dispatch({ type: 'addSeat', name: 'Ada' }, 1), {});
    assert.deepEqual(s.participantIds(), [id]);
    assert.equal(s.model().seats[0].id, id);
    assert.deepEqual(s.dispatch({ type: 'say', seat: id, text: 'hello', effect: 'auto', target: null, look: null, volume: 0.5 }, 2), {});
    assert.equal(s.model().messages[0].seat, id);
    assert.deepEqual(s.dispatch({ type: 'rate', seat: id, msg: s.model().messages[0].id, dir: 1 }, 2), {});
    assert.deepEqual(s.dispatch({ type: 'moveSeat', seat: id, to: { x: 0.1, y: 0 }, instant: false }, 3), {});
    assert.equal(levelView(s.model(), null).seats[0].id, id);
    assert.deepEqual(replica(s).model(), s.model());
  });
}

test('a fractional epoch is rounded, so stage times stay lossless', () => {
  const { s, say, msg } = world({ epochMs: 1000.5 });
  assert.deepEqual(s.dispatch(say('Ada', 'x'), 1.4), {});
  assert.equal(msg('x').at, 1.4);
  assert.ok(Number.isInteger(s.chat.events().at(-1).at));
});

test('releasing a seat drag sends the move, and the seat stays put on every stage', () => {
  const { s, seat } = world();
  const ada = seat('Ada');
  const pos = (session, t) => {
    const p = globalThis.ChatGL.seatGeometry(levelView(session.model(), null), t, { w: 800, h: 600 }).seatPos.get(ada);
    return [p.x, p.y];
  };
  s.dispatch({ type: 'moveSeat', seat: ada, to: { x: 0.1, y: 0.1 }, instant: true }, 1);
  s.dispatch({ type: 'moveSeat', seat: ada, to: { x: 0.5, y: -0.25 }, instant: true }, 1.5);
  assert.equal(levelView(replica(s).model(), null).seatMoves[ada], undefined, 'a drag in progress is local');
  const held = pos(s, 1.5);

  assert.deepEqual(s.dispatch({ type: 'moveSeat', seat: ada, to: { x: 0.5, y: -0.25 }, instant: false }, 2), {});
  for (const t of [1.99, 2, 2.1, 2.2, 2.39, 2.4, 3]) assert.deepEqual(pos(s, t), held, `no twitch at ${t}`);
  const peer = replica(s);
  for (const t of [2, 2.2, 3]) assert.deepEqual(pos(peer, t), held, `the same on another stage at ${t}`);
});

test('a table turned to face a seat puts that seat at the bottom, and toRoom undoes the turn', () => {
  const { s, seat } = world();
  const G = globalThis.ChatGL, view = { w: 800, h: 600 }, near = (a, b) => Math.abs(a - b) < 1e-9;
  const g = G.seatGeometry(levelView(s.model(), null), 5, view, seat('Bo'));
  const bo = g.seatPos.get(seat('Bo'));
  assert.ok(near(bo.x, g.cx) && near(bo.y, g.cy + g.R), 'Bo sits at the bottom');
  assert.ok(near(Math.hypot(g.seatPos.get(seat('Ada')).x - g.cx, g.seatPos.get(seat('Ada')).y - g.cy), g.R), 'the others stay on the ring');
  const plain = G.seatGeometry(levelView(s.model(), null), 5, view);
  assert.ok(near(plain.seatPos.get(seat('Ada')).y, plain.cy + plain.R), 'unturned, the first seat is at the bottom');
  // A dragged seat lands at the same spot on the table for every viewer, wherever each one's table is turned.
  s.dispatch({ type: 'moveSeat', seat: seat('Cam'), to: { x: 0.2, y: -0.3 }, instant: true }, 1);
  const turned = G.seatGeometry(levelView(s.model(), null), 5, view, seat('Bo')), cam = turned.seatPos.get(seat('Cam'));
  const room = G.toRoom({ center: { x: turned.cx, y: turned.cy }, R: turned.R, turn: turned.turn }, cam.x, cam.y);
  assert.ok(near(room.x, 0.2) && near(room.y, -0.3), `toRoom gives back the dragged spot, not ${JSON.stringify(room)}`);
});

test('the stage model has no outcomes, topics, votes or pinArchive', () => {
  const { s } = world();
  for (const key of ['outcomes', 'topics', 'topicLog', 'votes', 'pinArchive', 'pins', 'settings', 'anonSeats', 'anonAll']) assert.equal(key in s.model(), false, key);
});

test('a pinned message\'s text is still readable after it has left the stage', () => {
  const { s, say, msg } = world();
  s.dispatch(say('Ada', 'keep me'), 0); const id = msg('keep me').id;
  assert.deepEqual(s.dispatch({ type: 'pin', msg: id }, 1), {});
  s.dispatch(say('Bo', 'much later'), 100);
  assert.equal(msg('keep me'), undefined);
  assert.deepEqual(pins.list(s.chat.state()), [id]);
  assert.equal(messages.get(s.chat.state(), id).body.text, 'keep me');
});

test('the stage-only keys the renderer draws from follow the engine', () => {
  const { s, seat, say, msg } = world();
  const ok = (a, at) => assert.deepEqual(s.dispatch(a, at), {});
  ok(say('Ada', '/poll Q | A | B'), 0); const id = s.model().messages[0].id;
  ok({ type: 'vote', seat: seat('Bo'), msg: id, option: 1 }, 1); ok({ type: 'vote', seat: seat('Cam'), msg: id, option: 1 }, 1); ok({ type: 'vote', seat: seat('Bo'), msg: id, option: 0 }, 2);
  assert.deepEqual(s.model().pollCounts[id], polls.counts(s.chat.state(), id));
  ok({ type: 'pin', msg: id }, 3); assert.deepEqual(s.model().pinned, [id]);
  ok({ type: 'unpin', msg: id }, 4); assert.deepEqual(s.model().pinned, []);
  assert.equal(s.model().stacking, 'push');
  ok({ type: 'settings', settings: { stacking: 'orbit', ttlScale: 2 } }, 5); assert.equal(s.model().stacking, 'orbit');
  ok({ type: 'anon', seat: seat('Ada'), on: true }, 6); assert.deepEqual(s.model().hiddenSeats, [seat('Ada')]);
  ok({ type: 'anon', seat: null, on: true }, 7); ok({ type: 'addSeat', name: 'Dee' }, 7); // anyone joining an anonymous room is hidden too
  assert.deepEqual(s.model().hiddenSeats, ['Ada', 'Bo', 'Cam', 'Dee'].map(seat));
  ok({ type: 'launch', seat: seat('Bo'), kind: 'snowball', target: null, from: { x: 0, y: 1 }, to: { x: 0, y: 0 }, flight: 0.5 }, 8);
  assert.equal(s.model().shots.at(-1).anon, true);
  ok({ type: 'anon', seat: null, on: false }, 9); assert.deepEqual(s.model().hiddenSeats, [seat('Ada')]);
  assert.deepEqual(replica(s).model(), s.model());
});

test("a peer's poll without a poll, or link without a link, leaves the stage unchanged", () => {
  const { s, seat } = world();
  const before = s.model();
  for (const body of [{ kind: 'poll', text: '', link: null, poll: null }, { kind: 'link', text: '', link: null, poll: null }]) {
    s.chat.send(peerEvent(s, 'message.sent', { id: 'bad-' + body.kind, body, target: null, meta: null }, seat('Ada')));
  }
  assert.equal(s.chat.state().log.rejected.length, 2);
  assert.equal(s.model(), before);
});

const peer = (hub, p, o = {}) => createSession({ seed: 7, epochMs: EPOCH, newId: counter(p), transport: hub.connect(), ...o });

test("two sessions on one hub see each other's seats and messages", async () => {
  const hub = createMemoryHub();
  const a = peer(hub, 'a'); const b = peer(hub, 'b');
  const ida = (await a.join('Ada', '0xAda')).id; const idb = (await b.join('Bo', '0xBo')).id;
  assert.equal(a.self(), ida);
  assert.deepEqual(a.model().seats.map((x) => x.name), ['Ada', 'Bo']);
  assert.deepEqual(b.model().seats.map((x) => x.name), ['Ada', 'Bo']);
  const say = (seat, text) => ({ type: 'say', seat, text, effect: 'auto', target: null, look: null, volume: 0.5 });
  assert.deepEqual(a.dispatch(say(ida, 'hi'), 1), {});
  assert.deepEqual(b.dispatch(say(idb, 'hello'), 2), {});
  for (const s of [a, b]) assert.deepEqual(s.model().messages.map((m) => m.text), ['hi', 'hello']);
});

test('a late session replays to a deep-equal stage model when given the same epoch and seed', async () => {
  const hub = createMemoryHub();
  const a = peer(hub, 'a');
  const id = (await a.join('Ada', '0xAda')).id;
  await peer(hub, 'b').join('Bo', '0xBo');
  a.dispatch({ type: 'say', seat: id, text: 'hi', effect: 'auto', target: null, look: null, volume: 0.5 }, 1);
  assert.deepEqual(peer(hub, 'c').model(), a.model());
});

test('events far older than the epoch fold without error', async () => {
  const hub = createMemoryHub();
  const a = peer(hub, 'a');
  const errors = []; a.listen({ error: (m) => errors.push(m) });
  const id = (await a.join('Ada', '0xAda')).id;
  const r = commands.say(a.chat.state(), { author: id, text: 'long ago' }, { ...a.chat.ctx, now: () => EPOCH - 86_400_000 });
  assert.equal(r.error, undefined);
  await a.chat.send(r.event);
  assert.deepEqual(a.chat.state().log.rejected, []);
  assert.deepEqual(a.model().messages.map((m) => m.text), ['long ago']);
  assert.equal(a.dispatch({ type: 'say', seat: id, text: 'later', effect: 'auto', target: null, look: null, volume: 0.5 }, 1).error, undefined);
  assert.deepEqual(errors, []);
  assert.deepEqual(a.chat.state().log.rejected, []);
  assert.equal(a.model().messages.at(-1).text, 'later');
});

test("on a held hub, dispatch doesn't change the model until release, and listen.changed then fires", async () => {
  const hub = createMemoryHub({ held: true });
  const a = peer(hub, 'a'); let changed = 0; a.listen({ changed: () => { changed++; } });
  const joined = a.join('Ada', '0xAda'); hub.release(); const id = (await joined).id;
  const before = a.model(); changed = 0;
  a.dispatch({ type: 'say', seat: id, text: 'wait', effect: 'auto', target: null, look: null, volume: 0.5 }, 1);
  assert.equal(a.model(), before); assert.equal(changed, 0);
  hub.release();
  assert.notEqual(a.model(), before); assert.ok(changed > 0);
});

test('on a held hub, a topic added with its own id can be set in the same dispatch', async () => {
  const hub = createMemoryHub({ held: true });
  const a = peer(hub, 'a');
  const joined = a.join('Ada', '0xAda'); hub.release(); await joined;
  const r = a.dispatch([{ type: 'addTopic', title: 'Dinner plans', id: 'tp1' }, { type: 'setTopic', topic: 'tp1' }], 1);
  assert.deepEqual(r, {});
  hub.release();
  assert.equal(topics.current(a.chat.state())?.title, 'Dinner plans');
});

test('an action with a self is sent as self, not seat 0', async () => {
  const hub = createMemoryHub();
  const a = peer(hub, 'a'); const b = peer(hub, 'b');
  await a.join('Ada', '0xAda'); const idb = (await b.join('Bo', '0xBo')).id;
  assert.deepEqual(b.dispatch({ type: 'settings', settings: { stacking: 'orbit' } }, 1), {});
  assert.equal(b.chat.events().at(-1).author, idb);
});

test("a refused own event reaches listen.error; someone else's refused event doesn't", async () => {
  const hub = createMemoryHub();
  const a = peer(hub, 'a'); const b = peer(hub, 'b');
  const ea = []; const eb = [];
  a.listen({ error: (m) => ea.push(m) }); b.listen({ error: (m) => eb.push(m) });
  const ida = (await a.join('Ada', '0xAda')).id; await b.join('Bo', '0xBo');
  // a bad event from a, built without local validation
  const bad = { v: 1, id: 'bad1', chat: 'table', room: null, author: ida, at: EPOCH, kind: 'message.sent', data: {} };
  await a.chat.send(bad);
  assert.equal(ea.length, 1); assert.deepEqual(eb, []);
});

test('a failed send reaches listen.error', async () => {
  const t = { ...createMemoryHub().connect(), send: () => Promise.reject(new Error('socket closed')) };
  const a = peer(createMemoryHub(), 'a', { transport: t });
  const errors = []; a.listen({ error: (m) => errors.push(m) });
  a.setSelf('x');
  a.dispatch({ type: 'addSeat', name: 'Ada' }, 1);
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(errors, ['socket closed']);
  assert.deepEqual(await a.join('Bo', '0xBo'), { error: 'socket closed' });
});

test('a join rejected on arrival resolves to the error and seats only the first', async () => {
  const hub = createMemoryHub({ held: true });
  const a = peer(hub, 'a'); const b = peer(hub, 'b');
  const pa = a.join('Ada', '0xAda'); const pb = b.join('Ada', '0xAda2'); hub.release();
  assert.deepEqual(await pb, { error: 'there is already someone called Ada' });
  assert.ok((await pa).id);
  assert.equal(b.self(), null); assert.notEqual(a.self(), null);
  assert.deepEqual(a.chat.state(), b.chat.state());
});

test('a throwing listener does not stop delivery to the chat or to other listeners', async () => {
  const hub = createMemoryHub();
  const a = peer(hub, 'a'); const b = peer(hub, 'b');
  const errors = []; let seen = 0; const log = console.error; console.error = () => {};
  a.listen({ changed: () => { throw new Error('storage blocked'); } });
  a.listen({ changed: () => { seen++; }, error: (m) => errors.push(m) });
  try { await a.join('Ada', '0xAda'); await b.join('Bo', '0xBo'); } finally { console.error = log; }
  assert.ok(seen >= 2); assert.ok(errors.includes('storage blocked'));
  assert.equal(a.chat.state().log.rejected.length, 0);
  assert.deepEqual(a.model().seats.map((x) => x.name), ['Ada', 'Bo']);
});

test('join authors participant.joined as the given id; a taken name resolves with the engine reason', async () => {
  const hub = createMemoryHub();
  const open = (id) => createSession({ seed: 7, epochMs: EPOCH, transport: hub.connect({ sender: id }), chatId: 'room1' });
  const a = open('0xaaa'), b = open('0xbbb');
  await a.startChat('Lunch', '0xaaa', 'Ada');
  assert.deepEqual(await b.join('Iris', '0xbbb'), { id: '0xbbb' });
  const joined = b.chat.events().filter((e) => e.kind === 'participant.joined').at(-1);
  assert.equal(joined.author, '0xbbb'); assert.equal(joined.data.id, '0xbbb');
  assert.deepEqual(await open('0xccc').join('Iris', '0xccc'), { error: 'there is already someone called Iris' });
});

test('startChat sends chat.created then joins as the starter', async () => {
  const hub = createMemoryHub();
  const s = createSession({ seed: 7, epochMs: EPOCH, transport: hub.connect({ sender: '0xaaa' }), chatId: 'room1' });
  assert.deepEqual(await s.startChat('Lunch', '0xaaa', 'Ada'), { id: '0xaaa' });
  assert.deepEqual(s.chat.events().map((e) => e.kind), ['chat.created', 'participant.joined']);
  assert.equal(chatInfo.title(s.chat.state()), 'Lunch');
  assert.deepEqual(s.participantIds(), ['0xaaa']); assert.equal(s.self(), '0xaaa');
});

test('startChat in an already-started room resolves the engine reason and seats no one', async () => {
  const hub = createMemoryHub();
  const open = (id) => createSession({ seed: 7, epochMs: EPOCH, transport: hub.connect({ sender: id }), chatId: 'room1' });
  const a = open('0xaaa'), b = open('0xbbb');
  await a.startChat('Lunch', '0xaaa', 'Ada');
  const r = await b.startChat('Dinner', '0xbbb', 'Bo');
  assert.match(r.error, /already/);
  assert.equal(b.self(), null); assert.deepEqual(b.participantIds(), ['0xaaa']);
  assert.equal(chatInfo.title(b.chat.state()), 'Lunch');
});

test('join and startChat lowercase the id', async () => {
  const hub = createMemoryHub();
  const open = (id) => createSession({ seed: 7, epochMs: EPOCH, transport: hub.connect({ sender: id }), chatId: 'room1' });
  const a = open('0xabc'), b = open('0xdef');
  assert.deepEqual(await a.startChat('Lunch', '0xABC', 'Ada'), { id: '0xabc' });
  assert.deepEqual(await b.join('Bo', '0xDEF'), { id: '0xdef' });
  const j = b.chat.events().filter((e) => e.kind === 'participant.joined');
  assert.deepEqual(j.map((e) => [e.author, e.data.id]), [['0xabc', '0xabc'], ['0xdef', '0xdef']]);
});
