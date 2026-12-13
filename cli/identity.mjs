// The device key and the typed name, in ~/.config/chat. Never the code.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { generatePrivateKey } from '../transport/room.mjs';

export const CONFIG_DIR = join(homedir(), '.config', 'chat');

const read = (file) => {
  try { return readFileSync(file, 'utf8').trim(); } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
};
// A new file made 600 and renamed over the old one, so the file is never readable with a wider mode.
const write = (dir, name, text) => {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = join(dir, `.${name}.${process.pid}.tmp`);
  writeFileSync(tmp, text + '\n', { mode: 0o600, flag: 'wx' });
  renameSync(tmp, join(dir, name));
};

// As on the page: a missing or unreadable key is replaced by a new one. A first key is created exclusively ('wx'), so two
// runs starting at once end up with the same key: the loser reads the winner's.
export function loadKey(dir = CONFIG_DIR) {
  const file = join(dir, 'key');
  const saved = read(file);
  if (saved !== null && /^0x[0-9a-f]{64}$/i.test(saved)) return saved;
  const key = generatePrivateKey();
  if (saved !== null) { write(dir, 'key', key); return key; }
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  try { writeFileSync(file, key + '\n', { mode: 0o600, flag: 'wx' }); } catch (e) { if (e.code === 'EEXIST') return loadKey(dir); throw e; }
  return key;
}

export const loadName = (dir = CONFIG_DIR) => read(join(dir, 'name')) || null;
export const saveName = (dir = CONFIG_DIR, name) => write(dir, 'name', name);
