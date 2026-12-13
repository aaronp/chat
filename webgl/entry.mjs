// What the page shows on arrival, decided from the replayed chat. Pure; identity comes from webgl/identity.mjs.
import { chatInfo, participants } from '../engine/index.mjs';

// TODO(task 7): remove with the page's sessionStorage use; identity is the key address now.
export const participantKey = (address) => `chat.participant.${address}`;
export const nameKey = (address) => `chat.name.${address}`;

export function entryScreen(state, { ready, self, empty, fromLanding, savedName, maxSeats }) {
  if (!ready) return { screen: 'loading' };
  if (self && participants.get(state, self)) return { screen: 'seated', self };
  const title = chatInfo.title(state);
  if (title === null) return { screen: empty ? (fromLanding ? 'start' : 'unstarted') : 'waiting' };
  if (participants.list(state).length >= maxSeats) return { screen: 'full', title };
  if (savedName) return { screen: 'auto-join', name: savedName, title };
  return { screen: 'prompt', title };
}
