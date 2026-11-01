import * as rooms from './rooms.mjs';
import * as messages from './messages.mjs';
import * as participants from './participants.mjs';

// Display rules only; nothing here has state or handlers. A message is hidden from a viewer when its room, or a room
// above it, was maximised when it was said and the viewer was not a member of that room then.
const visibleTo = (state, viewerId, m) =>
  !rooms.pathTo(state, m.room).some((id) => rooms.isMaximisedAt(state, id, m.seq) && !rooms.membersAt(state, id, m.seq).includes(viewerId));

export function canSee(state, viewerId, msgId) {
  const m = messages.get(state, msgId);
  return m !== null && visibleTo(state, viewerId, m);
}

export const forViewer = (state, viewerId) => ({
  messages: messages.list(state).filter((m) => visibleTo(state, viewerId, m)).map((m) => m.id),
  rooms: state.rooms.order.slice(),
});

// The running breakout at `table` (null is the main table), who is in it, and who else is at that table.
export function breakoutOf(state, table) {
  const room = rooms.get(state, rooms.activeBreakout(state, table));
  if (!room) return null;
  const outside = participants.list(state).map((p) => p.id).filter((id) => rooms.tableOf(state, id) === table && !room.members.includes(id));
  return { room: room.id, inside: [...room.members], outside };
}
