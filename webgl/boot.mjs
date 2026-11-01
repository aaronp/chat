// Loads the engine, session and renderer, publishes them, and only then adds support.js: it mounts the page as soon as
// the document isn't loading, which can be before a module has run. If they fail to load the page still mounts, and
// says so (see `attach`). Dynamic imports, as a failed static one would stop this file before it could do that.
const mount = () => {
  const script = document.createElement('script');
  script.src = new URL('./support.js', import.meta.url).href;
  document.head.append(script);
};

Promise.all([import('../engine/index.mjs'), import('./session.mjs'), import('./chatgl.mjs')])
  .then(([engine, session]) => {
    globalThis.ChatEngine = engine;
    globalThis.ChatSession = Object.freeze({ createSession: session.createSession });
  })
  .catch((e) => console.error(e))
  .finally(mount);
