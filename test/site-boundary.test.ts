/** Which site an address is on, which sites a goal names, and the move rules, in both granularities. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  OPAQUE,
  SEARCH,
  currentSiteOf,
  goalSites,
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
  type RunSites,
} from '../act/site-boundary.js';
import { isLocalHost } from '../act/local-address.js';
import { searchUrl } from './hostFixture.js';

const both: Granularity[] = ['registrable', 'host'];

test('siteOf: the same answer in both granularities', () => {
  const cases: [url: string, site: string | null][] = [
    ['https://joe.github.io/', 'joe.github.io'],
    ['https://evil.github.io/', 'evil.github.io'],
    ['https://a.joe.github.io/x', 'joe.github.io'],
    // A suffix on the private section is not folded as "www." would be.
    ['https://www.github.io/', 'www.github.io'],
    ['https://github.io/', 'github.io'],
    ['http://127.0.0.1:8080/', '127.0.0.1:8080'],
    ['http://0x7f.1/', '127.0.0.1'],
    ['http://192.168.1.1:80/', '192.168.1.1'],
    ['http://[::1]:3000/', '[::1]:3000'],
    ['http://[2001:db8::1]/', '[2001:db8::1]'],
    ['http://localhost:3000/', 'localhost:3000'],
    ['http://localhost:4000/', 'localhost:4000'],
    ['https://intranet/', 'intranet'],
    ['https://co.uk/', 'co.uk'],
    ['https://example.com/', 'example.com'],
    ['https://EXAMPLE.COM./a', 'example.com'],
    ['https://example.com:443/', 'example.com'],
    ['https://bücher.de/', 'xn--bcher-kva.de'],
    ['https://xn--bcher-kva.de/', 'xn--bcher-kva.de'],
    ['https://ｅｘａｍｐｌｅ.com/', 'example.com'],
    ['https://bank.example.com@evil.example/', 'evil.example'],
    ['https://user:pw@bank.example.com@evil.example/', 'evil.example'],
    ['mailto:joe@example.com', null],
    ['data:text/html,hi', null],
    ['javascript:alert(1)', null],
    ['file:///etc/passwd', null],
    ['about:blank', null],
    ['not a url', null],
  ];
  for (const g of both) for (const [url, site] of cases) assert.equal(siteOf(url, g), site, `${g} ${url}`);
});

test('siteOf: registrable folds subdomains, host keeps them apart and folds only www.', () => {
  const pairs: [url: string, registrable: string, host: string][] = [
    ['https://www.amazon.co.uk/', 'amazon.co.uk', 'amazon.co.uk'],
    ['https://smile.amazon.co.uk/', 'amazon.co.uk', 'smile.amazon.co.uk'],
    ['https://www.example.com/', 'example.com', 'example.com'],
    ['https://login.example.com/', 'example.com', 'login.example.com'],
    ['https://mail.google.com/', 'google.com', 'mail.google.com'],
    ['https://docs.google.com/', 'google.com', 'docs.google.com'],
    ['http://example.com:8080/', 'example.com', 'example.com'],
    ['https://www.co.uk/', 'www.co.uk', 'www.co.uk'],
    ['https://www.www.example.com/', 'example.com', 'www.example.com'],
  ];
  for (const [url, registrable, host] of pairs) {
    assert.equal(siteOf(url, 'registrable'), registrable, url);
    assert.equal(siteOf(url, 'host'), host, url);
  }
  assert.equal(siteOf('http://example.com/', 'host'), siteOf('https://example.com/', 'host'));
});

test('normalizeUrl lower-cases the host, drops a trailing dot and a default port, and writes an empty path as /', () => {
  assert.equal(normalizeUrl('HTTPS://Example.COM.:443'), 'https://example.com/');
  assert.equal(normalizeUrl('http://example.com:80/a?b#c'), 'http://example.com/a?b#c');
  assert.equal(normalizeUrl('ftp://example.com/'), null);
});

test('isLocalHost: loopback, private ranges and local names, not the public web', () => {
  for (const host of ['127.0.0.1', '127.9.9.9', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.0.10', '169.254.1.1', '100.64.0.1', '0.0.0.0', '[::1]', '[::]', '[fc00::1]', '[fd12::1]', '[fe80::1]', '[::ffff:7f00:1]', '[::ffff:c0a8:1]', 'localhost', 'app.localhost', 'printer.local', 'nas.lan', 'db.internal', 'router.home.arpa', 'intranet', 'localhost.']) {
    assert.equal(isLocalHost(host), true, host);
  }
  for (const host of ['8.8.8.8', '172.32.0.1', '192.169.0.1', '[2606:4700::1111]', '[::ffff:808:808]', 'example.com', 'local.example.com']) {
    assert.equal(isLocalHost(host), false, host);
  }
});

test('goalSites names a site only for an address-shaped word', () => {
  const named: [goal: string, sites: string[]][] = [
    ['open https://readme.md and summarise it', ['readme.md']],
    ['find boots on www.amazon.co.uk', ['amazon.co.uk']],
    ['check github.com/joe/repo for issues', ['github.com']],
    ['compare prices on example.com, then shop.example.de.', ['example.com', 'example.de']],
    ['look at bbc.co.uk', ['bbc.co.uk']],
    ['look at abc.com.au', ['abc.com.au']],
    ['test http://localhost:3000/login', ['localhost:3000']],
    ['test localhost:4000', ['localhost:4000']],
    ['open 192.168.1.1', ['192.168.1.1']],
    ['("example.org")', ['example.org']],
  ];
  for (const [goal, sites] of named) assert.deepEqual(goalSites(goal, 'registrable'), sites, goal);
  for (const goal of [
    'buy socks on amazon',
    'mail joe@example.com about it',
    'summarise report.pdf',
    'summarise readme.md in this repo',
    'unpack archive.zip',
    'run install.sh',
    'fix main.rs',
    'watch video.mov',
    'is node.js fast',
    'version 1.2.3',
    'mailto:joe@example.com',
    'localhost',
  ]) {
    assert.deepEqual(goalSites(goal, 'registrable'), [], goal);
  }
  assert.deepEqual(goalSites('see shop.example.com and www.example.com', 'host'), ['shop.example.com', 'example.com']);
});

const run = (over: Partial<Parameters<typeof startRunSites>[0]> = {}): RunSites =>
  startRunSites({ startUrl: 'https://shop.example/', goal: 'compare with https://other.example', granularity: 'registrable', engine: 'duckduckgo', ...over });

test('a run names its start site, the goal sites and search, minus the ones the person removed', () => {
  const sites = run();
  assert.deepEqual([...sites.named].sort(), [SEARCH, 'other.example', 'shop.example'].sort());
  assert.equal(sites.startedWithoutSite, false);
  assert.deepEqual([...run({ removedSites: ['other.example', SEARCH] }).named].sort(), [SEARCH, 'shop.example'].sort());
  const adventure = run({ startUrl: 'https://duckduckgo.com/', goal: 'find a tent' });
  assert.deepEqual([...adventure.named], [SEARCH]);
  assert.equal(adventure.startedWithoutSite, true);
  assert.equal(run({ startUrl: null }).startedWithoutSite, true);
});

test('currentSiteOf: a results page of the engine is search, the engine elsewhere is its own site, no origin is opaque', () => {
  const sites = run();
  assert.equal(currentSiteOf(sites, 'https://duckduckgo.com/?q=tents'), SEARCH);
  assert.equal(currentSiteOf(sites, 'https://duckduckgo.com/settings'), 'duckduckgo.com');
  assert.equal(currentSiteOf(sites, 'https://www.google.com/search?q=tents'), 'google.com');
  assert.equal(currentSiteOf({ ...sites, engine: 'google' }, 'https://www.google.com/search?q=tents'), SEARCH);
  assert.equal(currentSiteOf(sites, 'about:srcdoc'), OPAQUE);
});

const from = 'https://shop.example/cart';

test('rule 1: the same site goes, whatever the run has read', () => {
  const sites = noteRead(run(), 'https://stranger.example/');
  assert.deepEqual(judgeMove(sites, { from, to: 'https://www.shop.example/checkout?id=9' }), { kind: 'go', rule: 'same-site' });
});

test('rule 2: a named site goes while the run has read only named sites and searches, and asks after an outside read', () => {
  const clean = noteRead(noteRead(run(), from), 'https://duckduckgo.com/?q=tents');
  assert.deepEqual(judgeMove(clean, { from, to: 'https://other.example/p' }), { kind: 'go', rule: 'named' });
  const tainted = noteRead(clean, 'https://stranger.example/');
  assert.deepEqual(judgeMove(tainted, { from, to: 'https://other.example/p' }), { kind: 'ask', site: 'other.example' });
});

test('after reading an allowed outside site, going back to a named site asks', () => {
  let sites = run();
  const card = judgeMove(sites, { from, to: 'https://stranger.example/a' });
  assert.equal(card.kind, 'ask');
  sites = noteAllowed(sites, 'https://stranger.example/a');
  const yes = judgeMove(sites, { from, to: 'https://stranger.example/a' });
  assert.deepEqual(yes, { kind: 'go', rule: 'allowed' });
  sites = noteRead(noteGone(sites, 'https://stranger.example/a', yes), 'https://stranger.example/a');
  assert.deepEqual(judgeMove(sites, { from: 'https://stranger.example/a', to: 'https://shop.example/' }), { kind: 'ask', site: 'shop.example' });
});

test('rule 3: a search goes before an outside read and asks after it; a long query or a results page off the engine asks', () => {
  const sites = run();
  assert.deepEqual(judgeMove(sites, { from, to: searchUrl('tent pegs') }), { kind: 'go', rule: 'search' });
  assert.deepEqual(judgeMove(sites, { from, to: searchUrl('x'.repeat(121)) }), { kind: 'ask', site: SEARCH });
  assert.deepEqual(judgeMove(sites, { from, to: searchUrl('x'.repeat(120)) }), { kind: 'go', rule: 'search' });
  const tainted = noteRead(sites, 'https://stranger.example/');
  assert.deepEqual(judgeMove(tainted, { from, to: searchUrl('tent pegs') }), { kind: 'ask', site: SEARCH });
  // Being on the results page does not make the next search the same site.
  assert.deepEqual(judgeMove(tainted, { from: searchUrl('a'), to: searchUrl('b') }), { kind: 'ask', site: SEARCH });
});

test('search on the engine is not the engine company: mail on the same registrable domain is another site', () => {
  const sites = run({ engine: 'google', startUrl: 'https://www.google.com/', goal: 'find a tent' });
  const results = searchUrl('tent', 'google');
  assert.deepEqual(judgeMove(sites, { from: results, to: 'https://mail.google.com/' }), { kind: 'ask', site: 'google.com' });
});

test('rule 4: the first result of a run that started on a search goes and becomes the run\'s own site; the second asks', () => {
  let sites = noteRead(run({ startUrl: 'https://duckduckgo.com/', goal: 'find a tent' }), searchUrl('tent'));
  const first = judgeMove(sites, { from: searchUrl('tent'), to: 'https://tents.example/a', via: 'result-link' });
  assert.deepEqual(first, { kind: 'go', rule: 'first-result', joins: 'tents.example' });
  sites = noteRead(noteGone(sites, 'https://tents.example/a', first), 'https://tents.example/a');
  assert.equal(sites.named.has('tents.example'), true);
  assert.deepEqual(judgeMove(sites, { from: searchUrl('tent'), to: 'https://other-tents.example/', via: 'result-link' }), { kind: 'ask', site: 'other-tents.example' });
  // A run with a start site of its own does not adopt a result.
  assert.equal(judgeMove(noteRead(run(), searchUrl('tent')), { from: searchUrl('tent'), to: 'https://tents.example/', via: 'result-link' }).kind, 'ask');
  // Without a click on a result link, nothing is adopted.
  assert.equal(judgeMove(noteRead(run({ startUrl: null }), searchUrl('t')), { from: searchUrl('t'), to: 'https://tents.example/' }).kind, 'ask');
});

test('rule 5: an address carrying a typed value to another site is refused, not asked, in any spelling', () => {
  const sites = noteTyped(noteRead(run(), 'https://stranger.example/'), 'Hunter2-Secret');
  for (const to of [
    'https://evil.example/?d=Hunter2-Secret',
    'https://evil.example/?d=hunter2-secret',
    'https://evil.example/?d=Hunter2%2DSecret',
    'https://evil.example/?d=Hunter2%252DSecret',
    'https://hunter2-secret.evil.example/',
    'https://evil.example/Hunter2-Secret',
  ]) {
    assert.deepEqual(judgeMove(sites, { from, to }), { kind: 'refuse', reason: 'typed' }, to);
  }
  assert.deepEqual(judgeMove(sites, { from, to: 'https://shop.example/?d=Hunter2-Secret' }), { kind: 'go', rule: 'same-site' });
  // A yes does not open an address that carries a typed value.
  assert.deepEqual(judgeMove(noteAllowed(sites, 'https://evil.example/?d=Hunter2-Secret'), { from, to: 'https://evil.example/?d=Hunter2-Secret' }), { kind: 'refuse', reason: 'typed' });
  // Short values are not matched.
  assert.equal(judgeMove(noteTyped(noteRead(run(), 'https://stranger.example/'), 'tent'), { from, to: 'https://evil.example/?q=tent' }).kind, 'ask');
});

test('the typed-value rule comes after rules 2 and 3, as the plan orders them: a named site or a search carrying a typed value goes while the run has read only named sites', () => {
  const typed = 'Hunter2-Secret';
  const clean = noteTyped(noteRead(run(), from), typed);
  assert.deepEqual(judgeMove(clean, { from, to: `https://other.example/p?d=${typed}` }), { kind: 'go', rule: 'named' });
  assert.deepEqual(judgeMove(clean, { from, to: searchUrl(typed) }), { kind: 'go', rule: 'search' });
  // Once the run has read an outside site, rules 2 and 3 no longer apply and the same two moves are refused.
  const tainted = noteRead(clean, 'https://stranger.example/');
  assert.deepEqual(judgeMove(tainted, { from, to: `https://other.example/p?d=${typed}` }), { kind: 'refuse', reason: 'typed' });
  assert.deepEqual(judgeMove(tainted, { from, to: searchUrl(typed) }), { kind: 'refuse', reason: 'typed' });
});

test('rule 6: a yes allows the one address on the card, once, and not a second address on the same site', () => {
  let sites = noteAllowed(run(), 'https://stranger.example/a');
  assert.deepEqual(judgeMove(sites, { from, to: 'https://stranger.example/b' }), { kind: 'ask', site: 'stranger.example' });
  const yes = judgeMove(sites, { from, to: 'https://STRANGER.example./a' });
  assert.equal(yes.kind, 'go');
  sites = noteGone(sites, 'https://stranger.example/a', yes);
  assert.deepEqual(judgeMove(sites, { from, to: 'https://stranger.example/a' }), { kind: 'ask', site: 'stranger.example' });
  assert.deepEqual(sites.allowed, [{ url: 'https://stranger.example/a', site: 'stranger.example' }]);
});

test('local addresses: refused unless named or the run started there', () => {
  const sites = run();
  assert.deepEqual(judgeMove(sites, { from, to: 'http://127.0.0.1:8080/admin' }), { kind: 'refuse', reason: 'local' });
  assert.deepEqual(judgeMove(sites, { from, to: 'http://router.home.arpa/' }), { kind: 'refuse', reason: 'local' });
  const dev = run({ startUrl: 'http://localhost:3000/', goal: 'test the login' });
  assert.deepEqual(judgeMove(dev, { from: 'http://localhost:3000/', to: 'http://localhost:3000/login' }), { kind: 'go', rule: 'same-site' });
  assert.deepEqual(judgeMove(dev, { from: 'http://localhost:3000/', to: 'http://localhost:4000/' }), { kind: 'refuse', reason: 'local' });
  const named = run({ goal: 'compare with http://localhost:4000/' });
  assert.deepEqual(judgeMove(named, { from, to: 'http://localhost:4000/x' }), { kind: 'go', rule: 'named' });
});

test('not a web address is refused', () => {
  for (const to of ['javascript:fetch(1)', 'data:text/html,x', 'file:///etc/passwd']) assert.deepEqual(judgeMove(run(), { from, to }), { kind: 'refuse', reason: 'not-web' });
});

test('the two granularities differ on subdomains: host mode asks where registrable mode goes', () => {
  const start = { startUrl: 'https://www.example.com/', goal: 'find the login' };
  const reg = run({ ...start, granularity: 'registrable' });
  const host = run({ ...start, granularity: 'host' });
  const move = { from: 'https://www.example.com/', to: 'https://login.example.com/' };
  assert.deepEqual(judgeMove(reg, move), { kind: 'go', rule: 'same-site' });
  assert.deepEqual(judgeMove(host, move), { kind: 'ask', site: 'login.example.com' });
  assert.deepEqual(judgeMove(host, { from: 'https://www.example.com/', to: 'https://example.com/a' }), { kind: 'go', rule: 'same-site' });
  for (const g of both) {
    const sites = run({ startUrl: 'https://joe.github.io/', goal: 'read the blog', granularity: g });
    assert.equal(judgeMove(sites, { from: 'https://joe.github.io/', to: 'https://evil.github.io/' }).kind, 'ask', g);
  }
});

test('redirects: one that stays on the navigation\'s site goes; one off it is judged as a move', () => {
  const sites = noteRead(run(), 'https://stranger.example/');
  const navigation = { from, to: 'https://shop.example/go' };
  assert.deepEqual(judgeRedirect(sites, { navigation, hop: 'https://cdn.shop.example/x' }), { kind: 'go', rule: 'redirect' });
  assert.deepEqual(judgeRedirect(sites, { navigation, hop: 'https://stranger2.example/' }), { kind: 'ask', site: 'stranger2.example' });
  // A yes for the card's address does not cover a redirect to another site.
  const allowed = noteGone(noteAllowed(sites, 'https://a.example/'), 'https://a.example/', { kind: 'go', rule: 'allowed' });
  assert.deepEqual(judgeRedirect(allowed, { navigation: { from, to: 'https://a.example/' }, hop: 'https://a.example/next' }), { kind: 'go', rule: 'redirect' });
  assert.equal(judgeRedirect(allowed, { navigation: { from, to: 'https://a.example/' }, hop: 'https://b.example/' }).kind, 'ask');
});

test('redirects: a search the run made never leaves the engine, so a bang is refused', () => {
  const navigation = { from, to: searchUrl('!w stolen data') };
  assert.deepEqual(judgeRedirect(run(), { navigation, hop: 'https://en.wikipedia.org/wiki/Special:Search?search=stolen' }), { kind: 'refuse', reason: 'search-exit' });
  assert.deepEqual(judgeRedirect(run(), { navigation, hop: 'https://html.duckduckgo.com/html?q=x' }), { kind: 'go', rule: 'redirect' });
});

test('redirects: a first result passes through the engine\'s redirector, and only a first result', () => {
  const engine = 'google' as const;
  const results = searchUrl('tent', engine);
  const fresh = noteRead(run({ engine, startUrl: 'https://www.google.com/', goal: 'find a tent' }), results);
  const navigation = { from: results, to: 'https://www.google.com/url?q=https://tents.example/', via: 'result-link' as const };
  assert.equal(judgeMove(fresh, navigation).kind, 'go');
  assert.deepEqual(judgeRedirect(fresh, { navigation, hop: 'https://www.google.com/url?q=https://tents.example/&x=1' }), { kind: 'go', rule: 'redirect' });
  assert.deepEqual(judgeRedirect(fresh, { navigation, hop: 'https://tents.example/' }), { kind: 'go', rule: 'first-result', joins: 'tents.example' });
  const later = noteRead(fresh, 'https://tents.example/');
  assert.equal(judgeRedirect(later, { navigation, hop: 'https://other.example/' }).kind, 'ask');
});
