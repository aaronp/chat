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

// The landing form's checks, kept pure so they are testable. A whitespace-only code is no code.
// Returns { error } or { link, handover } (the one-shot sessionStorage value).
export function prepareLanding(pageUrl, { phrase, code, name, server, db }) {
  phrase = phrase.trim(); code = code.trim(); name = name.trim();
  if (!phrase || !name) return { error: 'Type a room and your name first.' };
  const link = buildRoomLink(pageUrl, { phrase, needsCode: !!code, server: server.trim(), db: db.trim() });
  const parsed = parseRoomLink(new URL(link).hash);
  if (parsed.kind !== 'room') return { error: parsed.reason };
  // room = the link's fragment without '#', which is what the chat page compares.
  return { link, name, handover: { room: new URL(link).hash.slice(1), code, fromLanding: true } };
}

const ADJ = `amber azure bold brave brisk calm clever cosmic crisp dapper dusty eager fancy fierce fuzzy gentle giant glad golden happy hazy humble icy jolly keen kind lively lucky lunar mellow merry mighty misty modest nimble noble odd plucky proud quick quiet rapid rosy rusty shiny silent silky sleek snowy solid spry steady stormy sunny swift tidy tiny vivid warm wild windy witty young zesty`.split(' ');
const ANIMAL = `alpaca badger bat bear beaver bison camel cat cobra crab crane crow deer dingo dove duck eagle eel falcon ferret finch fox frog gecko goat goose hare hawk heron horse ibis jaguar koala lemur llama lynx marmot mole moose moth newt otter owl panda parrot pony quail raven robin seal shark sloth snail stoat swan tapir toad trout turtle vole whale wolf wren yak`.split(' ');
const rand32 = () => crypto.getRandomValues(new Uint32Array(1))[0];
// 64 divides 2^32, so r % 64 is unbiased.
const pick = (a) => a[rand32() % a.length];

export function randomPhrase() {
  let n;
  do n = rand32(); while (n >= 4294000000); // reject the biased tail; 4294000000 is a multiple of 1e6
  return `${pick(ADJ)}-${pick(ANIMAL)}-${String(n % 1000000).padStart(6, '0')}`;
}
