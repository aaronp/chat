import { test } from 'node:test';
import assert from 'node:assert/strict';
import { replay } from '../chat.mjs';
import { createChat } from '../store.mjs';
import * as chatInfo from '../chatinfo.mjs';
import * as c from '../commands.mjs';
import { createMemoryHub } from '../../transport/memory.mjs';

let n = 0;
const ev = (kind, data, chat = 'c1') => ({ v: 1, id: 'e' + ++n, chat, room: null, author: 'p1', at: 0, kind, data });
const created = (title, chat) => ev('chat.created', { title }, chat);
const reason = (s) => s.log.rejected.at(-1)?.reason;

test('the first chat.created sets id and title', () => {
  const s = replay([created('  Planning  ', 'abc')]);
  assert.equal(chatInfo.id(s), 'abc');
  assert.equal(chatInfo.title(s), 'Planning');
  assert.equal(chatInfo.id(replay([])), null);
});

test('a second chat.created is rejected', () => {
  const s = replay([created('One'), created('Two')]);
  assert.equal(reason(s), 'this chat has already been created');
  assert.equal(chatInfo.title(s), 'One');
});

test('a blank or over-long title is rejected', () => {
  assert.equal(reason(replay([created('  ')])), 'a chat needs a title');
  assert.equal(reason(replay([created('x'.repeat(101))])), 'a chat title can be at most 100 characters');
  assert.equal(chatInfo.id(replay([created('x'.repeat(100))])), 'c1');
});

test('a joiner with no chat ID of its own uses the replayed one on its events', () => {
  const hub = createMemoryHub();
  const a = createChat({ chat: 'abc', transport: hub.connect(), newId: () => 'i' + ++n, now: () => 1 });
  const b = createChat({ transport: hub.connect(), newId: () => 'i' + ++n, now: () => 1 });
  const r = c.createdChat(a.state(), { author: 'p1', title: 'Hi' }, a.ctx);
  assert.equal(r.error, undefined);
  assert.equal(r.event.room, null);
  a.send(r.event);
  assert.equal(b.ctx.chat, 'abc');
  const j = c.join(b.state(), { author: 'p2', name: 'Bo' }, b.ctx);
  assert.equal(j.event.chat, 'abc');
});

test('events may precede chat.created and fold as usual', () => {
  const s = replay([ev('participant.joined', { id: 'p1', name: 'Ada' }), created('Late')]);
  assert.equal(s.log.rejected.length, 0);
  assert.equal(s.participants.byId.p1.name, 'Ada');
  assert.equal(chatInfo.title(s), 'Late');
});
