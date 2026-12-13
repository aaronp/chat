import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadChatKey, loadName, saveName, takeHandover } from '../identity.mjs';

const fake = (init = {}) => { const m = new Map(Object.entries(init)); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v), removeItem: (k) => m.delete(k) }; };
const keys = { generate: () => '0x' + 'a'.repeat(64), isValid: (k) => /^0x[0-9a-f]{64}$/.test(k) };

test('loadChatKey generates and saves once, and regenerates garbage', () => {
  const st = fake();
  assert.equal(loadChatKey(st, keys), '0x' + 'a'.repeat(64));
  assert.equal(st.getItem('chat.key'), '0x' + 'a'.repeat(64));
  const kept = '0x' + 'b'.repeat(64);
  assert.equal(loadChatKey(fake({ 'chat.key': kept }), keys), kept);
  const bad = fake({ 'chat.key': 'garbage' });
  assert.equal(loadChatKey(bad, keys), '0x' + 'a'.repeat(64));
  assert.equal(bad.getItem('chat.key'), '0x' + 'a'.repeat(64));
});

test('name round-trips', () => { const st = fake(); assert.equal(loadName(st), null); saveName(st, 'Ada'); assert.equal(loadName(st), 'Ada'); });

test('takeHandover returns and removes a matching handover, ignores another room', () => {
  const h = JSON.stringify({ room: 'frag', code: 'c1', fromLanding: true });
  const st = fake({ 'chat.handover': h });
  assert.deepEqual(takeHandover(st, 'frag'), { code: 'c1', fromLanding: true });
  assert.equal(st.getItem('chat.handover'), null);
  assert.equal(takeHandover(fake({ 'chat.handover': h }), 'other'), null);
  assert.equal(takeHandover(fake({ 'chat.handover': '{' }), 'frag'), null);
});
