// In-memory transport: one hub is one address. Order is fixed at `send`. Not held, delivery is synchronous, and a send
// made while a payload is being delivered waits until that payload has reached everyone. Held, payloads wait for `release`.
export function createMemoryHub({ held = false } = {}) {
  const history = [];
  const pending = [];
  const subscribers = new Set();
  let delivering = false;

  function drain(limit) {
    if (delivering) return;
    delivering = true;
    try {
      while (pending.length && limit-- > 0) {
        const item = pending.shift();
        history.push(item);
        for (const s of [...subscribers]) if (subscribers.has(s)) s.onPayload(item.payload, item.sender);
      }
    } finally { delivering = false; }
  }

  return {
    release: (n = Infinity) => drain(n),
    connect({ sender } = {}) {
      const mine = new Set();
      return {
        sender,
        send(payload) {
          pending.push({ payload: payload.slice(), sender });
          if (!held) drain(Infinity);
          return Promise.resolve();
        },
        subscribe({ onPayload, onReady }) {
          const s = { onPayload };
          for (const h of history.slice()) onPayload(h.payload, h.sender);
          subscribers.add(s);
          mine.add(s);
          onReady?.();
          return () => { subscribers.delete(s); mine.delete(s); };
        },
        close() { for (const s of mine) subscribers.delete(s); mine.clear(); },
      };
    },
  };
}
