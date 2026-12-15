// Loads the engine, session and renderer, publishes them, and only then adds support.js: it mounts the page as soon as
// the document isn't loading, which can be before a module has run. If they fail to load the page still mounts, and
// says so (see `attach`). Dynamic imports, as a failed static one would stop this file before it could do that.
// The room transport loads only for a room link, so the demo never loads its bundle; if it fails, the page says so.
const mount = () => {
  const script = document.createElement('script');
  script.src = new URL('./support.js', import.meta.url).href;
  document.head.append(script);
};

// Decided before anything else loads, so the renderer never loads on a page that redirects. Same tab, so the
// room code handed over in sessionStorage goes with it.
let redirecting = false;
const redirect = import('./view-route.mjs').then((v) => {
  let hasWebGL = false;
  try { hasWebGL = !!document.createElement('canvas').getContext('webgl2'); } catch {}
  // Only when the address names this page: on any other path the replace would reload it forever.
  const narrow = matchMedia(v.NARROW);
  const toHtml = () => v.chooseView({ search: location.search, hash: location.hash, userAgent: navigator.userAgent, hasWebGL, narrow: narrow.matches }) === 'html' && v.htmlUrl(location.href) !== location.href;
  const to = toHtml();
  if (to) { redirecting = true; location.replace(v.htmlUrl(location.href)); }
  // Resized down to phone width in a room (without ?view=webgl): carry on in the list.
  else narrow.addEventListener('change', () => { if (toHtml()) { globalThis.ChatHandOver?.(); location.replace(v.htmlUrl(location.href)); } });
  return { to, v };
});

redirect.then(({ to, v }) => to ? null : Promise.all([import('../engine/index.mjs'), import('./session.mjs'), import('./chatgl.mjs'), import('../transport/room-link.mjs'), import('./entry.mjs'), import('./room-host.mjs')]).then((m) => ({ m, v })))
  .then(async (r) => {
    if (!r) return;
    const [engine, session, , links, entry, host] = r.m;
    globalThis.ChatViewRoute = Object.freeze({ htmlUrl: r.v.htmlUrl });
    globalThis.ChatEngine = engine;
    globalThis.ChatSession = Object.freeze({ createSession: session.createSession });
    globalThis.ChatEntry = entry;
    // Loaded for every link, not with ChatRoom, so a bad room link's message also comes from the host.
    globalThis.ChatRoomHost = host.createRoomHost;
    globalThis.ChatRoute = links.parseRoomLink(location.hash);
    if (globalThis.ChatRoute.kind !== 'room') return;
    const { room, identity } = await host.loadRoom();
    globalThis.ChatIdentity = identity;
    globalThis.ChatRoom = room;
  })
  .catch((e) => console.error(e))
  .finally(() => { if (!redirecting) mount(); });
