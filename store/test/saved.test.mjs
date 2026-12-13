import test from 'node:test';
import assert from 'node:assert/strict';
import { createSavedChats, savedKey, downloadChat } from '../saved.mjs';

// Minimal in-memory IndexedDB: open/onupgradeneeded, transaction/objectStore, put/get/getAll/delete.
function fakeIndexedDB() {
  const stores = {};
  const req = (fn) => {
    const r = {};
    queueMicrotask(() => { try { r.result = fn(); r.onsuccess?.({ target: r }); } catch (e) { r.error = e; r.onerror?.({ target: r }); } });
    return r;
  };
  const db = {
    createObjectStore(name, { keyPath }) { stores[name] = { keyPath, rows: new Map() }; },
    transaction(name) {
      const s = stores[name];
      return { objectStore: () => ({
        put: (v) => req(() => { s.rows.set(v[s.keyPath], structuredClone(v)); }),
        get: (k) => req(() => structuredClone(s.rows.get(k))),
        getAll: () => req(() => [...s.rows.values()].map((v) => structuredClone(v))),
        delete: (k) => req(() => { s.rows.delete(k); }),
      }) };
    },
  };
  return { stores, open() {
    const r = {};
    queueMicrotask(() => {
      r.result = db;
      if (!stores.chats) r.onupgradeneeded?.({ target: r });
      r.onsuccess?.({ target: r });
    });
    return r;
  } };
}

const rec = (o = {}) => ({ key: savedKey('addr', 'c1'), title: 'Lunch plans', phrase: 'amber-otter-42', needsCode: true,
  server: 'ws://x', db: 'd', savedAt: 100, self: 'me', events: [{ type: 'a' }], ...o });

test('save then load round-trips; same key overwrites', async () => {
  const s = createSavedChats(fakeIndexedDB());
  await s.saveChat(rec());
  assert.deepEqual(await s.loadChat(rec().key), rec());
  await s.saveChat(rec({ title: 'New' }));
  assert.equal((await s.loadChat(rec().key)).title, 'New');
  assert.equal(await s.loadChat('nope'), null);
});

test('different chat ids in one room are both kept', async () => {
  const s = createSavedChats(fakeIndexedDB());
  assert.equal(savedKey('addr', undefined), 'addr:');
  await s.saveChat(rec({ key: savedKey('addr', 'c1') }));
  await s.saveChat(rec({ key: savedKey('addr', 'c2') }));
  assert.equal((await s.listChats()).length, 2);
});

test('listChats is newest first without events; deleteChat removes', async () => {
  const s = createSavedChats(fakeIndexedDB());
  await s.saveChat(rec({ key: 'a:', savedAt: 1 }));
  await s.saveChat(rec({ key: 'b:', savedAt: 3 }));
  await s.saveChat(rec({ key: 'c:', savedAt: 2 }));
  const l = await s.listChats();
  assert.deepEqual(l.map((c) => c.key), ['b:', 'c:', 'a:']);
  assert.ok(l.every((c) => !('events' in c)));
  await s.deleteChat('b:');
  assert.equal(await s.loadChat('b:'), null);
});

test('saveChat never stores a code', async () => {
  const idb = fakeIndexedDB();
  const s = createSavedChats(idb);
  await s.saveChat({ ...rec(), code: 'x' });
  assert.ok(!('code' in idb.stores.chats.rows.get(rec().key)));
});

test('downloadChat names the file from title and date', () => {
  let a, revoked;
  const doc = { createElement: () => (a = { click() { this.clicked = true; } }) };
  const URL_ = globalThis.URL, cou = URL_.createObjectURL, rou = URL_.revokeObjectURL;
  URL_.createObjectURL = () => 'blob:x'; URL_.revokeObjectURL = (u) => { revoked = u; };
  try {
    downloadChat(rec({ savedAt: Date.UTC(2026, 11, 13, 12) }), doc);
  } finally { URL_.createObjectURL = cou; URL_.revokeObjectURL = rou; }
  assert.equal(a.download, 'Lunch-plans-2026-12-13.json');
  assert.equal(a.href, 'blob:x');
  assert.ok(a.clicked);
  assert.equal(revoked, 'blob:x');
});
