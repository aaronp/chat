import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadKey, loadName, saveName } from '../identity.mjs';

const tmp = () => mkdtempSync(join(tmpdir(), 'chat-cli-'));

test('the key is created with mode 600 and reused', () => {
  const dir = join(tmp(), 'chat');
  const k = loadKey(dir);
  assert.match(k, /^0x[0-9a-f]{64}$/i);
  assert.equal(statSync(join(dir, 'key')).mode & 0o777, 0o600);
  assert.equal(loadKey(dir), k);
});

test('a saved name round-trips; none saved is null', () => {
  const dir = tmp();
  assert.equal(loadName(dir), null);
  saveName(dir, 'Tess');
  assert.equal(loadName(dir), 'Tess');
});


test('an invalid key is replaced by a 600 file, even over a wider one', async () => {
  const { writeFileSync, chmodSync, readdirSync } = await import('node:fs');
  const dir = tmp();
  writeFileSync(join(dir, 'key'), 'junk\n'); chmodSync(join(dir, 'key'), 0o644);
  const k = loadKey(dir);
  assert.match(k, /^0x[0-9a-f]{64}$/i);
  assert.equal(statSync(join(dir, 'key')).mode & 0o777, 0o600);
  assert.deepEqual(readdirSync(dir), ['key']); // no temporary file left
});
