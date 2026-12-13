// The device key and the typed name, in ~/.config/chat. Never the code.
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { generatePrivateKey } from '../transport/room.mjs';

export const CONFIG_DIR = join(homedir(), '.config', 'chat');

const read = (file) => {
  try { return readFileSync(file, 'utf8').trim(); } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
};
const write = (dir, name, text) => {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = join(dir, name);
  writeFileSync(file, text + '\n', { mode: 0o600 });
  chmodSync(file, 0o600); // an existing file keeps its old mode otherwise
};

// As on the page: a missing or unreadable key is replaced by a new one.
export function loadKey(dir = CONFIG_DIR) {
  const saved = read(join(dir, 'key'));
  if (saved !== null && /^0x[0-9a-f]{64}$/i.test(saved)) return saved;
  const key = generatePrivateKey();
  write(dir, 'key', key);
  return key;
}

export const loadName = (dir = CONFIG_DIR) => read(join(dir, 'name')) || null;
export const saveName = (dir = CONFIG_DIR, name) => write(dir, 'name', name);
