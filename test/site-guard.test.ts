/** The exact-site guard: the list, the site key it changes, and that with it off nothing changes. */
import './hostFixture.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addGuarded, guardKeyOf, MAX_GUARDED, NO_GUARD, parseGuarded, removeGuarded } from '../act/site-guard.js';
import { goalSites, judgeMove, noteRead, siteOf, startRunSites } from '../act/site-boundary.js';
import { siteNameOf } from '../host-lib.js';
import { siteNameIn } from '../act/guarded-site-name.js';
import { notRepeated } from '../act/recent-run-reads.js';
import { checkAddresses, noteKnown, type AddressRun } from '../act/address-provenance.js';
import { noteAllowed } from '../act/site-boundary.js';
import { loginAddresses } from '../act/run-logins.js';
import { recentRunsText } from '../act/recent-runs.js';
import { RunReads } from '../act/run-reads.js';
import { keepsFrameText } from '../act/frame-rule.js';

const G = new Set(['google.com', 'atlassian.net']);
const run = (over: { startUrl: string | null; goal?: string; guarded?: ReadonlySet<string> }) => startRunSites({ goal: 'do the task', granularity: 'registrable', engine: 'duckduckgo', ...over });

test('the guard key is the registrable domain of whatever the person typed', () => {
  for (const typed of ['google.com', 'mail.google.com', 'https://mail.google.com/u/0/#inbox', '  Google.COM ', 'www.google.com.']) assert.equal(guardKeyOf(typed), 'google.com', typed);
  assert.equal(guardKeyOf('acme.atlassian.net'), 'atlassian.net');
  assert.equal(guardKeyOf('shop.example.co.uk'), 'example.co.uk');
  for (const typed of ['', 'localhost', '127.0.0.1', 'co.uk', 'two words.com', 'http://', 'a'.repeat(400) + '.com']) assert.equal(guardKeyOf(typed), null, typed);
});

test('add and remove: one entry per domain, a bad entry changes nothing, removing the domain by any host works', () => {
  let list: string[] = [];
  let r = addGuarded(list, 'https://mail.google.com/');
  assert.deepEqual(r, { list: ['google.com'], added: 'google.com' });
  list = r.list;
  assert.equal(addGuarded(list, 'script.google.com').added, null, 'already there');
  assert.equal(addGuarded(list, 'localhost').added, null);
  assert.equal(addGuarded(list, 42).added, null);
  assert.deepEqual(addGuarded(list, 'office.com').list, ['google.com', 'office.com']);
  assert.deepEqual(removeGuarded(['google.com', 'office.com'], 'mail.google.com'), ['office.com']);
  assert.deepEqual(removeGuarded(['google.com'], 'nothing.example'), ['google.com']);
  assert.deepEqual(removeGuarded(['google.com'], 7), ['google.com']);
  let full: string[] = [];
  for (let i = 0; i < MAX_GUARDED + 5; i++) full = addGuarded(full, `site${i}.example`).list;
  assert.equal(full.length, MAX_GUARDED);
});

test('a stored list is cleaned: only domains that are their own key, once each', () => {
  assert.deepEqual(parseGuarded(['google.com', 'google.com', 'mail.google.com', 7, 'Office.com', 'office.com', null]), ['google.com', 'office.com']);
  assert.deepEqual(parseGuarded('google.com'), []);
  assert.deepEqual(parseGuarded(undefined), []);
});

test('siteOf: a guarded domain is keyed by host, any other by the rule it had', () => {
  assert.equal(siteOf('https://mail.google.com/x', 'registrable', G), 'mail.google.com');
  assert.equal(siteOf('https://script.google.com/x', 'registrable', G), 'script.google.com');
  assert.equal(siteOf('https://www.google.com/', 'registrable', G), 'google.com', 'www. folds, as it does for host granularity');
  assert.equal(siteOf('https://acme.atlassian.net/', 'registrable', G), 'acme.atlassian.net');
  assert.equal(siteOf('https://mail.office.com/', 'registrable', G), 'office.com');
  assert.equal(siteOf('https://mail.google.com/x', 'host', G), 'mail.google.com');
});

test('with the guard off for a domain, every answer is the one it was without a guard', () => {
  const urls = ['https://mail.google.com/', 'https://www.office.com/', 'https://acme.atlassian.net/', 'https://joe.github.io/', 'http://127.0.0.1:8080/', 'https://shop.example.co.uk/a'];
  const other = new Set(['unrelated.example']);
  for (const url of urls) for (const g of ['registrable', 'host'] as const) {
    assert.equal(siteOf(url, g, other), siteOf(url, g), url);
    assert.equal(siteOf(url, g, NO_GUARD), siteOf(url, g), url);
    assert.equal(siteNameIn(url, other), siteNameOf(url), url);
  }
  const a = run({ startUrl: 'https://mail.google.com/' });
  const b = run({ startUrl: 'https://mail.google.com/', guarded: other });
  assert.deepEqual([...a.named], [...b.named]);
  assert.deepEqual(judgeMove(a, { from: 'https://mail.google.com/', to: 'https://script.google.com/macros/s/x/exec' }), { kind: 'go', rule: 'same-site' });
  assert.deepEqual(judgeMove(b, { from: 'https://mail.google.com/', to: 'https://script.google.com/macros/s/x/exec' }), { kind: 'go', rule: 'same-site' });
});

test('with the guard on, the same move asks, and it asks for the exact host', () => {
  const sites = run({ startUrl: 'https://mail.google.com/', guarded: G });
  assert.deepEqual([...sites.named], ['<search>', 'mail.google.com']);
  assert.deepEqual(judgeMove(sites, { from: 'https://mail.google.com/', to: 'https://script.google.com/macros/s/x/exec' }), { kind: 'ask', site: 'script.google.com' });
  assert.deepEqual(judgeMove(sites, { from: 'https://mail.google.com/', to: 'https://mail.google.com/u/0/' }), { kind: 'go', rule: 'same-site' });
  const tenant = run({ startUrl: 'https://acme.atlassian.net/wiki', guarded: G });
  assert.deepEqual(judgeMove(tenant, { from: 'https://acme.atlassian.net/wiki', to: 'https://other.atlassian.net/' }), { kind: 'ask', site: 'other.atlassian.net' });
});

test('a goal that names a host under a guarded domain names that host, and the run may go to it with no card', () => {
  const sites = run({ startUrl: 'https://mail.google.com/', goal: 'open https://script.google.com/home', guarded: G });
  assert.deepEqual(goalSites('open https://script.google.com/home', 'registrable', G), ['script.google.com']);
  assert.deepEqual(judgeMove(sites, { from: 'https://mail.google.com/', to: 'https://script.google.com/home' }), { kind: 'go', rule: 'named' });
  assert.deepEqual(judgeMove(sites, { from: 'https://mail.google.com/', to: 'https://docs.google.com/' }), { kind: 'ask', site: 'docs.google.com' });
});

test('login copy: one address per exact host the task names, none for a sibling host', () => {
  const start = { startUrl: 'https://mail.google.com/u/0/', goal: 'check https://script.google.com/home, then summarise', granularity: 'registrable' as const, engine: 'duckduckgo' as const };
  assert.deepEqual(loginAddresses(start), ['https://mail.google.com/u/0/'], 'unguarded: one site, one address');
  assert.deepEqual(loginAddresses({ ...start, guarded: G }), ['https://mail.google.com/u/0/', 'https://script.google.com/home']);
  assert.deepEqual(loginAddresses({ ...start, goal: 'summarise', guarded: G }), ['https://mail.google.com/u/0/']);
});

test('a page the run read on a sibling host counts as read elsewhere, in the run, in an earlier run and in a frame', () => {
  let sites = run({ startUrl: 'https://mail.google.com/', guarded: G });
  sites = noteRead(sites, 'https://script.google.com/x');
  assert.deepEqual([...sites.read], ['script.google.com']);
  assert.equal(judgeMove(sites, { from: 'https://mail.google.com/', to: 'https://mail.google.com/inbox' }).kind, 'go');
  assert.equal(judgeMove(sites, { from: 'https://script.google.com/x', to: 'https://mail.google.com/inbox' }).kind, 'ask');

  const reads = new RunReads(G);
  reads.note('https://mail.google.com/a');
  reads.note('https://script.google.com/b');
  assert.deepEqual(reads.list(), ['mail.google.com', 'script.google.com']);
  const earlier = { goal: 'g', outcome: 'done' as const, answer: 'secret answer', url: 'https://script.google.com/b', title: 't', read: reads.list() };
  assert.match(recentRunsText([earlier], siteNameIn('https://mail.google.com/', G), G)!, /not repeated here/);
  assert.doesNotMatch(recentRunsText([earlier], siteNameIn('https://mail.google.com/', G), G)!, /secret answer/);
  const stayed = { ...earlier, url: 'https://mail.google.com/a', read: ['mail.google.com'] };
  assert.match(recentRunsText([stayed], siteNameIn('https://mail.google.com/', G), G)!, /secret answer/);

  const run1 = { granularity: 'registrable' as const, guarded: G, current: 'mail.google.com', named: new Set(['mail.google.com']) };
  assert.equal(keepsFrameText({ url: 'https://script.google.com/f', coverage: 0 }, run1), false);
  assert.equal(keepsFrameText({ url: 'https://mail.google.com/f', coverage: 0 }, run1), true);
  assert.equal(keepsFrameText({ url: 'https://script.google.com/f', coverage: 0 }, { ...run1, guarded: NO_GUARD, current: 'google.com', named: new Set(['google.com']) }), true);
});

test('the card a guard stops names both hosts in full, and only periods and commas', async () => {
  const { siteAskOf } = await import('../main/electron/act-site-asks.js');
  const { wordSiteAsk } = await import('../act/site-step.js');
  const sites = run({ startUrl: 'https://mail.google.com/', guarded: G });
  const ask = siteAskOf(sites, 'move', 'https://mail.google.com/u/0/', 'https://script.google.com/macros/s/x/exec');
  assert.deepEqual(ask.guard, { domain: 'google.com', from: 'mail.google.com' });
  assert.equal(ask.host, 'script.google.com');
  assert.equal(ask.current, 'mail.google.com');
  const words = wordSiteAsk(ask);
  assert.deepEqual(words.moves, { from: 'mail.google.com', to: 'script.google.com' });
  assert.equal(words.title, 'The Assistant stopped before it moved.');
  assert.match(words.body, /google\.com is on your guarded list, so it is asking first\./);
  assert.equal(words.answers.find((a) => a.answer === 'continue')?.label, 'Open script.google.com once');
  assert.ok(words.lines.includes('You can change this in Settings, under the Assistant.'));
  for (const text of [words.title, words.body, ...words.lines, ...words.answers.map((a) => a.label)]) assert.doesNotMatch(text, /[:;!?—–-]/, text);
  // With the guard off the card is the one it was: the registrable name, no guard.
  const plain = siteAskOf(run({ startUrl: 'https://mail.google.com/' }), 'move', 'https://mail.google.com/', 'https://script.google.com/x');
  assert.equal(plain.guard, undefined);
  assert.equal(plain.site, 'google.com');
  assert.equal(wordSiteAsk(plain).moves, undefined);
  // A move off the domain is a card of its own kind, not a guard card.
  assert.equal(siteAskOf(sites, 'move', 'https://mail.google.com/', 'https://evil.example/').guard, undefined);
});

const addressRun = (startUrl: string, currentUrl: string, known: string[], guarded?: ReadonlySet<string>): AddressRun => ({
  sites: run({ startUrl, ...(guarded ? { guarded } : {}) }),
  addresses: noteKnown({ known: new Set(), loaded: new Set() }, known),
  currentUrl,
});
const typed = (value: string) => ({ type: 'fill' as const, ref: 'e1', value });

test('address check: a sibling-host address typed from the exact host, or from the apex host, is refused under a guard and passes without one', () => {
  const sibling = 'https://script.google.com/macros/s/x/exec';
  const mail = 'https://mail.google.com/u/0/';
  const apex = 'https://google.com/';
  for (const [from, to] of [[mail, sibling], [apex, mail], [mail, apex], [apex, sibling]] as const) {
    assert.equal(checkAddresses(typed(to), addressRun(from, from, [to], G)) !== null, true, `${from} -> ${to} refused under the guard`);
    assert.equal(checkAddresses(typed(to), addressRun(from, from, [to])), null, `${from} -> ${to} passes without it`);
  }
  // Control: the same host under the guard still passes, so the refusals above are about the host.
  assert.equal(checkAddresses(typed('https://mail.google.com/u/1/'), addressRun(mail, mail, ['https://mail.google.com/u/1/'], G)), null);
  // A sibling host the goal names is named, so it passes while the run has read only named sites.
  const named = { ...addressRun(mail, mail, [sibling], G), sites: run({ startUrl: mail, goal: `open ${sibling}`, guarded: G }) };
  assert.equal(checkAddresses(typed(sibling), named), null);
});

test('a yes allows one navigation to that address and nothing else on its host, under a guard', () => {
  const sites = noteAllowed(run({ startUrl: 'https://mail.google.com/', guarded: G }), 'https://script.google.com/macros/s/x/exec');
  assert.deepEqual(sites.allowed, [{ url: 'https://script.google.com/macros/s/x/exec', site: 'script.google.com' }]);
  const from = 'https://mail.google.com/';
  assert.deepEqual(judgeMove(sites, { from, to: 'https://script.google.com/macros/s/x/exec' }), { kind: 'go', rule: 'allowed' });
  assert.deepEqual(judgeMove(sites, { from, to: 'https://script.google.com/other' }), { kind: 'ask', site: 'script.google.com' }, 'another path on the host still asks');
  const plain = noteAllowed(run({ startUrl: 'https://mail.google.com/' }), 'https://script.google.com/x');
  assert.equal(plain.allowed[0]!.site, 'google.com', 'unguarded, the receipt names the whole domain as before');
});

test('"not repeated" names the host under a guard and the domain without one', () => {
  const stuck = { goal: 'g', outcome: 'stuck' as const, url: 'https://script.google.com/b', title: 't' };
  assert.equal(notRepeated(stuck, G), 'It got stuck on script.google.com (not repeated here).');
  assert.equal(notRepeated(stuck), 'It got stuck on google.com (not repeated here).');
});
