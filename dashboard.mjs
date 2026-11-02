// Dashboard wiring: forms in index.html. relay.mjs loads on demand so a failed vendor bundle leaves the demo links working.
import { DEFAULT_SERVER, DEFAULT_DB, addressKey, buildLink, parseJoinInput, randomRelayId } from './transport/relay-link.mjs';
import { commands, initialState, newId } from './engine/index.mjs';
import { createChat, decodeEvent } from './engine/store.mjs';
import { nameKey } from './webgl/entry.mjs';

const $ = (id) => document.getElementById(id);
const chatPage = new URL('./webgl/Main.dc.html', location.href);
const relay = () => import('./transport/relay.mjs');
const show = (id, msg) => { $(id).textContent = msg ?? ''; };
const message = (e) => e?.message ?? String(e);

$('start-group').value = randomRelayId('g');
$('start-topic').value = randomRelayId('c');
for (const id of ['start-server', 'join-server']) $(id).value = DEFAULT_SERVER;
for (const id of ['start-db', 'join-db']) $(id).value = DEFAULT_DB;

$('start').onsubmit = async (ev) => {
  ev.preventDefault();
  show('start-error');
  const link = { server: $('start-server').value.trim(), db: $('start-db').value.trim(), group: $('start-group').value.trim(), topic: $('start-topic').value.trim() };
  try {
    // Checked against an empty chat first, so a bad title is refused before anything is provisioned.
    const input = { author: newId(), title: $('start-title').value.trim() };
    const check = commands.createdChat(initialState(), input, { chat: newId(), newId, now: Date.now });
    if (check.error) return show('start-error', check.error);
    const { connectRelay, provision } = await relay();
    await provision(link);
    const chat = createChat({ chat: newId(), transport: await connectRelay(link), newId, now: Date.now });
    try {
      const r = commands.createdChat(chat.state(), input, chat.ctx);
      if (r.error) return show('start-error', r.error);
      await chat.send(r.event);
    } finally { chat.close(); }
    sessionStorage.setItem(nameKey(addressKey(link)), $('start-name').value.trim());
    location.href = buildLink(chatPage, link);
  } catch (e) { show('start-error', message(e)); }
};

$('join').onsubmit = (ev) => {
  ev.preventDefault();
  const r = parseJoinInput($('join-input').value, { server: $('join-server').value.trim(), db: $('join-db').value.trim() });
  if (r.kind === 'relay') location.href = buildLink(chatPage, r.link);
  else show('join-error', r.reason ?? 'expected a link or group.topic');
};

$('list').onsubmit = async (ev) => {
  ev.preventDefault();
  show('list-error');
  const out = $('list-out');
  out.replaceChildren();
  const server = $('join-server').value.trim(), db = $('join-db').value.trim(), group = $('list-group').value.trim();
  try {
    for (const { topic, firstPayload } of await (await relay()).listChats({ server, db, group })) {
      const e = firstPayload && decodeEvent(firstPayload);
      const a = document.createElement('a');
      a.href = buildLink(chatPage, { server, db, group, topic });
      a.textContent = e?.kind === 'chat.created' && e.data?.title ? e.data.title : topic;
      const li = document.createElement('li');
      li.append(a);
      out.append(li);
    }
    if (!out.children.length) show('list-error', 'no chats in this group');
  } catch (e) { show('list-error', message(e)); }
};
