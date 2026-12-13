// Command line for `chat`: parseArgs(argv) and resolveTarget(target, defaults). Pure.
import { DEFAULT_SERVER, DEFAULT_DB, parseRoomLink } from '../transport/room-link.mjs';

const FLAGS = new Set(['code', 'name', 'server', 'db', 'page']);
const CMDS = { new: 'room?', join: 'room', say: 'room' };

export function parseArgs(argv) {
  const out = {}; const pos = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--help' || a === '-h') return { cmd: 'help' };
    if (a === '--version' || a === '-v') return { cmd: 'version' };
    if (a.startsWith('--') && a.length > 2) {
      const eq = a.indexOf('=');
      const key = eq < 0 ? a.slice(2) : a.slice(2, eq);
      if (!FLAGS.has(key)) return { error: `unknown option --${key}` };
      const val = eq < 0 ? argv[++i] : a.slice(eq + 1);
      if (val === undefined) return { error: `--${key} needs a value` };
      out[key] = val;
    } else pos.push(a);
  }
  const [cmd, target, ...rest] = pos;
  if (cmd === undefined) return { cmd: 'help' };
  if (!(cmd in CMDS)) return { error: `unknown command ${cmd}` };
  if (cmd === 'join' && target === undefined) return { error: 'join needs a link or room' };
  if (cmd === 'say') {
    if (target === undefined) return { error: 'say needs a link or room' };
    if (!rest.length) return { error: 'say needs text (or - to read stdin)' };
    return { cmd, target, text: rest.join(' '), ...out };
  }
  if (rest.length) return { error: `unexpected argument ${rest[0]}` };
  return target === undefined ? { cmd, ...out } : { cmd, target, ...out };
}

// A link (anything with a '#') or a bare phrase. A link's own server and db win; what it leaves out comes from the options.
export function resolveTarget(target, { server, db } = {}) {
  const t = String(target).trim();
  const dflt = { server: server ?? DEFAULT_SERVER, db: db ?? DEFAULT_DB };
  if (!t) return { error: 'the room is empty' };
  const isUrl = /^https?:\/\//i.test(t);
  // A URL, or something like '#room=…', is a link; anything else (even with a '#') is a phrase.
  if (!isUrl && !/(^|#)room=/.test(t)) return { phrase: t, needsCode: false, code: '', name: '', ...dflt };
  if (!t.includes('#')) return { error: 'that link has no room in it' };
  const hash = t.slice(t.indexOf('#'));
  const r = parseRoomLink(hash);
  if (r.kind === 'none') return { error: 'that link has no room in it' };
  if (r.kind === 'invalid') return { error: r.reason };
  const p = new URLSearchParams(hash.slice(1));
  return { ...r.link, server: p.has('server') ? r.link.server : dflt.server, db: p.has('db') ? r.link.db : dflt.db };
}
