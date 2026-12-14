import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// Comments are not people-facing: drop /* */ blocks and whole-line // comments (not URLs).
const textOf = (page) => readFileSync(new URL(page, import.meta.url), 'utf8')
  .replace(/^\s*\/\*[\s\S]*?\*\//gm, '').replace(/^\s*\/\/.*$/gm, '').replaceAll('webgl.minuted', '');

for (const page of ['../Main.dc.html', '../../html/Main.dc.html']) test(`no people-facing "minuted" wording in ${page}`, () => {
  const text = textOf(page);
  const hits = text.split('\n').map((l, i) => [i + 1, l]).filter(([, l]) => /\bminut(ed|ing|es)\b/i.test(l)).map(([n, l]) => n + ': ' + l.trim().slice(0, 100));
  assert.deepEqual(hits, []);
  assert.ok(text.includes('Disappearing messages'));
});
