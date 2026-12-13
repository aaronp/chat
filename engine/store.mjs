import { apply, initialState } from './chat.mjs';
import * as chatInfo from './chatinfo.mjs';

export const encodeEvent = (event) => new TextEncoder().encode(JSON.stringify(event));

// The event a payload carries, or null if it isn't UTF-8 JSON (a JSON `null` counts as dropped too). Whether it is a good event is for `apply` to say.
export function decodeEvent(payload) {
  try { return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(payload)); } catch { return null; }
}

// A host's handle on one chat. State changes only when a payload comes back from the transport, in its order.
// A payload that isn't JSON, or whose author isn't the transport's sender (when it names one), is kept in `dropped()` and skipped; anything else goes to `apply`, which records bad events.
export function createChat({ chat = null, transport, newId, now }) {
  let state = initialState();
  const events = [];
  const dropped = [];
  const subscribers = new Set();
  let onReady, onLost;
  const ready = new Promise((resolve) => { onReady = resolve; });
  const lost = new Promise((resolve) => { onLost = resolve; });
  const stop = transport.subscribe({
    onPayload(payload, sender) {
      const event = decodeEvent(payload);
      if (event === null) { dropped.push({ payload, reason: 'not JSON' }); return; }
      if (sender !== undefined && event.author !== sender) { dropped.push({ payload, reason: 'author does not match sender' }); return; }
      const before = state;
      state = apply(state, event);
      events.push(event);
      for (const fn of [...subscribers]) fn(event, before, state);
    },
    onReady,
    onLost,
  });
  return {
    state: () => state,
    events: () => events.slice(),
    dropped: () => dropped.slice(),
    send: (event) => transport.send(encodeEvent(event)),
    subscribe(fn) { subscribers.add(fn); return () => subscribers.delete(fn); },
    // The chat ID is the replayed one once `chat.created` has folded in, else the one given (the demo has none).
    ctx: { get chat() { return chatInfo.id(state) ?? chat; }, newId, now },
    ready,
    lost,
    close() { stop(); transport.close(); },
  };
}
