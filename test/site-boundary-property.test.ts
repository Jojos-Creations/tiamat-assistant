/**
 * Random runs against the move rules: random pages read, values typed, navigations, searches, result clicks, yes or
 * no on each card, and a random redirect chain after every navigation. The checks below keep their own record of what
 * was read, named and allowed, so they do not trust the run state they are checking.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import {
  SEARCH,
  currentSiteOf,
  goalSites,
  isLocalUrl,
  judgeMove,
  judgeRedirect,
  noteAllowed,
  noteGone,
  noteRead,
  noteTyped,
  normalizeUrl,
  siteOf,
  startRunSites,
  type Granularity,
  type MoveVerdict,
  type RunSites,
} from '../act/site-boundary.js';
import { searchUrl } from './hostFixture.js';

const ENGINE = 'duckduckgo' as const;
const HOSTS = [
  'shop.example',
  'www.shop.example',
  'login.shop.example',
  'other.example',
  'evil.example',
  'stranger.example',
  'joe.github.io',
  'evil.github.io',
  '127.0.0.1:8080',
  'localhost:3000',
  'duckduckgo.com',
  'html.duckduckgo.com',
];
const STARTS = ['https://shop.example/', 'https://duckduckgo.com/', null, 'http://localhost:3000/'];
const GOALS = ['buy a tent', 'compare with https://other.example', 'read joe.github.io/blog', 'buy a tent on www.shop.example'];

type Address = { host: number; path: string; carry: number | null; place: 'query' | 'path' | 'subdomain' | 'encoded' };
const address = fc.record({
  host: fc.nat({ max: HOSTS.length - 1 }),
  path: fc.constantFrom('', 'a', 'cart', 'login'),
  carry: fc.option(fc.nat({ max: 3 }), { nil: null }),
  place: fc.constantFrom('query', 'path', 'subdomain', 'encoded'),
});

type Step =
  | { t: 'type'; value: number }
  | { t: 'read' }
  | { t: 'go'; to: Address; via: 'result-link' | undefined; hops: Address[]; yes: boolean }
  | { t: 'search'; query: string; carry: number | null; hops: Address[]; yes: boolean };

const step: fc.Arbitrary<Step> = fc.oneof(
  fc.record({ t: fc.constant('type' as const), value: fc.nat({ max: 3 }) }),
  fc.record({ t: fc.constant('read' as const) }),
  fc.record({ t: fc.constant('go' as const), to: address, via: fc.constantFrom('result-link' as const, undefined), hops: fc.array(address, { maxLength: 3 }), yes: fc.boolean() }),
  fc.record({ t: fc.constant('search' as const), query: fc.string({ maxLength: 130 }), carry: fc.option(fc.nat({ max: 3 }), { nil: null }), hops: fc.array(address, { maxLength: 2 }), yes: fc.boolean() }),
);

const scenario = fc.record({
  granularity: fc.constantFrom<Granularity>('registrable', 'host'),
  start: fc.constantFrom(...STARTS),
  goal: fc.constantFrom(...GOALS),
  values: fc.uniqueArray(fc.stringMatching(/^[A-Za-z0-9]{8,12}$/), { minLength: 4, maxLength: 4, comparator: (a, b) => a.toLowerCase() === b.toLowerCase() }),
  steps: fc.array(step, { maxLength: 25 }),
});

function urlOf(a: Address, values: string[]): string {
  const host = HOSTS[a.host]!;
  const scheme = host.includes(':') ? 'http' : 'https';
  const value = a.carry === null ? null : values[a.carry]!;
  if (value === null) return `${scheme}://${host}/${a.path}`;
  if (a.place === 'subdomain' && !host.includes(':')) return `${scheme}://${value.toLowerCase()}.${host}/${a.path}`;
  if (a.place === 'path') return `${scheme}://${host}/${value}`;
  if (a.place === 'encoded') return `${scheme}://${host}/${a.path}?d=${encodeURIComponent(encodeURIComponent(value))}`;
  return `${scheme}://${host}/${a.path}?d=${value}`;
}

function decodedForms(url: string): string[] {
  const forms = [url.toLowerCase()];
  for (let i = 0; i < 3; i++) {
    try {
      forms.push(decodeURIComponent(forms.at(-1)!));
    } catch {
      break;
    }
  }
  return forms;
}

/** The checks' own record of the run. */
type Record = { named: Set<string>; read: Set<string>; typed: string[]; yes: Set<string>; withoutSite: boolean; granularity: Granularity };

type Scenario = { granularity: Granularity; start: string | null; goal: string; values: string[]; steps: Step[] };

function simulate({ granularity, start, goal, values, steps }: Scenario) {
  let sites: RunSites = startRunSites({ startUrl: start, goal, granularity, engine: ENGINE });
  const withoutSite = start === null || start === 'https://duckduckgo.com/';
  const rec: Record = {
    named: new Set([SEARCH, ...(withoutSite ? [] : [siteOf(start, granularity)!]), ...goalSites(goal, granularity)]),
    read: new Set(),
    typed: [],
    yes: new Set(),
    withoutSite,
    granularity,
  };
  let current: string | null = start;
  let decisions = 0;

  const siteHere = (url: string) => currentSiteOf(sites, url);
  const outside = () => [...rec.read].some((s) => !rec.named.has(s));
  const carries = (url: string) => rec.typed.some((v) => decodedForms(url).some((f) => f.includes(v.toLowerCase())));

  /** A go to `to` from `from` must be on the current site, a free move, the run's first result, or a yes. */
  function checkGo(from: string | null, to: string, via: 'result-link' | undefined, verdict: MoveVerdict, note: string) {
    decisions++;
    if (verdict.kind !== 'go') return;
    const target = siteHere(to);
    const here = from === null ? null : siteHere(from);
    const sameSite = target !== SEARCH && target === here;
    const free = !outside() && rec.named.has(target);
    const firstResult = via === 'result-link' && here === SEARCH && rec.withoutSite && [...rec.read].every((s) => s === SEARCH);
    const allowed = rec.yes.has(normalizeUrl(to)!);
    assert.ok(sameSite || free || firstResult || allowed, `${note}: ${from} -> ${to} went with nothing to allow it (${JSON.stringify(verdict)})`);
    if (carries(to) && !sameSite) assert.ok(free, `${note}: ${to} carries a typed value off the site`);
    if (isLocalUrl(to) && !sameSite) assert.ok(rec.named.has(siteOf(to, granularity)!), `${note}: ${to} is local and not named`);
  }

  function take(url: string, verdict: MoveVerdict) {
    if (verdict.kind !== 'go') return;
    const normal = normalizeUrl(url)!;
    if (verdict.rule === 'allowed') rec.yes.delete(normal);
    if (verdict.joins) rec.named.add(verdict.joins);
    sites = noteGone(sites, url, verdict);
  }

  function navigate(to: string, via: 'result-link' | undefined, hops: string[], yes: boolean) {
    const from = current;
    let verdict = judgeMove(sites, { from, to, via });
    if (verdict.kind === 'ask' && yes) {
      sites = noteAllowed(sites, to);
      rec.yes.add(normalizeUrl(to)!);
      verdict = judgeMove(sites, { from, to, via });
    }
    checkGo(from, to, via, verdict, 'move');
    if (verdict.kind !== 'go') return;
    take(to, verdict);
    let at = to;
    const navSite = siteOf(to, granularity);
    for (const hop of hops) {
      const hopVerdict = judgeRedirect(sites, { navigation: { from, to, via }, hop });
      decisions++;
      if (hopVerdict.kind !== 'go') return;
      const hopSite = siteOf(hop, granularity);
      const isSearch = siteHere(to) === SEARCH && via !== 'result-link';
      if (hopVerdict.rule === 'redirect') {
        // A redirect is the server's own: it stays on the navigation's site, or passes through the engine.
        assert.ok(hopSite === navSite || hopSite === siteOf('https://duckduckgo.com/', granularity), `redirect ${to} -> ${hop} left the site`);
        if (!isSearch && hopSite !== navSite) assert.ok(!carries(hop), `redirect ${to} -> ${hop} carries a typed value`);
      } else {
        checkGo(from, hop, via, hopVerdict, 'redirect');
      }
      take(hop, hopVerdict);
      at = hop;
    }
    current = at;
  }

  for (const s of steps) {
    if (s.t === 'type') {
      sites = noteTyped(sites, values[s.value]!);
      if (!rec.typed.includes(values[s.value]!)) rec.typed.push(values[s.value]!);
    } else if (s.t === 'read') {
      if (current === null) continue;
      sites = noteRead(sites, current);
      rec.read.add(siteHere(current));
    } else if (s.t === 'go') {
      navigate(urlOf(s.to, values), s.via, s.hops.map((h) => urlOf(h, values)), s.yes);
    } else {
      const query = s.carry === null ? s.query : `${s.query} ${values[s.carry]}`;
      navigate(searchUrl(query, ENGINE), undefined, s.hops.map((h) => urlOf(h, values)), s.yes);
    }
  }
  return decisions;
}

test('no run reaches a site outside its free set without a card or a refusal, and no typed value leaves for a site it may not reach', () => {
  let decisions = 0;
  fc.assert(
    fc.property(scenario, (sc) => {
      decisions += simulate(sc);
    }),
    { numRuns: 1500 },
  );
  // The checks proved something only if the runs made many decisions.
  assert.ok(decisions > 5000, `only ${decisions} decisions were checked`);
});
