// A room chat's lifecycle, with no DOM and no React: its code if needed, connect, then decide what to show from the
// replayed chat (entry.mjs) until this person has a seat; then the share link and the saved chat. Each page renders
// from `state()` and calls the methods. Everything the browser owns (storage, the address bar, the relay client) is
// injected, so tests run it on the in-memory transport.
import { chatInfo } from '../engine/index.mjs';
import { webglUrl } from './view-route.mjs';

export function createRoomHost({ route, storage, location, replaceHash, room: R, identity: I, entry, createSession, newChatId, maxSeats }) {
  const listeners = new Set();
  const st = { phase: 'loading', entry: null, reason: null, joining: false, entryError: null, error: null, self: null, limits: null, share: null };
  let link = null, signer = null, me = null, fromLanding = false, linkName = '', ready = false, autoJoined = false, rejoined = false, transport = null;
  let code = ''; // the code, kept only here (for Share's "Include the code"): never in storage, a saved chat or a log
  let shareOpts = { includeCode: false, name: '' };
  const host = { session: null };

  const notify = () => { for (const fn of [...listeners]) fn(); };
  const set = (patch) => { Object.assign(st, patch); notify(); };
  const failed = (why) => set({ phase: 'failed', reason: why, entry: null });

  // hasCode says whether Share may offer "Include the code"; the code itself never leaves this closure but in a link.
  host.state = () => ({ ...st, hasCode: !!code });
  host.subscribe = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };
  host.clearError = () => { if (st.error !== null) set({ error: null }); };

  host.open = () => {
    // Bail-outs before takeHandover must not leave the code behind.
    const bail = (why) => { storage.session.removeItem('chat.handover'); failed(why); };
    if (route.kind === 'invalid') { bail('This chat link doesn’t work: ' + route.reason + '.'); return; }
    if (!R || !I) { bail('The relay client did not load, so this chat cannot open.'); return; }
    // Read once and removed: after a reload there is none, so a coded room asks for its code again.
    const handover = I.takeHandover(storage.session, location.hash.slice(1));
    const isValid = (k) => { try { return /^0x[0-9a-f]{64}$/i.test(k) && !!R.privateKeySigner(k).address; } catch { return false; } };
    signer = R.privateKeySigner(I.loadChatKey(storage.local, { generate: R.generatePrivateKey, isValid }));
    me = signer.address.toLowerCase();
    // An invite link's code and name are read once, then taken out of the address bar and the route.
    const { code: linkCode, name } = route.link;
    if (linkCode || name) replaceHash(R.stripInvite(location.hash));
    link = route.link = { ...route.link, code: '', name: '' };
    // A link's name is for this room only (never saved to chat.name), trimmed and cut to the engine's 16 characters.
    linkName = name.trim().slice(0, 16).replace(/[\uD800-\uDBFF]$/, '');
    fromLanding = !!handover && handover.fromLanding;
    const c = handover && handover.code ? handover.code : linkCode;
    if (link.needsCode && !c) { set({ phase: 'code' }); return; }
    connect(c);
  };

  // The typed code goes straight to the connection; the page clears its field.
  host.submitCode = (typed) => {
    const c = (typed || '').trim();
    if (!c) { set({ entryError: 'Type the code first.' }); return; }
    set({ entryError: null });
    connect(c);
  };

  // The code lives only in this call, the transport and `code`: never in storage, a saved chat or a log, and in a link only when Share opts in.
  function connect(c) {
    code = c || '';
    const fail = (e) => failed('Could not open this chat: ' + e.message + '.');
    set({ phase: 'loading', entry: null });
    const connecting = R.connectRoom({ ...link, code: code || undefined, identity: signer });
    Promise.all([connecting, R.roomLimits(link).catch(() => null)]).then(([t, l]) => {
      transport = t; st.limits = l;
      // A new chat ID, used only if this person starts the chat: once chat.created has folded, its ID wins.
      const session = createSession({ seed: 7, epochMs: Date.now(), transport: t, chatId: newChatId() });
      // Before awaiting anything: `lost` is told only to the listeners present when it happens.
      session.listen({
        // A join in flight decides the entry screen itself once it has folded.
        changed: () => { if (!st.self && !st.joining) showEntry(); else notify(); },
        error: (why) => set({ error: why }),
        // Lost before the history arrived: the chat never opened, so say why and offer the landing page.
        lost: (why) => (ready ? set({ phase: 'lost', reason: why }) : fail(new Error(why))),
      });
      host.session = session;
      session.ready.then(() => { ready = true; showEntry(); });
      showEntry();
    }, (e) => { connecting.then((x) => x.close(), () => {}); fail(e); });
  }

  function showEntry() {
    if (st.self) { notify(); return; } // seated: the entry screens are over
    const chat = host.session.chat;
    const scr = entry.entryScreen(chat.state(), {
      ready, maxSeats, self: me, fromLanding,
      empty: chat.events().length === 0 && chat.dropped().length === 0,
      // Only a link's name or the landing page's name joins by itself, and only once: a refusal brings the prompt.
      savedName: autoJoined ? null : linkName || (fromLanding ? I.loadName(storage.local) : null),
    });
    if (scr.screen === 'seated') { seat(scr); return; }
    if (scr.screen === 'auto-join') { autoJoined = true; step(host.session.join(scr.name, me)); }
    // Once only: if someone else started it meanwhile, the next screen is theirs to join.
    if (scr.screen === 'auto-start') { autoJoined = true; step(host.session.startChat(link.phrase, me, scr.name)); }
    // A join's own echo can seat this person before its promise resolves (the in-memory transport delivers at once).
    if (st.self) return;
    set({ phase: st.phase === 'lost' || st.phase === 'failed' ? st.phase : scr.screen === 'loading' ? 'loading' : 'entry', entry: scr });
  }

  function seat(scr) {
    host.session.setSelf(scr.self);
    // Back after Exit chat: say so, once (the seat, colour and name were kept).
    const p = host.session.chat.state().participants.byId[scr.self];
    if (p && p.left && !rejoined) { rejoined = true; host.session.join(p.name, scr.self); }
    Object.assign(st, { self: scr.self, entry: scr, phase: st.phase === 'lost' ? 'lost' : 'seated' });
    host.setShare({ includeCode: false, name: '' });
  }

  // A join or start in flight: resolves to { id } or { error }, then the entry screen is decided again.
  function step(pending) {
    set({ joining: true, entryError: null });
    pending.then((out) => {
      Object.assign(st, { joining: false, entryError: out.error === undefined ? null : out.error });
      showEntry();
    });
  }

  host.join = (name) => {
    const n = (name || '').trim();
    if (!n) { set({ entryError: 'Type your name first.' }); return; }
    step(host.session.join(n, me));
  };

  // Starts the chat titled `title` (the phrase if not given) and joins it as `name`.
  host.start = (name, title = link.phrase) => {
    const t = (title || '').trim();
    if (!t) { set({ entryError: 'Type a title first.' }); return; }
    step(host.session.startChat(t, me, (name || '').trim()));
  };

  // The share link and its QR code: private=1 when it has a code, the code itself only if opted in. Always the WebGL
  // page's address, from either page: its redirect sends Safari and iOS on to the HTML one.
  host.setShare = (opts) => {
    shareOpts = { ...shareOpts, ...opts };
    const url = R.shareLink(webglUrl(location.href.split(/[?#]/)[0]), { ...link, code }, { includeCode: shareOpts.includeCode, name: shareOpts.name.trim() });
    set({ share: { link: url, qr: null, includeCode: shareOpts.includeCode, name: shareOpts.name } });
    R.toDataURL(url).then((qr) => { if (st.share.link === url) set({ share: { ...st.share, qr } }); }, () => {});
  };

  // The chat as a SavedChat: the events folded so far, keyed by room and chat ID. Never the code.
  host.savedChat = () => {
    const state = host.session.chat.state();
    const { phrase, needsCode, server, db } = link;
    return { key: R.savedKey(transport.address, chatInfo.id(state)), title: chatInfo.title(state), phrase, needsCode, server, db, savedAt: Date.now(), self: me, events: host.session.chat.events() };
  };

  // Exit chat: say this person left, waiting at most `ms` for the relay before the page goes; never fails.
  host.leave = (ms = 1500) => {
    const s = host.session;
    if (!s || !st.self) return Promise.resolve();
    return Promise.race([s.leaveChat().catch(() => {}), new Promise((r) => setTimeout(r, ms))]);
  };

  // Switching page (WebGL → list) in this tab: the next page takes the code once, so it isn't asked again.
  host.handOver = () => { if (code) I.giveHandover(storage.session, location.hash.slice(1), code); };
  host.close = () => { listeners.clear(); if (host.session) host.session.chat.close(); else if (transport) transport.close(); };

  return host;
}

/** The browser's room glue for `room` and `identity` above, loaded only for a room link (the relay client is large). */
export async function loadRoom() {
  const [room, links, identity, saved, qr] = await Promise.all([import('../transport/room.mjs'), import('../transport/room-link.mjs'), import('./identity.mjs'), import('../store/saved.mjs'), import('../vendor/qrcode.js')]);
  return {
    identity,
    room: Object.freeze({
      connectRoom: room.connectRoom, roomLimits: room.roomLimits, shareLink: links.shareLink, stripInvite: links.stripInvite, CODE_WARNING: links.CODE_WARNING,
      privateKeySigner: room.privateKeySigner, generatePrivateKey: room.generatePrivateKey,
      createSavedChats: saved.createSavedChats, downloadChat: saved.downloadChat, savedKey: saved.savedKey, toDataURL: qr.toDataURL,
    }),
  };
}
