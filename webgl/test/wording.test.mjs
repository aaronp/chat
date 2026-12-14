import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('../Main.dc.html', import.meta.url), 'utf8');
// Comments are not people-facing: drop /* */ blocks and whole-line // comments (not URLs).
const text = src.replace(/^\s*\/\*[\s\S]*?\*\//gm, '').replace(/^\s*\/\/.*$/gm, '').replaceAll('webgl.minuted', '');

test('no people-facing "minuted" wording', () => {
  const hits = text.split('\n').map((l, i) => [i + 1, l]).filter(([, l]) => /\bminut(ed|ing|es)\b/i.test(l)).map(([n, l]) => n + ': ' + l.trim().slice(0, 100));
  assert.deepEqual(hits, []);
  assert.ok(text.includes('Disappearing messages'));
});
