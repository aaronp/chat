// Landing page wiring: index.html. The code goes to the chat page only through sessionStorage, never a link or storage on disk.
import { DEFAULT_SERVER, DEFAULT_DB, buildRoomLink, randomPhrase } from './transport/room-link.mjs';
import { createSavedChats, downloadChat } from './store/saved.mjs';
import { loadName, saveName } from './webgl/identity.mjs';

const $ = (id) => document.getElementById(id);
const chatPage = new URL('./webgl/Main.dc.html', location.href);

$('room-phrase').value = randomPhrase();
$('room-name').value = loadName(localStorage) ?? '';
$('room-server').value = DEFAULT_SERVER;
$('room-db').value = DEFAULT_DB;
$('room-gen').onclick = () => { $('room-phrase').value = randomPhrase(); };

$('room').onsubmit = (ev) => {
  ev.preventDefault();
  const phrase = $('room-phrase').value.trim(), code = $('room-code').value, name = $('room-name').value.trim();
  if (!phrase) return;
  saveName(localStorage, name);
  const link = buildRoomLink(chatPage, { phrase, needsCode: !!code, server: $('room-server').value.trim(), db: $('room-db').value.trim() });
  // room = the link's fragment without '#', which is what the chat page compares.
  sessionStorage.setItem('chat.handover', JSON.stringify({ room: new URL(link).hash.slice(1), code, fromLanding: true }));
  location.href = link;
};

// An IndexedDB failure shows here and leaves the rest of the page working.
async function renderSaved() {
  const ul = $('saved'), out = $('saved-error');
  try {
    const store = createSavedChats(indexedDB);
    ul.replaceChildren();
    const chats = await store.listChats();
    for (const c of chats) {
      const li = document.createElement('li');
      li.append(`${c.title || c.phrase} (${c.phrase}, saved ${new Date(c.savedAt).toLocaleString()}) `);
      const dl = document.createElement('button'), del = document.createElement('button');
      dl.textContent = 'Download';
      del.textContent = 'Delete';
      dl.onclick = async () => downloadChat(await store.loadChat(c.key), document);
      del.onclick = async () => { await store.deleteChat(c.key); renderSaved(); };
      li.append(dl, ' ', del);
      ul.append(li);
    }
    out.textContent = chats.length ? '' : 'No saved chats yet.';
  } catch (e) { out.textContent = e?.message ?? String(e); }
}
renderSaved();
