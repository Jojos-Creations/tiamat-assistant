/**
 * The key one internet address is counted under. A household or host holds a whole IPv6 /64, so counting each full
 * IPv6 address would give one machine as many daily allowances as it has addresses; IPv4 stays per address.
 */

const IPV4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

function v4(text: string): number[] | null {
  const m = IPV4.exec(text);
  if (!m) return null;
  const parts = m.slice(1).map(Number);
  return parts.every((n) => n <= 255) ? parts : null;
}

/** Eight 16-bit groups of an IPv6 address, or null when it is not one. */
function groups(text: string): number[] | null {
  let rest = text;
  const tail = rest.lastIndexOf(':');
  const embedded = tail >= 0 ? v4(rest.slice(tail + 1)) : null;
  if (embedded) rest = `${rest.slice(0, tail + 1)}${((embedded[0]! << 8) | embedded[1]!).toString(16)}:${((embedded[2]! << 8) | embedded[3]!).toString(16)}`;
  const halves = rest.split('::');
  if (halves.length > 2) return null;
  const side = (s: string) => (s === '' ? [] : s.split(':'));
  const head = side(halves[0]!);
  const back = halves.length === 2 ? side(halves[1]!) : [];
  if (halves.length === 1 ? head.length !== 8 : head.length + back.length > 7) return null;
  if (![...head, ...back].every((g) => /^[0-9a-f]{1,4}$/.test(g))) return null;
  const zeros = halves.length === 2 ? Array<string>(8 - head.length - back.length).fill('0') : [];
  return [...head, ...zeros, ...back].map((g) => parseInt(g, 16));
}

/**
 * The counting key for a `cf-connecting-ip` value: the address itself for IPv4 and for IPv4-mapped IPv6, and the
 * address's /64 prefix for any other IPv6, whatever compressed spelling it arrives in. Anything unparseable is kept
 * as written, lower case, so it still counts against itself.
 */
export function addressBucket(raw: string): string {
  const text = raw.trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/%.*$/, '');
  const plain = v4(text);
  if (plain) return plain.join('.');
  const g = groups(text);
  if (!g) return text;
  if (g.slice(0, 5).every((x) => x === 0) && g[5] === 0xffff) return [g[6]! >> 8, g[6]! & 255, g[7]! >> 8, g[7]! & 255].join('.');
  return `${g.slice(0, 4).map((x) => x.toString(16)).join(':')}::/64`;
}
