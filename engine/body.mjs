// Parses what someone typed into a message body: text | emoji | link | poll. Copied from webgl/chatgl.js, which keeps its own copy until Task 11.
function graphemes(s) {
  if (typeof Intl === 'undefined' || typeof Intl.Segmenter !== 'function') throw new Error('this browser lacks Intl.Segmenter, which the chat engine needs to split emoji correctly');
  return Array.from(new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(s), (x) => x.segment);
}
const URL_RE = /\bhttps?:\/\/[^\s<>"]+/i;
const EMOJI_ONLY_RE = /^(?:\p{Extended_Pictographic}|\p{Emoji_Modifier}|\p{Regional_Indicator}|️|‍|\s)+$/u;
// The one emoji a trimmed string is, or null. Used for reactions.
export function singleEmoji(raw) {
  const g = graphemes(raw.trim());
  return g.length === 1 && EMOJI_ONLY_RE.test(g[0]) ? g[0] : null;
}
function titleFromUrl(u, domain) {
  const segs = u.pathname.split('/').filter((s) => s.length > 0);
  if (segs.length === 0) return domain;
  const last = decodeURIComponent(segs[segs.length - 1]).replace(/\.[a-z0-9]{1,5}$/i, '').replace(/[-_+]+/g, ' ').trim();
  if (!last) return domain;
  return last.charAt(0).toUpperCase() + last.slice(1);
}
/** Pure. Classifies raw text into text | emoji | link | poll. Throws on malformed commands. */
export function parseBody(raw) {
  const text = raw.trim();
  if (!text) throw new Error('message is empty');
  if (/^\/poll\b/i.test(text)) {
    const parts = text.slice(5).split('|').map((s) => s.trim());
    if (parts.length < 3) throw new Error('a poll needs a question and at least two options, e.g. "/poll Lunch? | Ramen | Tacos"');
    if (parts.length > 5) throw new Error('polls take at most 4 options');
    parts.forEach((p, i) => { if (!p) throw new Error(i === 0 ? 'the poll question is empty' : `poll option ${i} is empty`); });
    return Object.freeze({ kind: 'poll', text: '', link: null, poll: Object.freeze({ question: parts[0], options: Object.freeze(parts.slice(1)) }) });
  }
  if (text.startsWith('/')) throw new Error(`unknown command ${text.split(/\s/)[0]} — the only command is /poll`);
  const m = URL_RE.exec(text);
  if (m) {
    let u;
    try { u = new URL(m[0]); } catch (e) { throw new Error(`"${m[0]}" is not a valid link`); }
    const domain = u.hostname.replace(/^www\./, '');
    return Object.freeze({ kind: 'link', text: text.replace(m[0], '').replace(/\s+/g, ' ').trim(), poll: null, link: Object.freeze({ url: m[0], domain, title: titleFromUrl(u, domain) }) });
  }
  if (EMOJI_ONLY_RE.test(text)) {
    const g = graphemes(text.replace(/\s+/g, ''));
    if (g.length >= 1 && g.length <= 3) return Object.freeze({ kind: 'emoji', text: g.join(''), link: null, poll: null });
  }
  return Object.freeze({ kind: 'text', text, link: null, poll: null });
}
