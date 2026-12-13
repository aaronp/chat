// Landing page wiring: index.html. The code goes to the chat page only through sessionStorage, never a link or storage on disk.
import { CODE_WARNING, DEFAULT_SERVER, DEFAULT_DB, prepareLanding, prepareRoom, randomPhrase, shareLink } from './transport/room-link.mjs';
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
// Enter in the room or code presses Create; in the name, Enter room.
$('room').onkeydown = (ev) => {
  const button = { 'room-phrase': 'create', 'room-code': 'create', 'room-name': 'enter' }[ev.target.id];
  if (ev.key !== 'Enter' || !button) return;
  ev.preventDefault();
  $(button).click();
};

// Two steps: the room, then your name with the share card under it. The stepper goes either way.
const show = (id) => {
  for (const [step, tab] of [['step-room', 'to-room'], ['step-name', 'to-name']]) {
    $(step).hidden = step !== id;
    if (step === id) $(tab).setAttribute('aria-current', 'step'); else $(tab).removeAttribute('aria-current');
  }
  $('room-error').textContent = '';
};

// The lock toggle shows the code field; hiding it clears the code.
$('code-toggle').onclick = () => {
  const on = $('code-row').hidden;
  $('code-row').hidden = !on;
  if (on) $('room-code').focus(); else { $('room-code').value = ''; lockIcon(); }
  $('code-toggle').setAttribute('aria-label', on ? 'Remove the code' : 'Add a code');
  $('code-toggle').setAttribute('aria-pressed', String(on));
};
// Locked while a code is typed, open (public) without one. (SVG elements have no .hidden, so set the attribute.)
const lockIcon = () => { const locked = !!$('room-code').value.trim(); $('ico-open').toggleAttribute('hidden', locked); $('ico-shut').toggleAttribute('hidden', !locked); };
$('room-code').oninput = lockIcon;
$('cog').onclick = () => { $('settings').hidden = !$('settings').hidden; $('cog').setAttribute('aria-expanded', String(!$('settings').hidden)); };

const form = () => ({ phrase: $('room-phrase').value, code: $('room-code').value, name: $('room-name').value, server: $('room-server').value, db: $('room-db').value });
let room; // prepareRoom's result, kept while the name step is up

$('create').onclick = $('to-name').onclick = () => {
  const r = prepareRoom(chatPage, form());
  if (r.error) { $('room-error').textContent = r.error; return; }
  room = r;
  $('opt-code').checked = false;
  $('opt-code-row').hidden = !r.room.code;
  $('opt-name-text').value = '';
  $('opts').hidden = true; $('opts-toggle').setAttribute('aria-expanded', 'false');
  show('step-name');
  renderShare();
  $('room-name').focus();
};
$('to-room').onclick = () => show('step-room');
$('opts-toggle').onclick = () => { $('opts').hidden = !$('opts').hidden; $('opts-toggle').setAttribute('aria-expanded', String(!$('opts').hidden)); };
$('name-help-toggle').onclick = () => { $('name-help').hidden = !$('name-help').hidden; $('name-help-toggle').setAttribute('aria-expanded', String(!$('name-help').hidden)); };
for (const id of ['opt-code', 'opt-name-text']) $(id).oninput = () => renderShare();

// The code is in the share link only when "Include the code" is on, and the warning stays up for as long as it is.
function renderShare() {
  const includeCode = $('opt-code').checked;
  const url = shareLink(chatPage, room.room, { includeCode, name: $('opt-name-text').value.trim() });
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
  const r = prepareLanding(chatPage, form());
  if (r.error) { $('room-error').textContent = r.error; return; }
  saveName(localStorage, r.name);
  sessionStorage.setItem('chat.handover', JSON.stringify(r.handover));
  location.href = r.link;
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
