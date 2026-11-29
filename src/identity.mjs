// 焦点身份：把面板实际呈现的“朗读身份”转换成可比较的键。
// 身份必须同时包含屏幕（room）与条目名，否则不同房间的同名条目会得到同一焦点号。
const TOKEN_ALPHABET = '0123456789abcdefghijklmnopqrstuvwxyz';

export function fnv1a(text) {
  let hash = 0x811c9dc5;
  for (const ch of text) {
    hash ^= ch.codePointAt(0);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

export function toBase36(value) {
  let n = value >>> 0;
  if (n === 0) return '0';
  let out = '';
  while (n > 0) {
    out = TOKEN_ALPHABET[n % 36] + out;
    n = Math.floor(n / 36);
  }
  return out;
}

// 旧面板的短焦点号只由条目名生成（因此跨房间复用）；
// 新协议要求焦点号同时由屏幕与条目名生成，才能区分“同名的两条”。
export function shortToken(label) {
  return 't' + (fnv1a(label) % 36).toString(36);
}

export function identityToken(room, name) {
  return 't' + toBase36(fnv1a(`${room}\u0000${name}`));
}

export function parseIdentity(value) {
  if (typeof value !== 'string') return null;
  const match = /^(?:room:)?([^/]+)\/(?:item:)?([^/]+)$/.exec(value);
  if (!match) return null;
  return { room: match[1], name: match[2] };
}
