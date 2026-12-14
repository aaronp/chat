// Which page a room link opens: the WebGL one, or the HTML one (Safari and every iOS browser lose the WebGL context).
// Only room links ever redirect. `?view=html|webgl` forces either.
const SAFARI = /Safari\//, OTHER = /Chrome\/|Chromium\/|CriOS\/|FxiOS\/|Edg\//, IOS = /iPhone|iPad|iPod/;

export function chooseView({ search = '', hash = '', userAgent = '', hasWebGL = true }) {
  if (!/(^#|&)room=/.test(hash)) return 'webgl';
  const view = new URLSearchParams(search).get('view');
  if (view === 'html' || view === 'webgl') return view;
  return IOS.test(userAgent) || (SAFARI.test(userAgent) && !OTHER.test(userAgent)) || !hasWebGL ? 'html' : 'webgl';
}

export function htmlUrl(href) {
  return href.replace('webgl/Main.dc.html', 'html/Main.dc.html');
}
