import { test } from 'node:test';
import assert from 'node:assert/strict';
import { commands } from '../../engine/index.mjs';
import { createMemoryHub } from '../../transport/memory.mjs';
import { createSession } from '../session.mjs';
import { MAX_SEATS } from '../stage-model.mjs';
import { duration, entryScreen, entryText } from '../entry.mjs';
import '../chatgl.mjs';

const EPOCH = 1_750_000_000_000;
const counter = (p) => { let n = 0; return () => `${p}${++n}`; };
const open = (hub, p) => createSession({ seed: 7, epochMs: EPOCH, newId: counter(p), transport: hub.connect(), chatId: null });
const J = (s, name, id = `0x${name}`) => s.join(name, id);
const start = (s, title = 'Standup') => s.chat.send(commands.createdChat(s.chat.state(), { author: 'starter', title }, { ...s.chat.ctx, chat: 'room1' }).event);
const screen = (s, o = {}) => entryScreen(s.chat.state(), { ready: true, self: null, empty: false, fromLanding: false, savedName: null, maxSeats: MAX_SEATS, ...o });

test('loading until ready; waiting when ready with no chat.created; then prompt once it arrives', async () => {
  const hub = createMemoryHub({ held: true });
  const a = open(hub, 'a');
  assert.deepEqual(entryScreen(a.chat.state(), { ready: false, maxSeats: MAX_SEATS }), { screen: 'loading' });
  await a.ready;
  assert.deepEqual(screen(a), { screen: 'waiting' });
  start(a); hub.release();
  assert.deepEqual(screen(a), { screen: 'prompt', title: 'Standup' });
});

test('an empty room: starts by itself from the landing page (start screen with no name), unstarted for anyone else', async () => {
  const a = open(createMemoryHub(), 'a'); await a.ready;
  assert.deepEqual(screen(a, { empty: true, fromLanding: true }), { screen: 'start' });
  assert.deepEqual(screen(a, { empty: true, fromLanding: true, savedName: 'Ann' }), { screen: 'auto-start', name: 'Ann' });
  assert.deepEqual(screen(a, { empty: true, savedName: 'Ann' }), { screen: 'unstarted' });
  assert.deepEqual(screen(a, { empty: true }), { screen: 'unstarted' });
  assert.deepEqual(screen(a), { screen: 'waiting' });
});

test('a new person gets the prompt with the title', async () => {
  const hub = createMemoryHub(); start(open(hub, 'a'));
  assert.deepEqual(screen(open(hub, 'b')), { screen: 'prompt', title: 'Standup' });
});

test('a returning person with a saved ID is seated with no new event', async () => {
  const hub = createMemoryHub(); const a = open(hub, 'a'); start(a);
  const { id } = await J(a, 'Ada');
  const b = open(hub, 'b');
  assert.deepEqual(screen(b, { self: id }), { screen: 'seated', self: id });
  assert.equal(b.chat.events().length, 2); assert.equal(b.self(), null);
});

test("a saved ID that isn't in the chat gets the prompt", () => {
  const hub = createMemoryHub(); const a = open(hub, 'a'); start(a);
  assert.deepEqual(screen(a, { self: 'ghost' }), { screen: 'prompt', title: 'Standup' });
});

test('a full table at MAX_SEATS shows full', async () => {
  const hub = createMemoryHub(); const a = open(hub, 'a'); start(a);
  for (let i = 0; i < MAX_SEATS; i++) await J(open(hub, `p${i}`), `P${i}`);
  assert.deepEqual(screen(a), { screen: 'full', title: 'Standup' });
});

test('a saved name from Start a chat joins without a prompt, unless the table is full', async () => {
  const hub = createMemoryHub(); const a = open(hub, 'a'); start(a);
  assert.deepEqual(screen(a, { savedName: 'Ada' }), { screen: 'auto-join', name: 'Ada', title: 'Standup' });
  for (let i = 0; i < MAX_SEATS; i++) await J(open(hub, `p${i}`), `P${i}`);
  assert.equal(screen(a, { savedName: 'Ada' }).screen, 'full');
});

test('a taken name: join resolves { error: "there is already someone called Ada" }, self stays null', async () => {
  const hub = createMemoryHub(); const a = open(hub, 'a'); start(a);
  await J(a, 'Ada');
  const b = open(hub, 'b');
  assert.deepEqual(await J(b, 'Ada', '0xAda2'), { error: 'there is already someone called Ada' });
  assert.equal(b.self(), null);
});

test('a seated person sees seated even before chat.created', () => {
  const s = open(createMemoryHub(), 'a');
  s.chat.send(commands.join(s.chat.state(), { author: '0xada', name: 'Ada' }, { ...s.chat.ctx, chat: 'room1' }).event);
  assert.deepEqual(screen(s, { self: '0xada', empty: true }), { screen: 'seated', self: '0xada' });
});

test('duration: retention in the largest unit that divides it', () => {
  assert.deepEqual([86400, 172800, 3600, 5400, 60, 90, 1].map(duration), ['1 day', '2 days', '1 hour', '90 minutes', '1 minute', '90 seconds', '1 second']);
});

test('entryText: each screen in words, the same on both pages', () => {
  assert.equal(entryText('failed', { reason: 'Gone.' }), 'Gone.');
  assert.equal(entryText('none', {}), 'This page opens a chat from its link. Make one on the dashboard.');
  assert.equal(entryText('loading', {}), 'Opening…');
  assert.equal(entryText('code', {}), 'This room needs its code.');
  assert.equal(entryText('start', {}), 'Start this chat');
  assert.match(entryText('unstarted', {}), /^Nobody has started this chat yet\./);
  assert.equal(entryText('waiting', { ttl: '' }), 'Waiting for this chat to start.');
  assert.equal(entryText('waiting', { ttl: '1 hour' }), 'Waiting for this chat to start. Messages here last 1 hour, so its start may have expired.');
  assert.equal(entryText('full', { title: 'Tea' }), 'Tea is full');
  assert.equal(entryText('auto-join', { title: 'Tea' }), 'Joining Tea…');
  assert.equal(entryText('auto-start', {}), 'Starting…');
  assert.equal(entryText('prompt', { title: 'Tea' }), 'You’re joining Tea');
  assert.equal(entryText('seated', {}), '');
});
