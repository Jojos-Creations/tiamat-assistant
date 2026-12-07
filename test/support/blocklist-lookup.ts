/**
 * The Browser's host matching, copied from tiamat-browser `src/safe-browsing/blocklist.ts` at commit b25cfa00 (the
 * types, `normalizeHost`, `hostOfUrl`, `hostAndParents` and `matchHost`; the list parsers are not needed here). A test
 * that fakes the lookup the Browser lends the Assistant uses this, so a fake cannot accept a scheme the Browser refuses
 * or let a bare top-level domain in a list match every host under it. Re-copy it when that file changes.
 */

export type ListKind = 'malware' | 'phishing' | 'adult';

export interface BlockHit {
  list: ListKind;
  /** Which feed or service said so, e.g. "URLhaus". */
  source: string;
  /** The host the hit is about (the page's own host, not the list entry it matched). */
  host: string;
}

export interface HostListSource {
  list: ListKind;
  source: string;
  hosts: ReadonlySet<string>;
}

const IPV4 = /^\d{1,3}(\.\d{1,3}){3}$/;

/** Lowercase, no trailing dot or brackets; null when the text is not a usable hostname. */
export function normalizeHost(raw: string): string | null {
  let host = raw.trim().toLowerCase();
  if (host.startsWith('[') && host.endsWith(']')) host = host.slice(1, -1);
  host = host.replace(/\.+$/, '');
  if (!host || /[\s/\\@]/.test(host)) return null;
  return host;
}

/** The hostname of a web URL, or null for anything else (a mailto:, a malformed string). */
export function hostOfUrl(url: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  return normalizeHost(parsed.hostname);
}

/** The host and each parent domain down to two labels: a.b.example.com, b.example.com, example.com. */
export function hostAndParents(host: string): string[] {
  if (IPV4.test(host) || host.includes(':')) return [host];
  const labels = host.split('.');
  const out: string[] = [];
  for (let i = 0; i <= labels.length - 2; i++) out.push(labels.slice(i).join('.'));
  return out.length > 0 ? out : [host];
}

export interface MatchOptions {
  /** True when the adventure allows adult sites: the adult list is then skipped. */
  allowAdult?: boolean;
}

/**
 * The first list that holds the URL's host or one of its parent domains, or null. A list entry for `example.com`
 * blocks `www.example.com`; an entry for `www.example.com` does not block `example.com`. Malware and phishing are
 * checked before adult so a host on both reports the graver reason.
 */
export function matchHost(sources: readonly HostListSource[], url: string, opts: MatchOptions = {}): BlockHit | null {
  const host = hostOfUrl(url);
  if (!host) return null;
  const candidates = hostAndParents(host);
  const order: ListKind[] = ['malware', 'phishing', 'adult'];
  for (const kind of order) {
    if (kind === 'adult' && opts.allowAdult) continue;
    for (const src of sources) {
      if (src.list !== kind) continue;
      if (candidates.some((c) => src.hosts.has(c))) return { list: kind, source: src.source, host };
    }
  }
  return null;
}
