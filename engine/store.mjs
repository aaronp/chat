import { apply, initialState } from './chat.mjs';

// In-memory bus: delivers synchronously, in publish order, to joiners in join order. An event published while another
// is being delivered waits until the current one has reached everyone, so every chat sees one order.
export function createBus() {
  const listeners = new Set();
  const queue = [];
  let delivering = false;
  return {
    publish(event) {
      queue.push(event);
      if (delivering) return;
      delivering = true;
      try {
        while (queue.length) {
          const e = queue.shift();
          for (const fn of [...listeners]) if (listeners.has(fn)) fn(e);
        }
      } finally { delivering = false; }
    },
    join(onEvent) {
      const fn = (e) => onEvent(e);
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
}

// A host's handle on one chat. State changes only when an event comes back from the bus, in bus order.
export function createChat({ chat, bus, newId, now }) {
  let state = initialState();
  const events = [];
  const subscribers = new Set();
  bus.join((event) => {
    const before = state;
    state = apply(state, event);
    events.push(event);
    for (const fn of [...subscribers]) fn(event, before, state);
  });
  return {
    state: () => state,
    events: () => events.slice(),
    send: (event) => bus.publish(event),
    subscribe(fn) { subscribers.add(fn); return () => subscribers.delete(fn); },
    ctx: { chat, newId, now },
  };
}
