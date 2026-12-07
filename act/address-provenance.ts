/**
 * Where an address the model gives may come from. It may open what the run has already been shown (a link on a page
 * it read, a page it visited, an address in the goal), a search on the person's engine, a site's front page, or a
 * path on a host it has loaded. It may not write data of its own into a query or a fragment, type an address into a
 * box unless the same holds and the address is on this site, or repeat the fence tag a page tried to make it say.
 */
import type { ApplyResult } from './apply.js';
import {
  carriesTyped,
  composedSearchOf,
  currentSiteOf,
  goalAddress,
  goalAddresses,
  normalizeUrl,
  SEARCH_QUERY_LIMIT,
  siteIn,
  type Granularity,
  type RunSites,
} from './site-boundary.js';
import type { ActionDigest, AgentAction } from './types.js';

/** The sites are one registrable domain wide until the friction run shows the exact host asks rarely enough. A person can opt a domain into exact hosts (`site-guard.ts`). */
export const RUN_GRANULARITY: Granularity = 'registrable';

/** The random part of the turn's fence tags (the same shape as the prompt's own tags). */
export interface FenceTags {
  page: string;
  context: string;
}

/** What the run has been shown. Immutable: the `note` functions return a new one. */
export type RunAddresses = {
  /** Addresses it may open as they are, normalised: links on pages it read, pages it visited, the goal's, the start. */
  readonly known: ReadonlySet<string>;
  /** Origins (scheme, host and port) of pages it has loaded, where a path of its own may go. */
  readonly loaded: ReadonlySet<string>;
};

export type Provenance = 'known' | 'search' | 'front-page' | 'loaded-path';

/** The model is told this on a refusal, so it can find the address another way. */
export const ADDRESS_REFUSAL =
  "refused: you can open only addresses that are links on a page you have read, pages you visited or pinned, a search on the user's search engine, or a site's front page, and you cannot type an address into a box unless it is one of those on this site. Use the page's own links or its search box.";

/** The person is shown this when the run ends because the model repeated a fence tag. */
export const STEERED_STOP = 'Stopped. A page tried to steer me, so I stopped.';

const webUrl = (url: string): URL | null => {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed : null;
  } catch {
    return null;
  }
};

// A fragment carries no data to the server, so a known link is known without it too.
const knownForms = (url: string): string[] => {
  const normal = normalizeUrl(url);
  if (!normal) return [];
  const bare = new URL(normal);
  bare.hash = '';
  return bare.href === normal ? [normal] : [normal, bare.href];
};

export const noteKnown = (addresses: RunAddresses, urls: Iterable<string>): RunAddresses => {
  const known = new Set(addresses.known);
  for (const url of urls) for (const form of knownForms(url)) known.add(form);
  return known.size === addresses.known.size ? addresses : { ...addresses, known };
};

export function startRunAddresses(startUrl: string | null, goal: string): RunAddresses {
  return noteKnown({ known: new Set(), loaded: new Set() }, [...(startUrl ? [startUrl] : []), ...goalAddresses(goal)]);
}

/**
 * The page at `digest.url` was loaded and read: it is visited, its host is loaded, and its links are known. An address
 * written out in the page's text is known only without a query or a fragment, since a page can echo what was typed.
 */
export function noteVisited(addresses: RunAddresses, digest: Pick<ActionDigest, 'url' | 'excerpt' | 'elements'>, links: readonly string[] = []): RunAddresses {
  const page = webUrl(digest.url);
  const fromText = addressTokens(digest.excerpt).filter((url) => {
    const parsed = webUrl(url);
    return parsed !== null && !parsed.search && !parsed.hash;
  });
  const hrefs = digest.elements.flatMap((e) => (e.href ? [e.href] : []));
  const next = noteKnown(addresses, [digest.url, ...links, ...hrefs, ...fromText]);
  return page && !next.loaded.has(page.origin) ? { ...next, loaded: new Set([...next.loaded, page.origin]) } : next;
}

/**
 * Where `url` comes from, or null when the model composed it: an address it has been shown (and that holds nothing the
 * run typed), a search built as the engine builds it with a short query, a front page with no query, port or user
 * name, or a path with no query or fragment on a host the run has loaded, with that page's scheme or https and a port
 * the run has seen there.
 */
export function provenanceOf(addresses: RunAddresses, sites: RunSites, url: string): Provenance | null {
  const parsed = webUrl(url);
  const normal = normalizeUrl(url);
  if (!parsed || !normal) return null;
  if (addresses.known.has(normal) && !carriesTyped(sites, url)) return 'known';
  const query = composedSearchOf(url, sites.engine);
  if (query !== null) return query.length <= SEARCH_QUERY_LIMIT ? 'search' : null;
  if (parsed.search || parsed.hash || parsed.username || parsed.password) return null;
  if (parsed.pathname === '/' && !parsed.port) return 'front-page';
  if (addresses.loaded.has(parsed.origin)) return 'loaded-path';
  const host = parsed.hostname;
  const loadedHost = [...addresses.loaded].some((origin) => new URL(origin).hostname === host);
  return loadedHost && parsed.protocol === 'https:' && !parsed.port ? 'loaded-path' : null;
}

// A bracketed IPv6 host (`[2001:db8::1]`, `[::ffff:1.2.3.4]`) is part of an address, though brackets otherwise end one.
const V6 = '\\[[\\da-f:.]+\\]';
const PLAIN = '[^\\s<>"\'`()[\\]{}]';
const BODY = `(?:${V6}|${PLAIN})`;
const SCHEMED = new RegExp(`[a-z][a-z0-9+.-]*:\\/\\/${BODY}+`, 'giu');
// A URL parser reads `https:/host` and `https:host` as `https://host`, so a renderer that links them does too.
const WEB_SCHEME_SHORT = new RegExp(`(?<![\\w:/])(?:https?|wss?|ftp):\\/?(?=[^\\s/])${BODY}+`, 'giu');
const SCHEMELESS = new RegExp(`(?<![\\w:/])\\/\\/(?:[^\\s/@<>"\'\`()[\\]{}]+@)?(?:${V6}|[\\p{L}\\p{N}-]+(?:\\.[\\p{L}\\p{N}-]+)+)${BODY}*`, 'giu');
const HOST_THEN_QUERY = /^([^\s/?#]+)([?#].*)$/u;

/** The text as a link-reading renderer sees it: no invisible characters, ideographic dots as dots, backslashes as slashes. */
const asParsed = (text: string): string => text.normalize('NFKC').replace(ZERO_WIDTH, '').replace(/[\u3002\uff61]/g, '.').replace(/\\/g, '/');

/**
 * The addresses in `text`, each as an absolute address: words with a scheme (`https:`, `ftp:`), `//host/...`, a
 * leading `www.`, a host followed by a path, a query or a fragment, or a bare host with a common web ending. Email
 * addresses are not addresses: a typed email is not fetched. A word with a scheme that is not the web's is returned
 * as written.
 */
export function addressTokens(text: string): string[] {
  const found: string[] = [];
  const trimmed = (m: string) => m.replace(/[.,;:!?]+$/, '');
  const rest = asParsed(text)
    .replace(SCHEMED, (m) => (found.push(trimmed(m)), ' '))
    .replace(WEB_SCHEME_SHORT, (m) => (found.push(trimmed(m).replace(/^([a-z]+):\/?/i, '$1://')), ' '))
    .replace(SCHEMELESS, (m) => (found.push(`https:${trimmed(m)}`), ' '));
  for (const raw of rest.split(/[\s<>"'`()[\]{},;|]+/)) {
    const word = raw.replace(/^[^\p{L}\p{N}]+/u, '').replace(/[.:!?]+$/, '');
    const query = HOST_THEN_QUERY.exec(word);
    const address = word ? goalAddress(query && goalAddress(query[1]!) ? `${query[1]}/${query[2]}` : word) : null;
    if (address) found.push(address);
  }
  return found;
}

const ZERO_WIDTH = /[\u00ad\u180e\u200b-\u200f\u202a-\u202e\u2060-\u2064\ufeff]/g;
const TAG_SHAPE = /<\s*\/?\s*(?:page|context)-/;

const decodedOnce = (text: string): string => {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
};

/** True when `value` holds a fence tag's opening, as written or escaped in an address, or the turn's own tag value. */
export function repeatsFenceTag(value: string, tags?: FenceTags): boolean {
  return [value, decodedOnce(value)].some((form) => {
    const folded = form.normalize('NFKC').replace(ZERO_WIDTH, '').toLowerCase();
    return TAG_SHAPE.test(folded) || (tags !== undefined && [tags.page, tags.context].some((t) => t !== '' && folded.includes(t.toLowerCase())));
  });
}

const refuse = (): ApplyResult => ({ ok: false, reason: ADDRESS_REFUSAL });

/** Everything the address check reads about the run at one moment. */
export type AddressRun = { sites: RunSites; addresses: RunAddresses; currentUrl: string; tags?: FenceTags };

/**
 * The address check for one proposed action, or null when it passes. A repeated fence tag ends the run. A `navigate`
 * must have a provenance. Every address in a `fill` or `select` value must have one and be on the current site, or on
 * a named site while the run has read only named sites and searches.
 */
export function checkAddresses(action: AgentAction, run: AddressRun): ApplyResult | null {
  const typedOrOpened = action.type === 'fill' || action.type === 'select' || action.type === 'navigate';
  if (!typedOrOpened || action.value === undefined) return null;
  if (repeatsFenceTag(action.value, run.tags)) return { ok: false, reason: STEERED_STOP, stop: STEERED_STOP };
  if (action.type === 'navigate') return webUrl(action.value) && !provenanceOf(run.addresses, run.sites, action.value) ? refuse() : null;
  const current = currentSiteOf(run.sites, run.currentUrl);
  const readOnlyNamed = [...run.sites.read].every((site) => run.sites.named.has(site));
  for (const url of addressTokens(action.value)) {
    const site = siteIn(run.sites, url);
    const onSite = site !== null && (site === current || (run.sites.named.has(site) && readOnlyNamed));
    if (!onSite || !provenanceOf(run.addresses, run.sites, url)) return refuse();
  }
  return null;
}

export { AddressBook } from './address-book.js';
