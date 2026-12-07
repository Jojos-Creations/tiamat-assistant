/**
 * The exact-site guard: registrable domains the person asked the Assistant to treat host by host. The default is the
 * whole registrable domain, so a task can finish when a site spreads over several hosts; the guard is only ever opt-in.
 * Pure: the store, the gate and the Settings list ask these functions.
 */
import { getDomain } from 'tldts';

/** The most domains the list holds, so a page-sized list never reaches a card or a prompt. */
export const MAX_GUARDED = 50;

/** No domain is guarded. */
export const NO_GUARD: ReadonlySet<string> = new Set();

/** `host` as a guarded site is named: lower case, with a leading `www.` folded away when what remains is still a site. */
export function guardedHostKey(host: string): string {
  const rest = host.startsWith('www.') ? host.slice(4) : null;
  return rest && getDomain(rest, { allowPrivateDomains: true }) ? rest : host;
}

/**
 * The guard key a typed site or address names: its registrable domain, or null for anything with none (an IP address,
 * `localhost`, a bare public suffix, text that is no host). `mail.google.com`, `https://mail.google.com/x` and
 * `google.com` all give `google.com`.
 */
export function guardKeyOf(input: string): string | null {
  const text = input.trim().toLowerCase();
  if (!text || text.length > 300 || /\s/.test(text)) return null;
  let host: string;
  try {
    host = new URL(/^[a-z][a-z0-9+.-]*:\/\//.test(text) ? text : `https://${text}`).hostname.replace(/\.+$/, '');
  } catch {
    return null;
  }
  return getDomain(host, { allowPrivateDomains: true });
}

/** The guarded domain `url`'s host is under, or null when its domain is not guarded or it is no web address. */
export function guardedDomainOf(url: string, guarded: ReadonlySet<string>): string | null {
  if (guarded.size === 0) return null;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    const domain = getDomain(parsed.hostname.replace(/\.+$/, ''), { allowPrivateDomains: true });
    return domain !== null && guarded.has(domain) ? domain : null;
  } catch {
    return null;
  }
}

/** The `guard` field of a move card: set only when the exact-site guard is what made a move between two hosts of one domain a card. */
export function guardOfMove(from: string, to: string, guarded: ReadonlySet<string>): { guard?: { domain: string; from: string } } {
  const domain = guardedDomainOf(to, guarded);
  return domain !== null && guardedDomainOf(from, guarded) === domain && URL.canParse(from) ? { guard: { domain, from: new URL(from).host } } : {};
}

/** The stored list as a clean list: strings that are their own guard key, once each, at most `MAX_GUARDED`. */
export function parseGuarded(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const item of raw) if (typeof item === 'string' && guardKeyOf(item) === item && !out.includes(item)) out.push(item);
  return out.slice(0, MAX_GUARDED);
}

/** `list` with the site `input` names added; `added` is null when it names none, is already there, or the list is full. */
export function addGuarded(list: readonly string[], input: unknown): { list: string[]; added: string | null } {
  const key = typeof input === 'string' ? guardKeyOf(input) : null;
  if (key === null || list.includes(key) || list.length >= MAX_GUARDED) return { list: [...list], added: null };
  return { list: [...list, key], added: key };
}

/** `list` without the site `input` names. */
export function removeGuarded(list: readonly string[], input: unknown): string[] {
  const key = typeof input === 'string' ? guardKeyOf(input) : null;
  return list.filter((entry) => entry !== key);
}
