import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { commands, createChat, MAX_EVENT_BYTES } from '../index.mjs';
import { createMemoryHub } from '../../transport/memory.mjs';

const dir = new URL('..', import.meta.url);
const files = readdirSync(dir).filter((f) => f.endsWith('.mjs')).map((f) => [f, readFileSync(new URL(f, dir), 'utf8')]);
const stripComments = (src) => src.replace(/\/\*[\s\S]*?\*\/|(^|[^:'"`\\])\/\/.*$/gm, '$1');

test('engine files import only relative engine files', () => {
  assert.ok(files.length > 10);
  for (const [f, src] of files) {
    const specs = [...stripComments(src).matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*)['"]([^'"]+)['"]/g)].map((m) => m[1]);
    for (const spec of specs) assert.ok(spec.startsWith('./'), `${f} imports ${spec}`);
  }
});

test('engine files name no browser globals', () => {
  for (const [f, src] of files) {
    const code = stripComments(src);
    for (const name of ['window', 'document', 'navigator', 'requestAnimationFrame', 'localStorage']) {
      assert.doesNotMatch(code, new RegExp(`\\b${name}\\b`), `${f} names ${name}`);
    }
  }
});

test('engine files say nothing of minuting', () => {
  for (const [f, src] of files) assert.doesNotMatch(src, /minut/i, f);
});

test('the chat layers name no transport', () => {
  const webgl = new URL('../../webgl/', import.meta.url);
  const layerFiles = [...files, ...['session.mjs', 'actions.mjs', 'stage-model.mjs'].map((f) => ['webgl/' + f, readFileSync(new URL(f, webgl), 'utf8')])];
  for (const [f, src] of layerFiles) assert.doesNotMatch(stripComments(src), /relay|spacetime/i, f);
});

test('engine files name no room, phrase, relay or 0x', () => {
  for (const [f, src] of files) assert.doesNotMatch(stripComments(src), /phrase|relay|room\.mjs|0x/i, f);
});

test('typical events fit in 64 KiB', () => {
  const chat = createChat({ chat: 'c', transport: createMemoryHub().connect(), newId: () => 'id' + Math.random(), now: () => 1 });
  const go = (fn, input) => { const r = commands[fn](chat.state(), input, chat.ctx); assert.equal(r.error, undefined); chat.send(r.event); return r.event; };
  go('join', { author: 'p1', name: 'Ada' });
  const look = { font: 'calligraphy', color: 'violet', bold: true, italic: true, strike: true };
  const text = 'x'.repeat(8000);
  const options = ['a'.repeat(500), 'b'.repeat(500), 'c'.repeat(500), 'd'.repeat(500)];
  for (const input of [{ text }, { text: `/poll ${'q'.repeat(500)} | ${options.join(' | ')}` }]) {
    const event = go('say', { author: 'p1', ...input, effect: 'auto', volume: 1, look: input.text === text ? look : undefined });
    assert.ok(new TextEncoder().encode(JSON.stringify(event)).length < MAX_EVENT_BYTES);
  }
  assert.equal(chat.state().log.rejected.length, 0);
});
