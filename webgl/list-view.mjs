// The stage at one breakout level as a message list (what the HTML chat page renders). Pure: only reads the model.
import { levelKey, levelOfRoom, levelPath, levelView, livesOf, noteText, openRooms, SEAT_COLORS } from './stage-model.mjs';

const F = Object.freeze;
// A peer's message can carry any link.url; only http(s) ever becomes a link (an href), the same rule the composer applies.
const safeLink = (m) => (m.kind === 'link' && m.link && /^https?:\/\//i.test(m.link.url) ? m.link : null);
const memo = new WeakMap(); // model → level key → the parts that don't depend on now/self

function base(model, level) {
  const key = levelKey(level);
  let per = memo.get(model);
  if (per === undefined) { per = new Map(); memo.set(model, per); }
  const hit = per.get(key);
  if (hit !== undefined) return hit;
  const open = openRooms(model), lives = livesOf(model);
  const onStage = new Set(model.messages.map((m) => m.id));
  const byId = new Map();
  for (const m of levelView(model, level).messages) byId.set(m.id, m);
  for (const h of model.history) if (levelOfRoom(model, h.room, open) === key) byId.set(h.id, h);
  const kept = new Set(model.history.map((h) => h.id));
  const roomName = (id) => (id === null || id === undefined ? null : model.rooms.find((r) => r.id === id)?.name ?? null);
  const items = [...byId.values()].map((m) => {
    const seat = model.seats.find((s) => s.id === m.seat);
    return F({
      id: m.id, seat: m.seat, name: m.anon ? 'Someone' : seat.name, color: m.anon ? null : SEAT_COLORS[seat.index % SEAT_COLORS.length],
      at: m.at, text: m.text, kind: m.kind, poll: m.poll ?? null, link: safeLink(m), room: m.room ?? null, roomName: roomName(m.room),
      kept: kept.has(m.id), dieAt: onStage.has(m.id) ? lives.get(m.id).dieAt : -Infinity,
    });
  });
  // Notes are chat-wide, so every level shows them; they are a record, so they never fade.
  const notes = model.notes.map((n) => F({
    id: n.id, seat: n.seat, name: model.seats.find((s) => s.id === n.seat)?.name ?? 'Someone', color: null, at: n.at, text: noteText(model, n), kind: 'note', poll: null, link: null, room: null, roomName: null, kept: true, dieAt: -Infinity,
  }));
  items.push(...notes);
  items.sort((a, b) => a.at - b.at);
  const ar = levelView(model, level).activeRoom;
  const r = ar === null ? null : model.rooms.find((x) => x.id === ar);
  const out = F({
    items: F(items),
    breakout: r ? F({ room: r.id, name: r.name, private: r.private, members: r.members }) : null,
    crumbs: F([F({ name: 'Everyone', room: null }), ...levelPath(model, level).map((id) => F({ name: model.rooms.find((x) => x.id === id).name, room: id }))]),
  });
  per.set(key, out);
  return out;
}

/** Pure (memoised by model and level). `now` is stage seconds; a message still on stage is `live` until its dieAt, and a dead one stays only if it is `kept` in the history. */
export function listView(model, { level, self, now }) {
  const b = base(model, level);
  const items = b.items.filter((i) => i.dieAt > now || i.kept).map(({ dieAt, ...i }) => F({ ...i, mine: i.seat === self, live: dieAt > now }));
  return { items, breakout: b.breakout, crumbs: b.crumbs };
}
