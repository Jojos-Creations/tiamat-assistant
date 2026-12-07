/**
 * Which site an address belongs to, and whether a run may move from one site to another without asking the person.
 * Pure: the driver, the gate and the panel ask these functions and act on the answer.
 */
import { parse } from 'tldts';
import type { SearchEngine } from '../host-types.js';
import { searchEngines, searchUrl } from '../host-lib.js';
import { goalAddresses, webUrl } from './goal-addresses.js';
import { isLocalHost } from './local-address.js';

export { goalEndings, goalAddress, goalAddresses } from './goal-addresses.js';
import { guardedHostKey, NO_GUARD } from './site-guard.js';

/**
 * How wide one site is. `registrable`: everything under one registrable domain (`shop.example.com` and
 * `www.example.com` are one). `host`: each exact host, with a leading `www.` folded away.
 */
export type Granularity = 'registrable' | 'host';

/** A site, as `siteOf` names it. Two addresses are on the same site exactly when their keys are equal. */
export type SiteKey = string;

/** The site a run is on while it is on a results page of the person's search engine. No host can be spelled so. */
export const SEARCH: SiteKey = '<search>';

/** The site of a frame or page with no web origin of its own (`srcdoc`, `data:`, a sandboxed frame). Never named. */
export const OPAQUE: SiteKey = '<opaque>';

/** The most characters a search the run makes may hold and still go without asking. */
export const SEARCH_QUERY_LIMIT = 120;

/** A typed value shorter than this is too common to mark an address as carrying it. */
export const TYPED_MATCH_MIN = 8;

// `URL` already gives the host lower case and in punycode; a trailing dot names the same host to DNS.
const bareHost = (parsed: URL): string => parsed.hostname.replace(/\.+$/, '');

/**
 * The site `url` is on, or null when it is not an http or https address. The scheme is never part of the key, so an
 * upgrade to https stays on the site. An IP address, `localhost`, a one-word host, or a host that is itself a public
 * suffix is a site of its own, with its port in the key. Hosts under a suffix from the Public Suffix List's private
 * section (`joe.github.io`) are keyed by their registrable domain in both granularities. A host under a registrable
 * domain in `guarded` is keyed by its host, whatever the granularity.
 */
export function siteOf(url: string, granularity: Granularity, guarded: ReadonlySet<string> = NO_GUARD): SiteKey | null {
  const parsed = webUrl(url);
  if (!parsed) return null;
  const host = bareHost(parsed);
  if (!host) return null;
  const own = parsed.port ? `${host}:${parsed.port}` : host;
  if (host.startsWith('[')) return own;
  const parts = parse(host, { allowPrivateDomains: true });
  if (parts.isIp || !parts.domain) return own;
  if (guarded.has(parts.domain)) return guardedHostKey(host);
  if (granularity === 'registrable' || parts.isPrivate) return parts.domain;
  return guardedHostKey(host);
}

/** True when `url` is on the person's own machine or network (loopback, a private range, `localhost`, `.local`). */
export function isLocalUrl(url: string): boolean {
  const parsed = webUrl(url);
  return parsed !== null && isLocalHost(parsed.hostname);
}

/** `url` with its host lower case and without a trailing dot, its default port dropped, and an empty path as `/`. */
export function normalizeUrl(url: string): string | null {
  const parsed = webUrl(url);
  if (!parsed) return null;
  parsed.hostname = bareHost(parsed);
  return parsed.href;
}

const engineOf = (id: SearchEngine) => searchEngines().find((e) => e.id === id)!;

/** The query of `url` when it is a results page of `engine` (same host and path as its search address), else null. */
export function searchQueryOf(url: string, engine: SearchEngine): string | null {
  const parsed = webUrl(url);
  const prefix = new URL(engineOf(engine).search);
  if (!parsed || bareHost(parsed) !== prefix.hostname || parsed.pathname !== prefix.pathname || parsed.port !== '') return null;
  return parsed.searchParams.get('q');
}

/** The query of `url` when it is exactly the address `searchUrl` builds for it on `engine`, else null. */
export function composedSearchOf(url: string, engine: SearchEngine): string | null {
  const query = searchQueryOf(url, engine);
  return query !== null && normalizeUrl(url) === normalizeUrl(searchUrl(query, engine)) ? query : null;
}

const isEngineHome = (url: string, engine: SearchEngine): boolean => normalizeUrl(url) === normalizeUrl(engineOf(engine).home);

/** The sites of the addresses a goal names, each once. */
export const goalSites = (goal: string, granularity: Granularity, guarded: ReadonlySet<string> = NO_GUARD): SiteKey[] =>
  [...new Set(goalAddresses(goal).flatMap((address) => siteOf(address, granularity, guarded) ?? []))];

/** What a run has seen and been allowed, for judging its moves. Immutable: the `note` functions return a new one. */
export type RunSites = {
  readonly granularity: Granularity;
  /** Registrable domains the person asked to be kept to the exact host. Fixed for the run. */
  readonly guarded: ReadonlySet<string>;
  readonly engine: SearchEngine;
  /** The start site and the goal's sites, minus any the person removed. `SEARCH` counts as named. */
  readonly named: ReadonlySet<SiteKey>;
  /** Sites whose text has reached the model in this run. */
  readonly read: ReadonlySet<SiteKey>;
  /** Values this run has typed, each at least `TYPED_MATCH_MIN` characters. */
  readonly typed: readonly string[];
  /** Addresses the person said yes to that the run has not yet opened. Each allows one navigation. */
  readonly allowedOnce: ReadonlySet<string>;
  /** Every address the person said yes to, for the receipt. It never allows anything by itself. */
  readonly allowed: readonly { url: string; site: SiteKey }[];
  /** True when the run started on the search engine or nowhere, so the first result it opens becomes its own site. */
  readonly startedWithoutSite: boolean;
};

export type RunStart = { startUrl: string | null; goal: string; granularity: Granularity; engine: SearchEngine; removedSites?: readonly SiteKey[]; guarded?: ReadonlySet<string> };

export function startRunSites({ startUrl, goal, granularity, engine, removedSites = [], guarded = NO_GUARD }: RunStart): RunSites {
  const withoutSite = !startUrl || isEngineHome(startUrl, engine) || searchQueryOf(startUrl, engine) !== null;
  const start = startUrl && !withoutSite ? siteOf(startUrl, granularity, guarded) : null;
  const named = new Set<SiteKey>([SEARCH, ...(start ? [start] : []), ...goalSites(goal, granularity, guarded)]);
  for (const removed of removedSites) if (removed !== SEARCH) named.delete(removed);
  return { granularity, guarded, engine, named, read: new Set(), typed: [], allowedOnce: new Set(), allowed: [], startedWithoutSite: withoutSite || start === null };
}

/** The site of `url` under the run's own rule, the one every judgement of the run goes through. */
export const siteIn = (sites: Pick<RunSites, 'granularity' | 'guarded'>, url: string): SiteKey | null => siteOf(url, sites.granularity, sites.guarded);

/** The site the run is on at `url`: `SEARCH` on a results page of its engine, `OPAQUE` where there is no web site. */
export function currentSiteOf(sites: RunSites, url: string): SiteKey {
  return searchQueryOf(url, sites.engine) !== null ? SEARCH : (siteIn(sites, url) ?? OPAQUE);
}

export const noteRead = (sites: RunSites, url: string): RunSites => ({ ...sites, read: new Set([...sites.read, currentSiteOf(sites, url)]) });

export const noteTyped = (sites: RunSites, value: string): RunSites =>
  value.length < TYPED_MATCH_MIN || sites.typed.includes(value) ? sites : { ...sites, typed: [...sites.typed, value] };

/** The person said yes to opening `url`: one navigation to that address, and nothing else on its site. */
export function noteAllowed(sites: RunSites, url: string): RunSites {
  const normal = normalizeUrl(url);
  const site = siteIn(sites, url);
  if (!normal || !site) return sites;
  return { ...sites, allowedOnce: new Set([...sites.allowedOnce, normal]), allowed: [...sites.allowed, { url: normal, site }] };
}

export type MoveVerdict =
  | { kind: 'go'; rule: 'same-site' | 'named' | 'search' | 'first-result' | 'allowed' | 'redirect'; joins?: SiteKey }
  | { kind: 'ask'; site: SiteKey }
  | { kind: 'refuse'; reason: 'not-web' | 'typed' | 'local' | 'search-exit' };

/** Takes a go's effects into the run: a yes is spent once its navigation starts, and a first result joins the named sites. */
export function noteGone(sites: RunSites, url: string, verdict: MoveVerdict): RunSites {
  if (verdict.kind !== 'go') return sites;
  const normal = normalizeUrl(url);
  const allowedOnce = new Set(sites.allowedOnce);
  if (verdict.rule === 'allowed' && normal) allowedOnce.delete(normal);
  return { ...sites, allowedOnce, named: verdict.joins ? new Set([...sites.named, verdict.joins]) : sites.named };
}

/** The forms a value can take inside an address: as written, and decoded up to three times, `+` read as a space. */
function addressForms(url: string): string[] {
  const forms = [url.toLowerCase()];
  for (let i = 0; i < 3; i++) {
    const last = forms.at(-1)!;
    let decoded = last.replace(/\+/g, ' ');
    try {
      decoded = decodeURIComponent(decoded);
    } catch {
      decoded = decoded.replace(/%([0-9a-f]{2})/gi, (_, hex: string) => String.fromCharCode(Number.parseInt(hex, 16)));
    }
    if (decoded === last) break;
    forms.push(decoded);
  }
  return forms;
}

/** True when `url` carries any value this run typed. */
export function carriesTyped(sites: RunSites, url: string): boolean {
  if (sites.typed.length === 0) return false;
  const forms = addressForms(url);
  return sites.typed.some((value) => forms.some((form) => form.includes(value.toLowerCase())));
}

export const readOnlyNamed = (sites: RunSites): boolean => [...sites.read].every((site) => sites.named.has(site));

export type Move = { from: string | null; to: string; via?: 'result-link' };

/**
 * Whether the run may move from `from` to `to`. In order: the same site goes; a site on the local network that is not
 * named is refused; while the run has read only named sites and searches, a named site or a short search goes; an
 * address that carries a typed value to another site is refused, since a card would show the data already in it; the
 * first result opened from a run that started on a search goes and becomes the run's own site; an address the person
 * said yes to goes once; anything else asks.
 */
export function judgeMove(sites: RunSites, { from, to, via }: Move): MoveVerdict {
  const raw = siteIn(sites, to);
  if (raw === null) return { kind: 'refuse', reason: 'not-web' };
  const query = composedSearchOf(to, sites.engine);
  const target = query !== null || searchQueryOf(to, sites.engine) !== null ? SEARCH : raw;
  const current = from === null ? null : currentSiteOf(sites, from);
  // A search is a request to the engine, a third party, so being on a results page never makes the next search free.
  if (target !== SEARCH && target === current) return { kind: 'go', rule: 'same-site' };
  if (target !== SEARCH && !sites.named.has(target) && isLocalUrl(to)) return { kind: 'refuse', reason: 'local' };
  if (readOnlyNamed(sites)) {
    if (target !== SEARCH && sites.named.has(target)) return { kind: 'go', rule: 'named' };
    if (query !== null && query.length <= SEARCH_QUERY_LIMIT) return { kind: 'go', rule: 'search' };
  }
  if (carriesTyped(sites, to)) return { kind: 'refuse', reason: 'typed' };
  if (via === 'result-link' && current === SEARCH && target !== SEARCH && sites.startedWithoutSite && [...sites.read].every((s) => s === SEARCH)) {
    // The engine's own redirector is the way to a result, not a result to adopt.
    return target === siteIn(sites, engineOf(sites.engine).search) ? { kind: 'go', rule: 'first-result' } : { kind: 'go', rule: 'first-result', joins: target };
  }
  const normal = normalizeUrl(to);
  if (normal && sites.allowedOnce.has(normal)) return { kind: 'go', rule: 'allowed' };
  return { kind: 'ask', site: target };
}

export type Redirect = { navigation: Move; hop: string };

/**
 * Whether one server redirect of a navigation the run was allowed to start may be followed. A hop that stays on the
 * navigation's own site goes. A search the run made never leaves its engine, so a bang cannot carry the query
 * elsewhere. A first result may pass through the engine's own redirector. Any other hop is judged as a move from the
 * page the navigation started on.
 */
export function judgeRedirect(sites: RunSites, { navigation, hop }: Redirect): MoveVerdict {
  const hopSite = siteIn(sites, hop);
  if (hopSite === null) return { kind: 'refuse', reason: 'not-web' };
  const navSite = siteIn(sites, navigation.to);
  const engineSite = siteIn(sites, engineOf(sites.engine).search);
  if (searchQueryOf(navigation.to, sites.engine) !== null && navigation.via !== 'result-link') {
    return hopSite === engineSite ? { kind: 'go', rule: 'redirect' } : { kind: 'refuse', reason: 'search-exit' };
  }
  if (hopSite === navSite) return { kind: 'go', rule: 'redirect' };
  const firstResult = navigation.via === 'result-link' && sites.startedWithoutSite && [...sites.read].every((s) => s === SEARCH);
  if (firstResult && hopSite === engineSite && !carriesTyped(sites, hop)) return { kind: 'go', rule: 'redirect' };
  return judgeMove(sites, { from: navigation.from, to: hop, via: navigation.via });
}
