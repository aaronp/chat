// Room links: webgl/Main.dc.html#room=<phrase>[&code=<code> | &private=1][&name=<name>][&server=<ws url>&db=<name>]
// The phrase lives only in the fragment (never sent to a server). private=1 says a code is needed; code=<code> carries it
// (only when the sharer opts in). A link never has both. name=<name> pre-fills the joiner's name (also opt-in).
export const CODE_WARNING = 'Anyone with this link can read and post in this room. Only send it to people you trust, and not anywhere public.';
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
  const code = p.get('code') ?? '';
  return { kind: 'room', link: { phrase, needsCode: p.get('private') === '1' || !!code, code, name: p.get('name') ?? '', server, db } };
}

export function buildRoomLink(pageUrl, { phrase, needsCode, code, name, server, db }) {
  const u = new URL(pageUrl);
  const p = new URLSearchParams({ room: phrase });
  if (code) p.set('code', code); else if (needsCode) p.set('private', '1');
  if (name) p.set('name', name);
  if (server && server !== DEFAULT_SERVER) p.set('server', server);
  if (db && db !== DEFAULT_DB) p.set('db', db);
  u.hash = p.toString();
  return u.toString();
}

// What Share/QR show: the code only if the sharer opts in, a name only if given.
export function shareLink(pageUrl, link, { includeCode = false, name = '' } = {}) {
  return buildRoomLink(pageUrl, { ...link, code: includeCode ? link.code : '', name });
}

// The fragment (no '#') without code and name, for history.replaceState. A code becomes private=1, so a reload asks for it.
export function stripInvite(hash) {
  const p = new URLSearchParams(String(hash).replace(/^#/, ''));
  const coded = !!p.get('code');
  p.delete('code'); p.delete('name');
  if (coded) p.set('private', '1');
  return p.toString();
}

// The landing form's checks, kept pure so they are testable. A whitespace-only code is no code.
// Returns { error } or { link, handover } (the one-shot sessionStorage value).
// The room part of the landing form: link (no code), room (the parsed link plus the code, for shareLink) and handover.
export function prepareRoom(pageUrl, { phrase, code, server, db }) {
  phrase = phrase.trim(); code = code.trim();
  if (!phrase) return { error: 'Type a room first.' };
  const link = buildRoomLink(pageUrl, { phrase, needsCode: !!code, server: server.trim(), db: db.trim() });
  const parsed = parseRoomLink(new URL(link).hash);
  if (parsed.kind !== 'room') return { error: parsed.reason };
  // room = the link's fragment without '#', which is what the chat page compares.
  return { link, room: { ...parsed.link, code }, handover: { room: new URL(link).hash.slice(1), code, fromLanding: true } };
}

export function prepareLanding(pageUrl, form) {
  const name = form.name.trim();
  if (!form.phrase.trim() || !name) return { error: 'Type a room and your name first.' };
  const r = prepareRoom(pageUrl, form);
  return r.error ? r : { link: r.link, name, handover: r.handover };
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
