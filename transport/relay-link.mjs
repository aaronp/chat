// Chat links for the relay transport: `?server=<ws url>&db=<name>&group=<id>&topic=<id>`. No imports, so the page and
// Node tests share it. Names follow relay's rule.
export const DEFAULT_SERVER = 'ws://127.0.0.1:3010';
export const DEFAULT_DB = 'aaronp-relay';

const NAME = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const KEYS = ['server', 'db', 'group', 'topic'];
const invalid = (reason) => ({ kind: 'invalid', reason });

export function parseLink(search) {
  const q = new URLSearchParams(search);
  const got = KEYS.filter((k) => q.has(k));
  if (!got.length) return { kind: 'none' };
  const missing = KEYS.filter((k) => !q.get(k));
  if (missing.length) return invalid(`the link is missing ${missing.join(', ')}`);
  const link = Object.fromEntries(KEYS.map((k) => [k, q.get(k)]));
  if (!/^wss?:\/\/[^/?#\s]+/.test(link.server)) return invalid('server must be a ws:// or wss:// address');
  for (const k of ['group', 'topic'])
    if (!NAME.test(link[k])) return invalid(`${k} must be lowercase letters, digits, - or _ (up to 64)`);
  return { kind: 'relay', link };
}

// A full link, a bare query string, or `group.topic` (server and db from `defaults`).
export function parseJoinInput(text, defaults) {
  const t = String(text ?? '').trim();
  if (!t) return invalid('nothing to join');
  const at = t.indexOf('?');
  if (at >= 0) return parseLink(t.slice(at).replace(/#.*$/, ''));
  if (t.includes('=')) return parseLink(t.replace(/#.*$/, ''));
  const parts = t.split('.');
  if (parts.length !== 2) return invalid('expected a link or group.topic');
  const [group, topic] = parts;
  const q = new URLSearchParams({ ...defaults, group, topic });
  return parseLink(q.toString());
}

export function buildLink(pageUrl, link) {
  const u = new URL(pageUrl);
  for (const k of KEYS) u.searchParams.set(k, link[k]);
  return u.toString();
}

export const addressKey = ({ group, topic }) => `${group}.${topic}`;

export function randomRelayId(prefix) {
  const r = crypto.getRandomValues(new Uint8Array(6));
  return `${prefix}-${[...r].map((b) => b.toString(16).padStart(2, '0')).join('')}`;
}
