// Table events as terminal lines. Pure: the caller prints (null = nothing to print).
import { chatInfo, messages, participants, topics, visibility } from '../engine/index.mjs';

// One line, no control characters: text from others can't move the cursor or rewrite the screen.
export const oneLine = (s) => String(s)
  .replace(/\r\n|\r|\n/g, ' ⏎ ')
  .replace(/[\u0000-\u001f\u007f-\u009f]/g, (c) => `\\x${c.charCodeAt(0).toString(16).padStart(2, '0')}`)
  .replace(/[\u2028\u2029\u202a-\u202e\u2066-\u2069]/g, (c) => `\\u{${c.charCodeAt(0).toString(16)}}`);

const paint = (on, code, s) => (on ? `\u001b[${code}m${s}\u001b[0m` : s);
const nameOf = (state, id) => participants.get(state, id)?.name ?? id;
// Anonymous messages show as the page does: "Anonymous", for everyone including their author.
const whoOf = (state, m, self, color) => (m.anon ? paint(color, 1, 'Anonymous') : who(state, m.author, self, color));
const who = (state, id, self, color) => paint(color, 1, oneLine(nameOf(state, id))) + (id === self ? ' (you)' : '');

const VERBS = {
  'pin.added': 'pinned a message', 'pin.removed': 'unpinned a message', 'poll.voted': 'voted in a poll',
  'poll.closed': 'closed a poll', 'rating.set': 'rated a message', 'outcome.added': 'recorded an outcome',
};

function bodyText(b) {
  if (b.kind === 'poll') return `poll: ${b.poll.question} [${b.poll.options.join(' / ')}]`;
  if (b.kind === 'link') return [b.text, b.link.url].filter(Boolean).join(' ');
  return b.text;
}

export function renderEvent(event, before, after, { self, color = false } = {}) {
  // Only what the engine took in: a rejected event (a reused ID, bad data) or a repeat (state unchanged) prints nothing.
  if (after === before || after.log.rejected !== before.log.rejected) return null;
  const d = event.data; const dim = (s) => paint(color, 2, s);
  switch (event.kind) {
    case 'participant.joined': return dim(`* ${oneLine(nameOf(after, d.id))} ${participants.get(before, d.id) ? 'rejoined' : 'joined'}`);
    case 'participant.left': return dim(`* ${oneLine(nameOf(after, d.id))} left`);
    case 'message.sent': {
      if (!visibility.canSee(after, self, d.id)) return null; // said in a breakout this viewer isn't in
      const sent = messages.get(after, d.id);
      let head = sent ? whoOf(after, sent, self, color) : who(after, event.author, self, color);
      if (d.target?.kind === 'participant') head += ` → ${who(after, d.target.id, self, color)}`;
      else if (d.target?.kind === 'message') {
        const m = messages.get(after, d.target.id);
        if (m) head += ` → ${whoOf(after, m, self, color)}`;
      }
      return `${head}: ${oneLine(bodyText(d.body))}`;
    }
    case 'topic.set': {
      const t = d.topic === null ? null : topics.get(after, d.topic);
      return dim(t ? `* topic: ${oneLine(t.title)}` : '* topic cleared');
    }
    case 'reaction.added': return dim(`* ${oneLine(nameOf(after, event.author))} reacted ${oneLine(d.emoji)}`);
    default:
      return VERBS[event.kind] ? dim(`* ${oneLine(nameOf(after, event.author))} ${VERBS[event.kind]}`) : null;
  }
}

export function header(state, { self } = {}) {
  const people = participants.list(state).filter((p) => !p.left).map((p) => oneLine(p.name) + (p.id === self ? ' (you)' : ''));
  return `— ${oneLine(chatInfo.title(state) ?? 'chat')} · ${people.length} here: ${people.join(', ')}`;
}
