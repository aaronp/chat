// What the page shows on arrival, decided from the replayed chat. Pure; identity comes from webgl/identity.mjs.
import { chatInfo, participants } from '../engine/index.mjs';

// A room's retention in plain units, in the largest unit that divides it: 3600 -> '1 hour', 5400 -> '90 minutes'.
export function duration(secs) {
  for (const [n, unit] of [[86400, 'day'], [3600, 'hour'], [60, 'minute'], [1, 'second']])
    if (secs % n === 0 || n === 1) { const k = secs / n; return `${k} ${unit}${k === 1 ? '' : 's'}`; }
}

export function entryScreen(state, { ready, self, empty, fromLanding, savedName, maxSeats }) {
  if (!ready) return { screen: 'loading' };
  if (self && participants.get(state, self)) return { screen: 'seated', self };
  const title = chatInfo.title(state);
  // From the landing page with a name, an empty room starts by itself (titled with its phrase); without one, it asks.
  if (title === null) return empty ? (fromLanding ? (savedName ? { screen: 'auto-start', name: savedName } : { screen: 'start' }) : { screen: 'unstarted' }) : { screen: 'waiting' };
  if (participants.list(state).length >= maxSeats) return { screen: 'full', title };
  if (savedName) return { screen: 'auto-join', name: savedName, title };
  return { screen: 'prompt', title };
}

/** What an entry screen says, in the same words on both pages. `ttl` is a duration() or '' when unknown. */
export function entryText(screen, { title = '', ttl = '', reason = '' } = {}) {
  return {
    none: 'This page opens a chat from its link. Make one on the dashboard.',
    failed: reason, loading: 'Opening…', code: 'This room needs its code.', start: 'Start this chat',
    unstarted: 'Nobody has started this chat yet. If you were given a code, check it: a different code is a different room.',
    waiting: ttl ? 'Waiting for this chat to start. Messages here last ' + ttl + ', so its start may have expired.' : 'Waiting for this chat to start.',
    full: title + ' is full', 'auto-join': 'Joining ' + title + '…', 'auto-start': 'Starting…', prompt: 'You’re joining ' + title,
  }[screen] ?? '';
}
