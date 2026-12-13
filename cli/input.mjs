// What someone types at the prompt. Pure.
export function parseInput(line) {
  const s = line.trim();
  if (!s) return { error: 'empty' };
  if (s.startsWith('//')) return { say: s.slice(1) };
  if (!s.startsWith('/')) return { say: s };
  if (/^\/poll\b/i.test(s)) return { say: s }; // the one command the table understands itself
  const [word, ...rest] = s.split(/\s+/);
  const arg = s.slice(word.length).trim();
  switch (word) {
    case '/who': case '/help': case '/quit': return { cmd: word.slice(1) };
    case '/topic': return { cmd: 'topic', title: arg || null };
    case '/link': {
      let code = false; let name = '';
      for (let i = 0; i < rest.length; i++) {
        if (rest[i] === '--code') code = true;
        else if (rest[i] === '--name') {
          name = rest.slice(i + 1).join(' ');
          if (!name) return { error: '--name needs a name' };
          break;
        } else return { error: `unknown option ${rest[i]}` };
      }
      return { cmd: 'link', code, name };
    }
    default: return { error: `unknown command ${word} (try /help; start a line with // to say a leading /)` };
  }
}
