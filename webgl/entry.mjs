// What the page shows on arrival, decided from the replayed chat. Pure; the page keeps the saved ID and name in sessionStorage.
import { chatInfo, participants } from '../engine/index.mjs';

export const participantKey = (address) => `chat.participant.${address}`;
export const nameKey = (address) => `chat.name.${address}`;

export function entryScreen(state, { ready, savedId, savedName, maxSeats }) {
  if (!ready) return { screen: 'loading' };
  const title = chatInfo.title(state);
  if (title === null) return { screen: 'waiting' };
  if (savedId && participants.get(state, savedId)) return { screen: 'seated', self: savedId };
  if (participants.list(state).length >= maxSeats) return { screen: 'full', title };
  if (savedName) return { screen: 'auto-join', name: savedName, title };
  return { screen: 'prompt', title };
}
