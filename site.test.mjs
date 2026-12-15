// The Pages workflow copies a fixed list of files and folders: every file the deployed pages load must be in it.
// (store/ once wasn't, and the landing page's script failed to load on the live site.)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { dirname, join, normalize, relative } from 'node:path';

const root = import.meta.dirname;
const copied = readFileSync(join(root, '.github/workflows/pages.yml'), 'utf8').match(/cp -R (.+) _site\//)[1].split(/\s+/);
// Relative module imports and src= paths; vendor bundles are leaves (their own text isn't followed).
const refs = (file) => [...readFileSync(file, 'utf8').matchAll(/(?:from\s*['"]|import\(\s*['"]|src=")(\.{1,2}\/[^'"\s)]+)/g)]
  .map((m) => normalize(join(dirname(file), m[1])));

test('every file the deployed pages load is one the Pages workflow copies', () => {
  const seen = new Set(), todo = ['index.html', 'Main.dc.html', 'webgl/Main.dc.html', 'html/Main.dc.html'].map((f) => join(root, f));
  while (todo.length) {
    const f = todo.pop();
    if (seen.has(f)) continue;
    seen.add(f);
    const rel = relative(root, f), top = rel.split('/')[0];
    assert.ok(existsSync(f), `${rel} is loaded but doesn't exist`);
    assert.ok(copied.includes(top), `${rel} is loaded, but the Pages workflow doesn't copy ${top}`);
    if (/\.(mjs|js|html)$/.test(f) && top !== 'vendor') todo.push(...refs(f));
  }
  assert.ok([...seen].some((f) => relative(root, f) === 'store/saved.mjs'), 'the walk should reach store/saved.mjs');
});
