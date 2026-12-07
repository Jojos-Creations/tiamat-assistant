// The address blocks Local Network Access treats as loopback or local (https://wicg.github.io/local-network-access).
const V4_BLOCKS: [base: string, bits: number][] = [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
];

const LOCAL_NAME_ENDINGS = ['localhost', 'local', 'internal', 'lan', 'home.arpa'];

const v4Number = (dotted: string): number | null => {
  const parts = dotted.split('.');
  if (parts.length !== 4 || parts.some((p) => !/^\d{1,3}$/.test(p) || Number(p) > 255)) return null;
  return parts.reduce((n, p) => n * 256 + Number(p), 0);
};

const inV4Block = (n: number): boolean =>
  V4_BLOCKS.some(([base, bits]) => Math.floor(n / 2 ** (32 - bits)) === Math.floor(v4Number(base)! / 2 ** (32 - bits)));

/** The eight 16-bit groups of an IPv6 address as `URL` writes it (compressed, lower case, no brackets). */
function v6Groups(text: string): number[] | null {
  const halves = text.split('::');
  if (halves.length > 2) return null;
  const read = (s: string) => (s === '' ? [] : s.split(':').map((g) => Number.parseInt(g, 16)));
  const head = read(halves[0]!);
  const tail = halves.length === 2 ? read(halves[1]!) : [];
  const groups = halves.length === 2 ? [...head, ...Array(8 - head.length - tail.length).fill(0), ...tail] : head;
  return groups.length === 8 && groups.every((g) => Number.isInteger(g) && g >= 0 && g <= 0xffff) ? groups : null;
}

function localV6(text: string): boolean {
  const g = v6Groups(text);
  if (!g) return true;
  if (g.every((x) => x === 0)) return true;
  if (g.slice(0, 7).every((x) => x === 0) && g[7] === 1) return true;
  // An IPv4-mapped address reaches the IPv4 host it carries; `URL` writes `::ffff:127.0.0.1` as `::ffff:7f00:1`.
  if (g.slice(0, 5).every((x) => x === 0) && g[5] === 0xffff) return inV4Block(g[6]! * 65536 + g[7]!);
  const first = g[0]!;
  return (first & 0xfe00) === 0xfc00 || (first & 0xffc0) === 0xfe80 || (first & 0xffc0) === 0xfec0 || (first === 0x2001 && g[1] === 0x0db8) || (first & 0xfff0) === 0x3ff0;
}

/**
 * True for a loopback or private-network address and for a name that only resolves locally: `localhost` and its
 * subdomains, `.local`, `.internal`, `.lan`, `.home.arpa`, and any one-word host. `hostname` is as `URL` gives it.
 */
export function isLocalHost(hostname: string): boolean {
  const host = hostname.replace(/\.+$/, '');
  if (host.startsWith('[') && host.endsWith(']')) return localV6(host.slice(1, -1));
  const v4 = v4Number(host);
  if (v4 !== null) return inV4Block(v4);
  if (!host.includes('.')) return true;
  return LOCAL_NAME_ENDINGS.some((ending) => host === ending || host.endsWith(`.${ending}`));
}
