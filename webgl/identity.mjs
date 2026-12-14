// The person's device identity and name, and the landing-page handover. Storage and key helpers are injected.
const KEY = 'chat.key', NAME = 'chat.name', HANDOVER = 'chat.handover';

export function loadChatKey(storage, { generate, isValid }) {
  const saved = storage.getItem(KEY);
  if (saved !== null && isValid(saved)) return saved;
  const key = generate();
  storage.setItem(KEY, key);
  return key;
}

export const loadName = (storage) => storage.getItem(NAME);
export const saveName = (storage, name) => storage.setItem(NAME, name);

// For the next page in this tab only (sessionStorage), read once and removed by takeHandover.
export const giveHandover = (session, fragment, code) => session.setItem(HANDOVER, JSON.stringify({ room: fragment, code }));

// Read once: it is removed even when it belongs to another room.
export function takeHandover(session, fragment) {
  const raw = session.getItem(HANDOVER);
  if (raw === null) return null;
  session.removeItem(HANDOVER);
  try {
    const h = JSON.parse(raw);
    return h.room === fragment ? { code: h.code, fromLanding: h.fromLanding === true } : null;
  } catch { return null; }
}
