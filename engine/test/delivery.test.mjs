import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inferEffect, DeliverySchema, EFFECTS } from '../delivery.mjs';
import { parseBody } from '../body.mjs';
import { check } from '../schema.mjs';

const effect = (t) => inferEffect(parseBody(t));

test('inferEffect picks a style from what was typed', () => {
  assert.equal(effect('STOP RIGHT NOW'), 'shout');
  assert.equal(effect('STOP RIGHT NOW!!'), 'slam');
  assert.equal(effect('(psst)'), 'whisper');
  assert.equal(effect('boo 👻'), 'spooky');
  assert.equal(effect('~gone'), 'smoke');
  assert.equal(effect('hello'), 'plain');
  assert.equal(effect('🎉'), 'plain');
});

test('DeliverySchema accepts { effect, volume, look } and rejects an unknown effect', () => {
  const ok = { effect: 'shout', volume: 0.9, look: { font: 'script', color: 'sky', bold: false, italic: true, strike: false } };
  check(DeliverySchema, ok, 'delivery');
  check(DeliverySchema, { ...ok, look: null }, 'delivery');
  assert.throws(() => check(DeliverySchema, { ...ok, effect: 'sparkle' }, 'delivery'), /effect/);
  assert.throws(() => check(DeliverySchema, { ...ok, volume: 2 }, 'delivery'), /volume/);
  assert.deepEqual(EFFECTS, ['plain', 'whisper', 'shout', 'slam', 'smoke', 'spooky']);
});
