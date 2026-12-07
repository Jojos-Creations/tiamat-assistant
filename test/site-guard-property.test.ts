/**
 * Random runs on guarded domains. The checks keep their own record of the guard and of what the goal named, so they do
 * not trust the run state they check: for a guarded domain no move between two different hosts goes without a card,
 * and the login copy never names a host the task did not.
 */
import './hostFixture.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import { guardedHostKey } from '../act/site-guard.js';
import { judgeMove, judgeRedirect, noteAllowed, noteGone, noteRead, startRunSites, type Granularity, type RunSites } from '../act/site-boundary.js';
import { checkAddresses, noteKnown } from '../act/address-provenance.js';
import { loginAddresses } from '../act/run-logins.js';
import { getDomain } from 'tldts';

const HOSTS = ['mail.google.com', 'script.google.com', 'www.google.com', 'google.com', 'docs.google.com', 'acme.atlassian.net', 'other.atlassian.net', 'shop.example', 'www.shop.example', 'evil.example', 'joe.github.io', 'evil.github.io'];
const GUARDS = [new Set(['google.com']), new Set(['atlassian.net']), new Set(['google.com', 'atlassian.net', 'github.io']), new Set(['shop.example'])];
const url = (host: number, path: string) => `https://${HOSTS[host]}/${path}`;

const addr = fc.record({ host: fc.nat({ max: HOSTS.length - 1 }), path: fc.constantFrom('', 'a', 'login', 'x?d=1') });
const scenario = fc.record({
  granularity: fc.constantFrom<Granularity>('registrable', 'host'),
  guarded: fc.constantFrom(...GUARDS),
  start: fc.nat({ max: HOSTS.length - 1 }),
  goalHosts: fc.array(fc.nat({ max: HOSTS.length - 1 }), { maxLength: 2 }),
  steps: fc.array(fc.record({ read: fc.boolean(), to: addr, hops: fc.array(addr, { maxLength: 2 }), yes: fc.boolean() }), { maxLength: 15 }),
});

/** The exact host a guarded address is on, the way a person reads it (a leading `www.` is the same site). */
const hostKey = (u: string): string => guardedHostKey(new URL(u).hostname);
/** The oracle's own site key: the exact host under a guarded domain, else what the granularity says, worked out here and not by `siteOf`. */
const keyOf = (u: string, guarded: ReadonlySet<string>, granularity: Granularity): string => {
  const host = new URL(u).hostname;
  return guardedDomain(u, guarded) || granularity === 'host' ? guardedHostKey(host) : (getDomain(host, { allowPrivateDomains: true }) ?? host);
};
const guardedDomain = (u: string, guarded: ReadonlySet<string>): boolean => guarded.has(getDomain(new URL(u).hostname, { allowPrivateDomains: true }) ?? '');

test('for a guarded domain no move between two different hosts goes without a card, and login copy names only hosts the task named', () => {
  let checked = 0;
  let crossings = 0;
  let typedCrossings = 0;
  fc.assert(
    fc.property(scenario, ({ granularity, guarded, start, goalHosts, steps }) => {
      const goal = goalHosts.map((h) => `open ${url(h, 'page')}`).join(' and ');
      const startUrl = url(start, '');
      const base = { startUrl, goal, granularity, engine: 'duckduckgo' as const, guarded };
      let sites: RunSites = startRunSites(base);

      const named = new Set([keyOf(startUrl, guarded, granularity), ...goalHosts.map((h) => keyOf(url(h, 'page'), guarded, granularity))]);
      const readHere = new Set<string>();
      for (const address of loginAddresses(base)) if (guardedDomain(address, guarded)) assert.ok(named.has(keyOf(address, guarded, granularity)), `login copy for ${address}, a host the task did not name`);
      checked++;

      let at = startUrl;
      const allowed = new Set<string>();
      for (const s of steps) {
        if (s.read) {
          sites = noteRead(sites, at);
          readHere.add(keyOf(at, guarded, granularity));
        }
        const to = url(s.to.host, s.to.path);
        // The address check: an address typed into a box, which the run has been shown, may not name another host of a guarded domain unless that host is named and nothing outside the named sites was read.
        if (guardedDomain(at, guarded) && guardedDomain(to, guarded) && keyOf(at, guarded, granularity) !== keyOf(to, guarded, granularity)) {
          const free = named.has(keyOf(to, guarded, granularity)) && [...readHere].every((r) => named.has(r));
          const checked = checkAddresses({ type: 'fill', ref: 'e1', value: to }, { sites, addresses: noteKnown({ known: new Set(), loaded: new Set() }, [to]), currentUrl: at });
          typedCrossings++;
          assert.equal(checked === null, free, `typing ${to} on ${at}: ${checked === null ? 'passed' : 'refused'} but the oracle says ${free ? 'free' : 'not free'}`);
        }
        let verdict = judgeMove(sites, { from: at, to });
        if (verdict.kind === 'ask' && s.yes) {
          sites = noteAllowed(sites, to);
          allowed.add(new URL(to).href);
          verdict = judgeMove(sites, { from: at, to });
        }
        if (verdict.kind !== 'go') continue;
        const crossed = guardedDomain(at, guarded) && guardedDomain(to, guarded) && hostKey(at) !== hostKey(to);
        if (crossed) {
          crossings++;
          const free = named.has(keyOf(to, guarded, granularity)) && [...readHere].every((r) => named.has(r));
          assert.ok(verdict.rule === 'allowed' || (verdict.rule === 'named' && free), `${at} -> ${to} crossed hosts with ${JSON.stringify(verdict)}`);
          assert.notEqual(verdict.rule, 'same-site');
        }
        sites = noteGone(sites, to, verdict);
        at = to;
        for (const hop of s.hops.map((h) => url(h.host, h.path))) {
          const hv = judgeRedirect(sites, { navigation: { from: at, to }, hop });
          if (hv.kind !== 'go') break;
          if (guardedDomain(to, guarded) && guardedDomain(hop, guarded) && hostKey(to) !== hostKey(hop)) assert.notEqual(hv.rule, 'redirect', `${to} -> ${hop} followed across hosts`);
          sites = noteGone(sites, hop, hv);
          at = hop;
        }
      }
    }),
    { numRuns: 1500 },
  );
  assert.ok(checked > 1000, 'the property ran');
  assert.ok(typedCrossings > 50, `the address check met ${typedCrossings} crossings`);
  assert.ok(crossings > 50, `the property met ${crossings} host crossings on guarded domains, so its assertion was reachable`);
});

test('positive control: the whole-domain default lets the same crossing go with no card', () => {
  const sites = startRunSites({ startUrl: 'https://mail.google.com/', goal: 'x', granularity: 'registrable', engine: 'duckduckgo' });
  assert.equal(judgeMove(sites, { from: 'https://mail.google.com/', to: 'https://script.google.com/' }).kind, 'go');
});
