// Loads the engine, session and renderer, publishes them, and only then adds support.js: it mounts the page as soon as
// the document isn't loading, which can be before a module has run. If they fail to load the page still mounts, and
// says so (see `attach`). Dynamic imports, as a failed static one would stop this file before it could do that.
// The relay transport loads only for a relay link, so the demo never loads its bundle; if it fails, the page says so.
const mount = () => {
  const script = document.createElement('script');
  script.src = new URL('./support.js', import.meta.url).href;
  document.head.append(script);
};

Promise.all([import('../engine/index.mjs'), import('./session.mjs'), import('./chatgl.mjs'), import('../transport/relay-link.mjs'), import('./entry.mjs')])
  .then(async ([engine, session, , links, entry]) => {
    globalThis.ChatEngine = engine;
    globalThis.ChatSession = Object.freeze({ createSession: session.createSession });
    globalThis.ChatEntry = entry;
    globalThis.ChatRoute = links.parseLink(location.search);
    if (globalThis.ChatRoute.kind !== 'relay') return;
    const relay = await import('../transport/relay.mjs');
    globalThis.ChatRelay = Object.freeze({ connectRelay: relay.connectRelay, buildLink: links.buildLink, addressKey: links.addressKey });
  })
  .catch((e) => console.error(e))
  .finally(mount);
