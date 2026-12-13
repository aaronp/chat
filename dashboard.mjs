// Landing page wiring: index.html. The code goes to the chat page only through sessionStorage, never a link or storage on disk.
import { CODE_WARNING, DEFAULT_SERVER, DEFAULT_DB, parseRoomLink, prepareLanding, randomPhrase, shareLink } from './transport/room-link.mjs';
import { toDataURL } from './vendor/qrcode.js';
import { createSavedChats, downloadChat } from './store/saved.mjs';
import { loadName, saveName } from './webgl/identity.mjs';

const $ = (id) => document.getElementById(id);
const chatPage = new URL('./webgl/Main.dc.html', location.href);

$('room-phrase').value = randomPhrase();
$('room-name').value = loadName(localStorage) ?? '';
$('room-server').value = DEFAULT_SERVER;
$('room-db').value = DEFAULT_DB;
$('room-gen').onclick = () => { $('room-phrase').value = randomPhrase(); };
$('room').onsubmit = (ev) => ev.preventDefault();
// Enter in a text field presses the visible step's main button.
$('room').onkeydown = (ev) => {
  if (ev.key !== 'Enter' || ev.target.type === 'checkbox' || ev.target.tagName !== 'INPUT') return;
  ev.preventDefault();
  document.querySelector('section:not([hidden]) > .primary, section:not([hidden]) .row > .primary')?.click();
};

const steps = ['step-room', 'step-name', 'step-share'];
const show = (id) => { for (const s of steps) $(s).hidden = s !== id; $('room-error').textContent = ''; };

// The lock toggle shows the code field; hiding it clears the code.
$('code-toggle').onclick = () => {
  const on = $('code-row').hidden;
  $('code-row').hidden = !on;
  if (!on) $('room-code').value = '';
  $('ico-open').hidden = on; $('ico-shut').hidden = !on;
  $('code-toggle').setAttribute('aria-label', on ? 'Remove the code' : 'Add a code');
  $('code-toggle').setAttribute('aria-pressed', String(on));
};
$('cog').onclick = () => { $('settings').hidden = !$('settings').hidden; $('cog').setAttribute('aria-expanded', String(!$('settings').hidden)); };

const form = () => ({ phrase: $('room-phrase').value, code: $('room-code').value, name: $('room-name').value, server: $('room-server').value, db: $('room-db').value });
let landing; // prepareLanding's result for the form, kept while the share card is up

$('create').onclick = () => { if ($('room-phrase').value.trim()) show('step-name'); else $('room-error').textContent = 'Type a room first.'; };
$('name-back').onclick = () => show('step-room');
$('share-back').onclick = () => show('step-room');
$('name-next').onclick = () => {
  const r = prepareLanding(chatPage, form());
  if (r.error) { $('room-error').textContent = r.error; return; }
  landing = r;
  const hasCode = !!r.handover.code;
  $('opt-code').checked = false; $('opt-name').checked = false;
  $('opt-code-row').hidden = !hasCode;
  $('opt-name-text').value = '';
  $('opts').hidden = true; $('opts-toggle').setAttribute('aria-expanded', 'false');
  show('step-share');
  renderShare();
};
$('opts-toggle').onclick = () => { $('opts').hidden = !$('opts').hidden; $('opts-toggle').setAttribute('aria-expanded', String(!$('opts').hidden)); };
for (const id of ['opt-code', 'opt-name', 'opt-name-text']) $(id).oninput = () => renderShare();

// The code is in the share link only when "Include the code" is on, and the warning stays up for as long as it is.
function renderShare() {
  const includeCode = $('opt-code').checked;
  const { link } = parseRoomLink(new URL(landing.link).hash);
  const url = shareLink(chatPage, { ...link, code: landing.handover.code }, { includeCode, name: $('opt-name').checked ? $('opt-name-text').value.trim() : '' });
  $('share-link').textContent = url;
  $('copied').textContent = '';
  $('share-warning').hidden = !includeCode;
  $('share-warning').textContent = includeCode ? CODE_WARNING : '';
  $('share-qr').hidden = true;
  toDataURL(url).then((src) => { if ($('share-link').textContent === url) { $('share-qr').src = src; $('share-qr').hidden = false; } }, () => {});
}
$('copy').onclick = async () => {
  try { await navigator.clipboard.writeText($('share-link').textContent); $('copied').textContent = 'Copied'; }
  catch (e) { $('room-error').textContent = e?.message ?? String(e); }
};
$('enter').onclick = () => {
  saveName(localStorage, landing.name);
  sessionStorage.setItem('chat.handover', JSON.stringify(landing.handover));
  location.href = landing.link;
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
      dl.type = del.type = 'button';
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
