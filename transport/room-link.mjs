// Room links: webgl/Main.dc.html#room=<phrase>[&code=1][&server=<ws url>&db=<name>]
// The phrase lives only in the fragment (never sent to a server). The code is never in a link; code=1 only says one is needed.
export const DEFAULT_SERVER = 'wss://maincloud.spacetimedb.com';
export const DEFAULT_DB = 'aaronp-relay';

export function parseRoomLink(hash) {
  const p = new URLSearchParams(String(hash).replace(/^#/, ''));
  if (!p.has('room')) return { kind: 'none' };
  const phrase = p.get('room');
  if (!phrase.trim()) return { kind: 'invalid', reason: 'room phrase is empty' };
  const server = p.get('server') ?? DEFAULT_SERVER;
  if (!/^wss?:\/\/./.test(server)) return { kind: 'invalid', reason: 'server must be a ws:// or wss:// address' };
  const db = p.get('db') ?? DEFAULT_DB;
  if (!db) return { kind: 'invalid', reason: 'db is empty' };
  return { kind: 'room', link: { phrase, needsCode: p.get('code') === '1', server, db } };
}

export function buildRoomLink(pageUrl, { phrase, needsCode, server, db }) {
  const u = new URL(pageUrl);
  const p = new URLSearchParams({ room: phrase });
  if (needsCode) p.set('code', '1');
  if (server && server !== DEFAULT_SERVER) p.set('server', server);
  if (db && db !== DEFAULT_DB) p.set('db', db);
  u.hash = p.toString();
  return u.toString();
}

const ADJ = ['amber', 'brisk', 'calm', 'dusty', 'eager', 'fuzzy', 'gentle', 'hazy', 'jolly', 'keen', 'lucky', 'mellow', 'nimble', 'quiet', 'rusty', 'sunny'];
const ANIMAL = ['otter', 'badger', 'heron', 'lynx', 'marmot', 'newt', 'owl', 'panda', 'quail', 'raven', 'seal', 'tapir', 'vole', 'wren', 'yak', 'zebra'];
const pick = (a) => a[Math.floor(Math.random() * a.length)];

export function randomPhrase() {
  return `${pick(ADJ)}-${pick(ANIMAL)}-${String(Math.floor(Math.random() * 100)).padStart(2, '0')}`;
}
