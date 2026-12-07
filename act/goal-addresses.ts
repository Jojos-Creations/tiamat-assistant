/** Which addresses a goal names: words that are web addresses, and the http or https address a string is. */
import { mistypedEndings } from '../host-lib.js';

export const webUrl = (url: string): URL | null => {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed : null;
  } catch {
    return null;
  }
};

let endings: { from: ReadonlySet<string>; set: ReadonlySet<string> } | null = null;

/** The endings a bare host in a goal needs to name a site (most real endings are also words or file types: "readme.md"): the Browser's, and the common country ones. */
export function goalEndings(): ReadonlySet<string> {
  const from = mistypedEndings();
  if (endings?.from !== from) endings = { from, set: new Set([...from, 'uk', 'de', 'fr', 'ca', 'au', 'jp', 'nl', 'es', 'it']) };
  return endings.set;
}

const LABEL = '[\\p{L}\\p{N}](?:[\\p{L}\\p{N}-]*[\\p{L}\\p{N}])?';
const BARE_HOST = new RegExp(`^(localhost|${LABEL}(?:\\.${LABEL})+)(:\\d+)?(/.*)?$`, 'iu');
const IPV4 = /^(\d{1,3}\.){3}\d{1,3}$/;

/** The address one word of a goal (or a typed value) names, or null. */
export function goalAddress(word: string): string | null {
  if (/^https?:\/\//i.test(word)) return webUrl(word)?.href ?? null;
  // A host after "@" is an email address; a word with a scheme of another kind ("mailto:") names no web site.
  if (word.includes('@') || /^[a-z][a-z0-9+.-]*:(?!\d)/i.test(word)) return null;
  const shaped = BARE_HOST.exec(word);
  if (!shaped) return null;
  const host = shaped[1]!.toLowerCase();
  const named = host.startsWith('www.') || shaped[3] !== undefined || IPV4.test(host) || (host === 'localhost' && shaped[2] !== undefined) || goalEndings().has(host.split('.').at(-1)!);
  return named ? (webUrl(`https://${word}`)?.href ?? null) : null;
}

/**
 * The addresses a goal names: words with a scheme, a leading `www.`, a host followed by a path, an IPv4 address,
 * `localhost` with a port, or a bare host whose ending is a common web one. "amazon", "readme.md" and an email address
 * name nothing.
 */
export function goalAddresses(goal: string): string[] {
  return goal.split(/\s+/).flatMap((raw) => {
    const word = raw.replace(/^[("'<[]+/, '').replace(/[)"'>\],.;:!?]+$/, '');
    const address = word ? goalAddress(word) : null;
    return address ? [address] : [];
  });
}
