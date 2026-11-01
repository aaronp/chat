// A string-keyed map held as a plain JSON object of 64 buckets. A write copies the outer object and one bucket,
// so thousands of inserts stay cheap where `{...map, [k]: v}` on one big object does not.
const BUCKETS = 64;

function bucketOf(key) {
  let h = 5381;
  for (let i = 0; i < key.length; i++) h = (Math.imul(h, 33) + key.charCodeAt(i)) >>> 0;
  return String(h % BUCKETS);
}

export const empty = () => ({});

export function get(map, key) {
  const b = map[bucketOf(key)];
  return b && Object.hasOwn(b, key) ? b[key] : undefined;
}

export function put(map, key, value) {
  const i = bucketOf(key);
  return { ...map, [i]: { ...map[i], [key]: value } };
}

export function remove(map, key) {
  const i = bucketOf(key);
  const b = map[i];
  if (!b || !Object.hasOwn(b, key)) return map;
  const { [key]: _gone, ...rest } = b;
  return { ...map, [i]: rest };
}

export const values = (map) => Object.values(map).flatMap((b) => Object.values(b));
