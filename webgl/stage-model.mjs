// The flat stage model the renderer draws, folded from engine events: `stageReduce` is today's reduce keyed on event kind,
// and the stage queries below are copied from chatgl.js until Task 11 removes the originals. Fade timing, levels and
// everything else on screen are worked out here, never in the engine.
import { messages, metadata, participants, rooms, settings, topics, outcomes, reactions, inferEffect, DeliverySchema } from '../engine/index.mjs';
import { Type, check } from '../engine/schema.mjs';
import { ThemeDesign, themeDesign } from './themes.mjs';

const F = Object.freeze;
export const FADE = 0.9; // seconds every bubble spends fading out before its dieAt
export const SEAT_COLORS = ['#F2A65A', '#5BC0EB', '#9BC53D', '#F07167', '#C79BF2', '#F7D94C', '#4FD1A5', '#F28AB2', '#8FB8FF', '#E8A0FF', '#B5E36B', '#FFB88A'];
export const MAX_SEATS = SEAT_COLORS.length;
const DEFAULT_SETTINGS = F({ stacking: 'push', expiry: 'timer', ttlScale: 1, replyKeepsAlive: true });
// Today's settings and the engine keys they live under.
export const SETTING_KEYS = F({ stacking: 'messages.stacking', expiry: 'messages.expiry', ttlScale: 'messages.duration', replyKeepsAlive: 'messages.replyKeepsAlive' });

function bug(msg) { throw new Error('bug: this should never happen — ' + msg); }
// IDs come from peers, and `constructor` is a valid one.
const own = (obj, key) => (Object.hasOwn(obj, key) ? obj[key] : undefined);
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
function hash01(a, b) { // deterministic [0,1)
  let h = (Math.imul(a | 0, 0x27d4eb2d) ^ Math.imul((b | 0) + 0x165667b1, 0x85ebca6b)) >>> 0;
  h ^= h >>> 15; h = Math.imul(h, 0x2c1b3c6d) >>> 0; h ^= h >>> 12; h = Math.imul(h, 0x297a2d39) >>> 0; h ^= h >>> 15;
  return (h >>> 0) / 4294967296;
}

// ───────────────────────────── stage queries ─────────────────────────────
const FREEZE_S = 4; // how long a snowballed bubble stays iced
const SEAT_HIT = F({ upvote: 'bounce', downvote: 'shrink', snowball: 'freeze', fire: 'fire', bomb: 'blowup' });
/** Pure. A bubble's vote score at time t (each seat's latest vote at or before t). */
export function scoreAt(model, id, t) {
  const rs = own(model.ratings, id) ?? [];
  const last = new Map();
  for (const r of rs) if (r.at <= t) last.set(r.seat, r.dir);
  let s = 0;
  for (const d of last.values()) s += d;
  return s;
}
const EMOTE_DUR = F({ fire: 3.5, shudder: 1.6, bounce: 2.2, blowup: 2.4, inflate: 3, shrink: 3, blush: 3, freeze: 3.2 });
export function roomOf(model, id) { const r = model.rooms.find((x) => x.id === id); if (!r) throw new Error(`no room "${id}"`); return r; }
/**
 * Pure. Every room ever started, as a timeline: when it ran, when it was maximised, who was in it, and its
 * lifecycle as readable events (joins and leaves are diffed from membership changes). Rooms are tracked whether or
 * not the chat is on the record, and private rooms included — privacy hides their chat, not that they happened.
 * end: null while still running. depth: 0 for rooms started at the main table, +1 per nesting.
 */
export function roomTimeline(model) {
  const depthOf = (r) => (r.parent === null ? 0 : 1 + depthOf(roomOf(model, r.parent)));
  return model.rooms.map((r) => {
    const events = [];
    const opened = [];
    let prev = [];
    for (const ev of r.log) {
      if (ev.kind === 'start') events.push({ at: ev.at, kind: 'start', seats: ev.members });
      else if (ev.kind === 'members') {
        const joined = ev.members.filter((id) => !prev.includes(id)), left = prev.filter((id) => !ev.members.includes(id));
        if (joined.length) events.push({ at: ev.at, kind: 'join', seats: Object.freeze(joined) });
        if (left.length) events.push({ at: ev.at, kind: 'leave', seats: Object.freeze(left) });
      } else if (ev.kind === 'open') { events.push({ at: ev.at, kind: 'open', seats: ev.members }); opened.push({ from: ev.at, to: null }); }
      else if (ev.kind === 'close') {
        events.push({ at: ev.at, kind: 'close', seats: ev.members });
        const o = opened[opened.length - 1];
        if (o === undefined || o.to !== null) bug('room closed without being opened: ' + r.id);
        o.to = ev.at;
      } else if (ev.kind === 'end') events.push({ at: ev.at, kind: 'end', seats: ev.members });
      else bug('room log kind ' + ev.kind);
      prev = ev.members;
    }
    const everyone = [];
    for (const ev of r.log) for (const id of ev.members) if (!everyone.includes(id)) everyone.push(id);
    return Object.freeze({
      id: r.id, name: r.name, private: r.private, parent: r.parent, depth: depthOf(r),
      start: r.startedAt, end: r.endedAt, members: r.members, everyone: Object.freeze(everyone),
      opened: Object.freeze(opened.map((o) => Object.freeze(o))), events: Object.freeze(events.map((e) => Object.freeze(e))),
    });
  });
}
export function emptyLevel(at) { return Object.freeze({ breakout: Object.freeze({ members: null, prev: null, at }), activeRoom: null, seatMoves: Object.freeze({}) }); }
// 'main' is the main table's key, which the renderer and page read. A peer can give a room any ID, so one that could be
// read as that key gets a '#'; every other room's key is its ID. Convert with these two, and walk tables by room ID.
export const levelKey = (room) => (room === null ? 'main' : /^main#*$/.test(room) ? room + '#' : room);
export const levelRoom = (key) => (key === 'main' ? null : /^main#+$/.test(key) ? key.slice(0, -1) : key);
export const openRooms = (model) => new Set(model.rooms.filter((r) => r.open).map((r) => r.id));
export function levelState(model, key) { const l = own(model.levels, key); if (l === undefined) bug('no level state for ' + key); return l; }
/** Pure. Which table `seat` sits at: 'main' or the id of the innermost maximised room it belongs to (given the open set). */
export function levelOfSeat(model, seat, open) {
  seatOf(model, seat);
  let table = null;
  for (;;) {
    const inner = model.rooms.find((r) => open.has(r.id) && r.parent === table && r.members.includes(seat));
    if (inner === undefined) return levelKey(table);
    table = inner.id;
  }
}
/** Pure. The table a room's chat shows at: the room itself if maximised, else wherever its parent shows. */
export function levelOfRoom(model, room, open) {
  if (room === null) return 'main';
  const r = roomOf(model, room);
  return open.has(r.id) ? levelKey(r.id) : levelOfRoom(model, r.parent, open);
}
/** Pure. Room ids from the main table down to `level` (null is the main table): the breadcrumb trail. */
export function levelPath(model, level) {
  const out = [];
  for (let id = level; id !== null; id = roomOf(model, id).parent) out.unshift(id);
  return out;
}
/** Pure. The current topic id (or null) at the end of the model. */
export function currentTopic(model) { const l = model.topicLog; return l.length === 0 ? null : l[l.length - 1].topic; }
/** Pure. The current theme id (or null) at the end of the model. */
export function currentTheme(model) { const l = model.themeLog; return l.length === 0 ? null : l[l.length - 1].theme; }
export function themeOf(model, id) { const th = model.themes.find((x) => x.id === id); if (!th) throw new Error(`no theme "${id}"`); return th; }
// Pure: what was current at time `at` in a log of { at, [key] } entries (null before the first).
export function logAt(log, key, at) { let v = null; for (const e of log) { if (e.at > at) break; v = e[key]; } return v; }
export function topicOf(model, id) { const tp = model.topics.find((x) => x.id === id); if (!tp) throw new Error(`no topic "${id}"`); return tp; }
/** Pure. Would a message sent by `seat` right now be anonymous? */
export function isAnon(model, seat) { return model.anonAll || model.anonSeats.includes(seat); }
export function seatOf(model, id) { const s = model.seats.find((x) => x.id === id); if (!s) throw new Error(`no seat "${id}" (this room has ${model.seats.map((x) => x.id).join(', ')})`); return s; }
export function msgOf(model, id) { const m = model.messages.find((x) => x.id === id); if (!m) throw new Error(`message "${id}" is no longer on stage`); return m; }
export const activePin = (model, id) => model.pins.find((p) => p.msg === id && p.until === null) || null;
export function baseTtl(m) {
  if (m.kind === 'poll') return 24;
  if (m.kind === 'link') return 18;
  if (m.kind === 'emoji') return 4.5;
  const k = { plain: 1, whisper: 1, shout: 1, slam: 0.85, smoke: 1.2, spooky: 1.2 }[m.effect];
  if (k === undefined) bug('no ttl factor for effect ' + m.effect);
  return clamp(3.5 + m.text.length * 0.06, 4.5, 12) * k;
}

const livesMemo = new WeakMap();
/** Pure (memoised by model identity). id → { dieAt, cause } where cause ∈ timer|next|replace|release|clear|closed|thaw|burn|bomb|none. */
export function livesOf(model) {
  const hit = livesMemo.get(model);
  if (hit) return hit;
  const ms = model.messages;
  const out = new Map();
  for (let i = 0; i < ms.length; i++) {
    const m = ms[i], s = m.settings;
    let die = Infinity, cause = 'none';
    if (s.expiry === 'timer' || s.expiry === 'both') { die = m.at + baseTtl(m) * s.ttlScale; cause = 'timer'; }
    if (s.expiry === 'next-speaker' || s.expiry === 'both') {
      // An anonymous message always counts as "someone else", so a bubble that refuses to fade can't reveal its sender.
      const nx = ms.find((o, j) => j > i && o.level === m.level && (o.seat !== m.seat || o.anon || m.anon)); // only someone at the same table
      if (nx) { const d = Math.max(nx.at, m.at + 1.5) + FADE; if (d < die) { die = d; cause = 'next'; } }
    }
    if (s.replyKeepsAlive) {
      for (let j = i + 1; j < ms.length; j++) {
        const o = ms[j];
        if (o.target && o.target.kind === 'msg' && o.target.id === m.id) die = Math.max(die, o.at + 2.5 + FADE);
      }
    }
    // Replace-stacking would link two messages to one sender, so it never involves anonymous messages.
    const nxSame = m.anon ? undefined : ms.find((o, j) => j > i && o.seat === m.seat && !o.anon && o.level === m.level);
    if (nxSame && nxSame.settings.stacking === 'replace') { const d = nxSame.at + FADE; if (d < die) { die = d; cause = 'replace'; } }
    // a hold keeps a bubble alive; once released it lingers ~1.5 s, then fades (pins are bookmarks: they keep nothing alive)
    const keepers = model.holds.filter((h) => h.msg === m.id);
    if (keepers.some((p) => p.until === null)) { die = Infinity; cause = 'none'; }
    else if (keepers.length > 0) { const u = Math.max(...keepers.map((p) => p.until)) + 2.4; if (u > die) { die = u; cause = 'release'; } }
    if (model.clearedAt !== null && m.at <= model.clearedAt) { const d = model.clearedAt + FADE; if (d < die) { die = d; cause = 'clear'; } }
    // a closed poll fades now — even pinned or held
    const cl = model.closed.find((c) => c.msg === m.id);
    if (cl !== undefined) { const d = cl.at + FADE; if (d < die) { die = d; cause = 'closed'; } }
    // slingshot hits: a snowball keeps it alive while iced; fire and bombs destroy it — even pinned or held
    for (const f of model.msgFx) {
      if (f.msg !== m.id) continue;
      if (f.kind === 'frozen') { if (die !== Infinity && f.at + FREEZE_S + FADE > die) { die = f.at + FREEZE_S + FADE; cause = 'thaw'; } }
      else { const d = f.at + 1.1; if (d < die) { die = d; cause = f.kind; } }
    }
    out.set(m.id, Object.freeze({ dieAt: die, cause }));
  }
  livesMemo.set(model, out);
  return out;
}
export function prune(model, at) {
  const lives = livesOf(model);
  const keep = model.messages.filter((m) => lives.get(m.id).dieAt > at - 8);
  if (keep.length === model.messages.length) return model;
  const ids = new Set(keep.map((m) => m.id));
  const pick = (obj) => Object.freeze(Object.fromEntries(Object.entries(obj).filter(([k]) => ids.has(k))));
  return Object.freeze({ ...model, messages: Object.freeze(keep), pins: model.pins /* bookmarks outlive their bubbles */, holds: Object.freeze(model.holds.filter((h) => ids.has(h.msg))), msgFx: Object.freeze(model.msgFx.filter((f) => ids.has(f.msg))), closed: Object.freeze(model.closed.filter((c) => ids.has(c.msg))), votes: pick(model.votes), reactions: pick(model.reactions), ratings: pick(model.ratings) });
}
const viewMemo = new WeakMap();
/**
 * Pure (memoised by model identity). One table projected into the flat shape layout draws: only the seats sitting
 * there (evenly spaced round a fresh ring), only the chat that belongs there, and that table's own breakout and seat
 * moves. `open` is the set of maximised rooms to assume (the current one, or the one before a zoom for animation).
 */
export function projectLevel(model, key, open) {
  const memoKey = key + '|' + [...open].sort().join(',');
  let per = viewMemo.get(model);
  if (per === undefined) { per = new Map(); viewMemo.set(model, per); }
  const hit = per.get(memoKey);
  if (hit !== undefined) return hit;
  if (key !== 'main' && !open.has(levelRoom(key))) bug('projecting a room that is not open: ' + key);
  const lv = levelState(model, key);
  const seatIds = new Set(model.seats.filter((x) => levelOfSeat(model, x.id, open) === key).map((x) => x.id));
  const seats = model.seats.filter((x) => seatIds.has(x.id));
  const messages = model.messages.filter((m) => seatIds.has(m.seat) && levelOfRoom(model, m.room, open) === key);
  const ids = new Set(messages.map((m) => m.id));
  // A breakout that has been maximised from here has taken its members away, so this table shows no breakout.
  const arOpen = lv.activeRoom !== null && open.has(lv.activeRoom);
  const proj = Object.freeze({
    ...model, level: key,
    seats: Object.freeze(seats), messages: Object.freeze(messages),
    reactions: Object.freeze(Object.fromEntries(Object.entries(model.reactions).filter(([id]) => ids.has(id)).map(([id, rs]) => [id, Object.freeze(rs.filter((x) => seatIds.has(x.seat)))]))),
    emotes: Object.freeze(model.emotes.filter((e) => seatIds.has(e.seat))),
    shots: Object.freeze(model.shots.filter((sh) => sh.level === key)),
    seatMoves: lv.seatMoves,
    breakout: arOpen ? Object.freeze({ members: null, prev: null, at: 0 }) : lv.breakout,
    activeRoom: arOpen ? null : lv.activeRoom,
    seatsChange: seats.length === model.seats.length ? model.seatsChange : Object.freeze({ at: 0, prevCount: seats.length }),
  });
  livesMemo.set(proj, livesOf(model)); // lives are decided on the whole room, never re-derived per table
  per.set(memoKey, proj);
  return proj;
}
/** Pure. The table `level` (null = main, or a maximised room id) as it stands now, in layout's flat shape. */
export function levelView(model, level) { return projectLevel(model, levelKey(level), openRooms(model)); }
/** Pure. The table `seat` is at now: null for the main table, else a maximised room id. */
export function seatLevel(model, seat) { return levelRoom(levelOfSeat(model, seat, openRooms(model))); }

// ───────────────────────────── the stage model ─────────────────────────────
/** Today's createModel shape with no seats; seats arrive as participant.joined events. */
export function createStageModel({ seed, epochMs }) {
  return F({
    v: 1, seed, epochMs, seats: F([]),
    settings: DEFAULT_SETTINGS,
    seq: 0, lastAt: 0,
    messages: F([]), pins: F([]),
    votes: F({}), reactions: F({}),
    clearedAt: null, caption: null,
    // Per-level state, keyed by levelKey ('main' or, in all but one odd case, a room id): each table has its own breakout and its own seat moves.
    // Read it through levelView(model, level), which projects a level into the flat shape layout draws.
    levels: F({ main: emptyLevel(0) }),
    zoomLog: F([]), // { dir: in|out, room, closed: [room ids], at }, which drives the maximise/leave animation
    anonSeats: F([]), anonAll: false,
    seatsChange: F({ at: 0, prevCount: 0 }), // ring changes animate from the previous seat count
    topics: F([]), topicLog: F([]),
    themes: F([]), themeLog: F([]),
    outcomes: F([]), // durable, never pruned: { id, topic, at, msg: snapshot, room, poll: { counts, total } | null }
    closed: F([]), // closed polls: { msg, at }
    record: F({ on: false, at: 0 }), recordLog: F([]),
    history: F([]), pinArchive: F([]), // durable, never pruned: what was said on the record, and everything ever pinned
    rooms: F([]), // kept after they end so history can show their threads
    emotes: F([]), // recent personal effects; pruned once they are long over
    holds: F([]), // { msg, at, until|null }
    ratings: F({}), // msgId → [{ seat, dir, at }] (latest per seat counts)
    shots: F([]), // slingshot projectiles (recent only)
    msgFx: F([]), // what shots did to bubbles: { msg, kind: frozen|burn|bomb, at (impact time) }
  });
}

/** Seconds, to the millisecond. x/1000 of a whole x is the double nearest that decimal, so 1.4 stays 1.4 both ways. */
export const roundMs = (seconds) => Math.round(seconds * 1000) / 1000;
const stageTime = (stage, at) => Math.round(at - stage.epochMs) / 1000;

const valid = (schema, v) => { try { check(schema, v, 'value'); return true; } catch { return false; } };
const onStage = (stage, id) => stage.messages.some((m) => m.id === id);
const isSeat = (stage, id) => stage.seats.some((s) => s.id === id);
const deliveryOf = (after, id) => {
  const d = metadata.get(after, metadata.target.message(id), 'delivery');
  return valid(DeliverySchema, d) ? d : null;
};

// What the old snapshotMsg kept. Read from the engine, so it works for a message that has left the stage.
function said(stage, after, id) {
  const m = messages.get(after, id);
  const d = deliveryOf(after, id);
  return F({ id, at: stageTime(stage, m.at), seat: m.author, anon: m.anon, kind: m.body.kind, text: m.body.text, effect: d ? d.effect : inferEffect(m.body), look: d ? d.look : null, link: m.body.link, poll: m.body.poll });
}

const settingsOf = (after, room, asOf) => F(Object.fromEntries(Object.entries(SETTING_KEYS).map(([name, key]) => [name, settings.effective(after, { key, room, asOf })])));

const stageRooms = (stage, after) => F(after.rooms.order.map((id) => {
  const r = rooms.get(after, id);
  return F({
    id, name: r.name, private: r.private, members: F([...r.members]), parent: r.parent, open: r.open,
    startedAt: stageTime(stage, r.startedAt), endedAt: r.endedAt === null ? null : stageTime(stage, r.endedAt),
    log: F(r.log.map((e) => F({ kind: e.kind, at: stageTime(stage, e.at), members: F([...e.members]) }))),
  });
}));

function withBreakout(levels, key, members, activeRoom, t) {
  const lv = own(levels, key);
  return { ...levels, [key]: F({ ...lv, activeRoom, breakout: F({ members, prev: lv.breakout.members, at: t }) }) };
}

const recentEmotes = (stage, t) => stage.emotes.filter((e) => e.at + EMOTE_DUR[e.kind] > t - 1);

/** Applies a seat move at the table the seat is at. Also how a drag in progress reaches the stage, without an event. */
export function moveSeatOn(stage, seat, { from, to, instant }, t) {
  const key = levelOfSeat(stage, seat, openRooms(stage));
  const lv = levelState(stage, key);
  const mv = F({ from, to: to === null ? null : F({ x: to.x, y: to.y }), at: t, instant });
  return F({ ...stage, lastAt: Math.max(stage.lastAt, t), levels: F({ ...stage.levels, [key]: F({ ...lv, seatMoves: F({ ...lv.seatMoves, [seat]: mv }) }) }) });
}

function fileInHistory(stage, after, id) {
  if (messages.get(after, id) === null || stage.history.some((h) => h.id === id)) return stage;
  const m = said(stage, after, id);
  const entry = F({ ...m, topic: logAt(stage.topicLog, 'topic', m.at), theme: logAt(stage.themeLog, 'theme', m.at), room: messages.get(after, id).room });
  const k = stage.history.findIndex((h) => h.at > m.at);
  return F({ ...stage, history: F(k === -1 ? [...stage.history, entry] : [...stage.history.slice(0, k), entry, ...stage.history.slice(k)]) });
}

const Point = Type.Object({ x: Type.Number({}), y: Type.Number({}) }, {});
// webgl.* moments: what each value looks like, what it decorates and what it does. Each comes from a peer and the engine
// never checks display data, so a value that doesn't fit its schema or points at nothing changes nothing.
const MOMENTS = {
  'webgl.hold': {
    prefix: 'message:', value: Type.Object({ on: Type.Boolean({}) }, {}),
    apply(stage, msg, { on }, t) {
      if (!onStage(stage, msg)) return stage;
      const cur = stage.holds.find((h) => h.msg === msg && h.until === null);
      if (on === (cur !== undefined)) return stage;
      return { ...stage, holds: F(on ? [...stage.holds, F({ msg, at: t, until: null })] : stage.holds.map((h) => (h === cur ? F({ ...h, until: t }) : h))) };
    },
  },
  'webgl.seatMove': {
    prefix: 'participant:', value: Type.Object({ from: Type.Nullable(Point), to: Type.Nullable(Point), instant: Type.Boolean({}) }, {}),
    apply: (stage, seat, value, t) => (isSeat(stage, seat) ? moveSeatOn(stage, seat, value, t) : stage),
  },
  'webgl.emote': {
    prefix: 'participant:', value: Type.Object({ kind: Type.Enum(Object.keys(EMOTE_DUR), {}) }, {}),
    apply: (stage, seat, { kind }, t) => (isSeat(stage, seat) ? { ...stage, emotes: F([...recentEmotes(stage, t), F({ seat, kind, at: t })]) } : stage),
  },
  'webgl.shot': {
    prefix: 'participant:',
    value: Type.Object({ kind: Type.Enum(Object.keys(SEAT_HIT), {}), target: Type.Nullable(Type.Object({ kind: Type.Enum(['seat', 'msg'], {}), id: Type.String({}) }, {})), from: Point, to: Point, flight: Type.Number({ min: 0 }) }, {}),
    apply(stage, seat, { kind, target, from, to, flight }, t) {
      if (!isSeat(stage, seat)) return stage;
      const T = t + flight; // when it lands
      let next = { ...stage };
      if (target !== null && target.kind === 'seat') {
        if (isSeat(stage, target.id)) next.emotes = F([...recentEmotes(stage, t), F({ seat: target.id, kind: SEAT_HIT[kind], at: T })]);
      } else if (target !== null && onStage(stage, target.id) && kind !== 'upvote' && kind !== 'downvote') { // votes are real rating events
        next.msgFx = F([...stage.msgFx, F({ msg: target.id, kind: kind === 'snowball' ? 'frozen' : kind === 'fire' ? 'burn' : 'bomb', at: T })]);
      }
      const shot = F({ seat, kind, target: target === null ? null : F({ ...target }), from: F({ ...from }), to: F({ ...to }), at: t, flight, level: levelOfSeat(stage, seat, openRooms(stage)), anon: isAnon(stage, seat), seed: Math.floor(hash01(stage.seed, Math.round(t * 1000)) * 1e6) });
      next.shots = F([...stage.shots.filter((s) => s.at + s.flight > t - 8), shot]);
      return next;
    },
  },
  'webgl.clear': {
    prefix: 'chat', value: Type.Boolean({}),
    apply: (stage, _, __, t) => ({ ...stage, clearedAt: t, holds: F(stage.holds.map((h) => (h.until === null ? F({ ...h, until: t }) : h))) }),
  },
  'webgl.caption': {
    prefix: 'chat', value: Type.Nullable(Type.Object({ text: Type.String({ maxLength: 60 }) }, {})),
    apply: (stage, _, value, t) => ({ ...stage, caption: value === null ? null : F({ text: value.text, at: t }) }),
  },
};

function themeMoment(stage, id, value, t) {
  if (!valid(ThemeDesign, value)) return stage;
  let design;
  try { design = themeDesign(value); } catch { return stage; }
  const old = stage.themes.find((x) => x.id === id);
  if (old) return { ...stage, themes: F(stage.themes.map((x) => (x === old ? F({ ...x, ...design, editedAt: t }) : x))) };
  return { ...stage, themes: F([...stage.themes, F({ id, ...design, createdAt: t, editedAt: t })]) };
}

// Every fold reads rooms, participants and message bodies from `after`, and display data from the event.
const FOLDS = {
  'participant.joined'(stage, { data }, t, _, after) {
    const n = stage.seats.length;
    const seat = F({ id: data.id, index: n, name: participants.get(after, data.id).name, color: SEAT_COLORS[n % SEAT_COLORS.length] });
    // People here from the very start are already seated, so the ring has nothing to slide from.
    return { ...stage, seats: F([...stage.seats, seat]), seatsChange: F({ at: t, prevCount: t <= 0 ? n + 1 : n }) };
  },
  'message.sent'(stage, { data }, t, _, after) {
    const m = messages.get(after, data.id);
    const seq = stage.seq + 1;
    const base = said(stage, after, data.id);
    const d = deliveryOf(after, data.id);
    const target = m.target === null ? null : F({ kind: m.target.kind === 'participant' ? 'seat' : 'msg', id: m.target.id });
    const msg = F({
      ...base, target, room: m.room,
      level: levelOfSeat(stage, m.author, openRooms(stage)), // the table it was said at: "next speaker" fading only counts the same table
      volume: d ? d.volume : 0.5,
      settings: settingsOf(after, m.room, m.seq),
      sendIndex: seq, seed: Math.floor(hash01(stage.seed, seq) * 1e6),
    });
    const filed = metadata.get(after, metadata.target.message(m.id), 'webgl.minuted') === true;
    const history = filed ? F([...stage.history, F({ ...base, topic: currentTopic(stage), theme: currentTheme(stage), room: m.room })]) : stage.history;
    return prune(F({ ...stage, seq, history, messages: F([...stage.messages, msg]) }), t);
  },
  'poll.voted'(stage, { data, author }, t) {
    if (!onStage(stage, data.message)) return stage;
    const prev = own(stage.votes, data.message) ?? [];
    return { ...stage, votes: F({ ...stage.votes, [data.message]: F([...prev.filter((v) => v.seat !== author), F({ seat: author, option: data.option, at: t })]) }) };
  },
  'poll.closed'(stage, { data }, t) {
    return onStage(stage, data.message) ? { ...stage, closed: F([...stage.closed, F({ msg: data.message, at: t })]) } : stage;
  },
  'reaction.added'(stage, { data, author }, t, _, after) {
    if (!onStage(stage, data.message)) return stage;
    const prev = own(stage.reactions, data.message) ?? [];
    return { ...stage, reactions: F({ ...stage.reactions, [data.message]: F([...prev, F({ seat: author, emoji: reactions.of(after, data.message).at(-1).emoji, at: t })]) }) };
  },
  'rating.set'(stage, { data, author }, t) { // `t` can be in the future: a shot's vote counts from when it lands
    if (!onStage(stage, data.message)) return stage;
    const prev = own(stage.ratings, data.message) ?? [];
    return { ...stage, ratings: F({ ...stage.ratings, [data.message]: F([...prev, F({ seat: author, dir: data.dir, at: t })]) }) };
  },
  'pin.added'(stage, { data }, t, _, after) {
    const id = data.message;
    let { pinArchive } = stage;
    if (!pinArchive.some((a) => a.id === id)) { // keeps what was said, and the topic it was said in, after the bubble has gone
      const m = said(stage, after, id);
      pinArchive = F([...pinArchive, F({ ...m, topic: logAt(stage.topicLog, 'topic', m.at), room: messages.get(after, id).room, pinnedAt: t })]);
    }
    return { ...stage, pinArchive, pins: F([...stage.pins, F({ msg: id, at: t, until: null })]) };
  },
  'pin.removed'(stage, { data }, t) {
    const p = activePin(stage, data.message);
    return p ? { ...stage, pins: F(stage.pins.map((x) => (x === p ? F({ ...x, until: t }) : x))) } : stage;
  },
  'outcome.added'(stage, { data }, t, _, after) {
    const o = outcomes.get(after, data.id);
    const entry = F({ id: o.id, topic: o.topic, at: t, msg: said(stage, after, o.message), room: messages.get(after, o.message).room, poll: o.pollResult === null ? null : F(o.pollResult) });
    return { ...stage, outcomes: F([...stage.outcomes, entry]) };
  },
  'topic.added'(stage, _, __, ___, after) {
    return { ...stage, topics: F(topics.list(after).map((x) => F({ id: x.id, title: x.title, createdAt: stageTime(stage, x.createdAt) }))) };
  },
  'topic.set'(stage, { data }, t) {
    return currentTopic(stage) === data.topic ? stage : { ...stage, topicLog: F([...stage.topicLog, F({ topic: data.topic, at: t })]) };
  },
  'room.started'(stage, { data }, t, _, after) {
    const r = rooms.get(after, data.id);
    return { ...stage, rooms: stageRooms(stage, after), levels: F(withBreakout(stage.levels, levelKey(r.parent), F([...r.members]), r.id, t)) };
  },
  'room.membersChanged'(stage, { data }, t, _, after) {
    const r = rooms.get(after, data.room);
    return { ...stage, rooms: stageRooms(stage, after), levels: F(withBreakout(stage.levels, levelKey(r.parent), F([...r.members]), r.id, t)) };
  },
  'room.ended'(stage, { data }, t, before, after) { // ending a room ends every room still running inside it
    const doomed = new Set(stage.rooms.filter((x) => rooms.get(before, x.id).endedAt === null && rooms.get(after, x.id).endedAt !== null).map((x) => x.id));
    let levels = stage.levels;
    for (const id of doomed) {
      const inner = own(levels, levelKey(id));
      if (inner !== undefined && inner.activeRoom !== null && doomed.has(inner.activeRoom)) levels = withBreakout(levels, levelKey(id), null, null, t); // undefined: never maximised, so no table of its own
    }
    return { ...stage, rooms: stageRooms(stage, after), levels: F(withBreakout(levels, levelKey(rooms.get(after, data.room).parent), null, null, t)) };
  },
  'room.maximised'(stage, { data }, t, _, after) {
    const key = levelKey(data.room);
    const levels = own(stage.levels, key) === undefined ? F({ ...stage.levels, [key]: emptyLevel(t) }) : stage.levels;
    return { ...stage, levels, rooms: stageRooms(stage, after), zoomLog: F([...stage.zoomLog.slice(-15), F({ dir: 'in', room: data.room, closed: F([]), at: t })]) };
  },
  'room.closed'(stage, { data }, t, _, after) {
    const closed = stage.rooms.filter((x) => x.open && !rooms.get(after, x.id).open).map((x) => x.id);
    return { ...stage, rooms: stageRooms(stage, after), zoomLog: F([...stage.zoomLog.slice(-15), F({ dir: 'out', room: data.room, closed: F(closed), at: t })]) };
  },
  'room.updated'(stage, _, __, ___, after) { return { ...stage, rooms: stageRooms(stage, after) }; },
  'setting.set'(stage, { data }, t, _, after) {
    const { key, scope, value } = data;
    if (key === 'anonymous.self') {
      const rest = stage.anonSeats.filter((id) => id !== scope.participant);
      return { ...stage, anonSeats: F(value === true ? [...rest, scope.participant] : rest) };
    }
    if (key === 'anonymous.room') return { ...stage, anonAll: settings.effective(after, { key, room: null }) === true };
    if (Object.values(SETTING_KEYS).includes(key)) return { ...stage, settings: settingsOf(after, null, after.log.seq) };
    if (scope.room !== null) return stage; // WebGL's own settings live on the main table
    if (key === 'webgl.minuted' && typeof value === 'boolean' && stage.record.on !== value) {
      const rec = F({ on: value, at: t });
      return { ...stage, record: rec, recordLog: F([...stage.recordLog, rec]) };
    }
    if (key === 'webgl.theme' && currentTheme(stage) !== value && (value === null || stage.themes.some((x) => x.id === value))) {
      return { ...stage, themeLog: F([...stage.themeLog, F({ theme: value, at: t })]) };
    }
    return stage;
  },
  'metadata.set'(stage, { data }, t, _, after) {
    const { target, key, value } = data;
    if (key === 'webgl.minuted') return target.startsWith('message:') && value === true ? fileInHistory(stage, after, target.slice('message:'.length)) : stage;
    if (key.startsWith('webgl.theme:')) return target === 'chat' ? themeMoment(stage, key.slice('webgl.theme:'.length), value, t) : stage;
    const moment = own(MOMENTS, key);
    if (moment === undefined || !target.startsWith(moment.prefix) || !valid(moment.value, value)) return stage;
    return moment.apply(stage, target.slice(moment.prefix.length), value, t);
  },
};

/**
 * Pure. The next stage model after `event`, where `before` and `after` are the engine states around it. It uses no clock
 * or randomness, so every replica given the same events gets a deep-equal stage. lastAt is the running maximum of event
 * times; it is not a clock to check new actions against, because a shot's rating lands in the future.
 */
export function stageReduce(stage, event, before, after) {
  if (after === before || after.log.rejected.length !== before.log.rejected.length || after.log.unknown.length !== before.log.unknown.length) return stage;
  const t = stageTime(stage, event.at);
  const fold = own(FOLDS, event.kind);
  return F({ ...(fold === undefined ? stage : fold(stage, event, t, before, after)), lastAt: Math.max(stage.lastAt, t) });
}
