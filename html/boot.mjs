// Loads the engine, session, list view and room glue, publishes them, and only then adds support.js (see
// ../webgl/boot.mjs for why). No renderer: this page is the message list. If anything fails to load the page still
// mounts and says so. The room transport loads only for a room link.
const mount = () => {
  const script = document.createElement('script');
  script.src = new URL('../webgl/support.js', import.meta.url).href;
  document.head.append(script);
};

Promise.all([import('../engine/index.mjs'), import('../webgl/session.mjs'), import('../webgl/stage-model.mjs'), import('../webgl/list-view.mjs'),
  import('../transport/room-link.mjs'), import('../webgl/entry.mjs'), import('../webgl/room-host.mjs')])
  .then(async ([engine, session, stage, list, links, entry, host]) => {
    globalThis.ChatEngine = engine;
    globalThis.ChatSession = Object.freeze({ createSession: session.createSession });
    globalThis.ChatList = Object.freeze({ listView: list.listView, seatLevel: stage.seatLevel, levelView: stage.levelView, livesOf: stage.livesOf, FADE: stage.FADE, MAX_SEATS: stage.MAX_SEATS });
    globalThis.ChatEntry = entry;
    globalThis.ChatRoomHost = host.createRoomHost;
    // "Table view" back on the WebGL page, where it works: not on iOS (every browser there is Safari underneath).
    let hasWebGL = false;
    try { hasWebGL = !!document.createElement('canvas').getContext('webgl2'); } catch {}
    globalThis.ChatCanTable = hasWebGL && !/iPhone|iPad|iPod/.test(navigator.userAgent);
    globalThis.ChatRoute = links.parseRoomLink(location.hash);
    if (globalThis.ChatRoute.kind !== 'room') return;
    const [room, identity, saved, qr] = await Promise.all([import('../transport/room.mjs'), import('../webgl/identity.mjs'), import('../store/saved.mjs'), import('../vendor/qrcode.js')]);
    globalThis.ChatIdentity = identity;
    globalThis.ChatRoom = Object.freeze({
      connectRoom: room.connectRoom, roomLimits: room.roomLimits, shareLink: links.shareLink, stripInvite: links.stripInvite, CODE_WARNING: links.CODE_WARNING,
      privateKeySigner: room.privateKeySigner, generatePrivateKey: room.generatePrivateKey,
      createSavedChats: saved.createSavedChats, downloadChat: saved.downloadChat, savedKey: saved.savedKey, toDataURL: qr.toDataURL,
    });
  })
  .catch((e) => console.error(e))
  .finally(mount);
