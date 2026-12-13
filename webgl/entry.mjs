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
  if (title === null) return { screen: empty ? (fromLanding ? 'start' : 'unstarted') : 'waiting' };
  if (participants.list(state).length >= maxSeats) return { screen: 'full', title };
  if (savedName) return { screen: 'auto-join', name: savedName, title };
  return { screen: 'prompt', title };
}
