// Which page a room link opens: the WebGL one, or the HTML one (Safari and every iOS browser lose the WebGL context).
// Only room links ever redirect. `?view=html|webgl` forces either. A narrow window (a phone, or a desktop window
// resized down) gets the list too: the HTML page goes one column below the same 600px.
// CriOS/FxiOS/EdgiOS exist only on iOS, where iPadOS in desktop mode sends a Macintosh UA.
const SAFARI = /Safari\//, OTHER = /Chrome\/|Chromium\/|Edg\//, IOS = /iPhone|iPad|iPod|CriOS\/|FxiOS\/|EdgiOS\//;

/** Whether the WebGL page works in this browser: WebGL, and not Safari or iOS. */
export function webglWorks(userAgent, hasWebGL) {
  return hasWebGL && !IOS.test(userAgent) && !(SAFARI.test(userAgent) && !OTHER.test(userAgent));
}

export const NARROW = '(max-width: 599.98px)'; // the inverse of WIDE in html/Main.dc.html

export function chooseView({ search = '', hash = '', userAgent = '', hasWebGL = true, narrow = false }) {
  if (!/(^#|&)room=/.test(hash)) return 'webgl';
  const view = new URLSearchParams(search).get('view');
  if (view === 'html' || view === 'webgl') return view;
  return webglWorks(userAgent, hasWebGL) && !narrow ? 'webgl' : 'html';
}

export function htmlUrl(href) {
  return href.replace('webgl/Main.dc.html', 'html/Main.dc.html');
}

export function webglUrl(href) {
  return href.replace('html/Main.dc.html', 'webgl/Main.dc.html');
}
