// Saved chats on the device. A record never holds the room code: only these fields are copied.
const FIELDS = ['key', 'title', 'phrase', 'needsCode', 'server', 'db', 'savedAt', 'self', 'events'];

export const savedKey = (roomAddress, chatId) => `${roomAddress}:${chatId ?? ''}`;

export function createSavedChats(indexedDB) {
  const open = new Promise((resolve, reject) => {
    const r = indexedDB.open('circle-chat', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('chats', { keyPath: 'key' });
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
  const run = async (mode, fn) => {
    const db = await open;
    return new Promise((resolve, reject) => {
      const r = fn(db.transaction('chats', mode).objectStore('chats'));
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
  };
  return {
    async saveChat(chat) {
      const rec = Object.fromEntries(FIELDS.map((f) => [f, chat[f]]));
      await run('readwrite', (s) => s.put(rec));
    },
    async listChats() {
      const all = await run('readonly', (s) => s.getAll());
      return all.map(({ events, ...rest }) => rest).sort((a, b) => b.savedAt - a.savedAt);
    },
    async loadChat(key) { return (await run('readonly', (s) => s.get(key))) ?? null; },
    async deleteChat(key) { await run('readwrite', (s) => s.delete(key)); },
  };
}

export function downloadChat(chat, doc = document) {
  const name = `${chat.title || chat.phrase}-${new Date(chat.savedAt).toISOString().slice(0, 10)}.json`
    .replace(/[^\w.-]+/g, '-');
  const url = URL.createObjectURL(new Blob([JSON.stringify(chat, null, 2)], { type: 'application/json' }));
  const a = doc.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}
