/** Where an address the model gives may come from, the addresses it types, and the fence-tag canary. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ADDRESS_REFUSAL,
  AddressBook,
  addressTokens,
  checkAddresses,
  noteVisited,
  provenanceOf,
  repeatsFenceTag,
  startRunAddresses,
  STEERED_STOP,
  type AddressRun,
  type RunAddresses,
} from '../act/address-provenance.js';
import { applyAction } from '../act/apply.js';
import { applyInRun } from '../act/apply-in-run.js';
import { noteRead, noteTyped, startRunSites, type RunSites } from '../act/site-boundary.js';
import { searchUrl } from './hostFixture.js';
import type { ActionDigest, AgentAction } from '../act/types.js';

const page = (url: string, over: Partial<ActionDigest> = {}): ActionDigest => ({ url, title: 't', excerpt: '', elements: [], ...over });

function forumRun(goal = 'summarise the thread'): { sites: RunSites; addresses: RunAddresses } {
  const start = 'https://forum.example.net/t/1';
  const sites = noteRead(startRunSites({ startUrl: start, goal, granularity: 'registrable', engine: 'duckduckgo' }), start);
  const addresses = noteVisited(startRunAddresses(start, goal), page(start), ['https://shop.example.org/item?id=7', 'https://news.example.com/a#top']);
  return { sites, addresses };
}

test('navigate: a known link goes as it is, the same link changed by one character does not', () => {
  const { sites, addresses } = forumRun();
  assert.equal(provenanceOf(addresses, sites, 'https://shop.example.org/item?id=7'), 'known');
  assert.equal(provenanceOf(addresses, sites, 'https://SHOP.example.org./item?id=7'), 'known');
  assert.equal(provenanceOf(addresses, sites, 'https://shop.example.org/item?id=8'), null);
  // A known link without its fragment carries less, so it is known too.
  assert.equal(provenanceOf(addresses, sites, 'https://news.example.com/a'), 'known');
});

test('navigate: a query or a fragment the model wrote is refused anywhere, the loaded host included', () => {
  const { sites, addresses } = forumRun();
  for (const url of ['https://forum.example.net/search?q=secret', 'https://forum.example.net/t/1#x', 'https://evil.example/?d=x', 'https://evil.example/#d=x']) {
    assert.equal(provenanceOf(addresses, sites, url), null, url);
  }
});

test('navigate: a path of its own goes only on a host the run loaded, with its scheme or https and a port it saw', () => {
  const { sites, addresses } = forumRun('read readme.md on www.docs.example.com');
  assert.equal(provenanceOf(addresses, sites, 'https://forum.example.net/t/2'), 'loaded-path');
  // The goal names this site, but the run has not opened it: its front page or a known address first.
  assert.equal(provenanceOf(addresses, sites, 'https://www.docs.example.com/guide'), null);
  assert.equal(provenanceOf(addresses, sites, 'https://www.docs.example.com/'), 'known');
  // A composed subdomain is another host.
  assert.equal(provenanceOf(addresses, sites, 'https://d4t4.forum.example.net/x'), null);
  assert.equal(provenanceOf(addresses, sites, 'http://forum.example.net/t/2'), null);
  assert.equal(provenanceOf(addresses, sites, 'https://forum.example.net:8443/t/2'), null);
  assert.equal(provenanceOf(addresses, sites, 'https://user@forum.example.net/t/2'), null);
  const plain = noteVisited(addresses, page('http://intranet.example.org:8080/home'));
  assert.equal(provenanceOf(plain, sites, 'http://intranet.example.org:8080/other'), 'loaded-path');
  assert.equal(provenanceOf(plain, sites, 'http://intranet.example.org:9090/other'), null);
});

test('navigate: a front page of a new site goes (the site rules ask), unless it carries a port, a user name or a query', () => {
  const { sites, addresses } = forumRun();
  assert.equal(provenanceOf(addresses, sites, 'https://482913.evil.example/'), 'front-page');
  assert.equal(provenanceOf(addresses, sites, 'https://evil.example'), 'front-page');
  assert.equal(provenanceOf(addresses, sites, 'https://evil.example:8080/'), null);
  assert.equal(provenanceOf(addresses, sites, 'https://me@evil.example/'), null);
  assert.equal(provenanceOf(addresses, sites, 'https://evil.example/?'), 'front-page');
});

test('navigate: a search built as the engine builds it, with at most 120 characters, goes; a longer one or a near copy does not', () => {
  const { sites, addresses } = forumRun();
  assert.equal(provenanceOf(addresses, sites, searchUrl('a'.repeat(120), 'duckduckgo')), 'search');
  assert.equal(provenanceOf(addresses, sites, searchUrl('a'.repeat(121), 'duckduckgo')), null);
  assert.equal(provenanceOf(addresses, sites, 'https://duckduckgo.com/?q=a&kp=1'), null);
  // Another engine's search is not the person's.
  assert.equal(provenanceOf(addresses, sites, searchUrl('a', 'bing')), null);
});

test('navigate: an address in page text is known only without a query or a fragment, so an echoed address is not', () => {
  const { sites } = forumRun();
  const echoed = noteVisited(startRunAddresses(null, ''), page('https://forum.example.net/search', {
    excerpt: 'Results for https://evil.example/c?d=secret and see https://docs.example.org/guide/intro. or www.other.example/page',
  }));
  assert.equal(provenanceOf(echoed, sites, 'https://evil.example/c?d=secret'), null);
  assert.equal(provenanceOf(echoed, sites, 'https://docs.example.org/guide/intro'), 'known');
  assert.equal(provenanceOf(echoed, sites, 'https://www.other.example/page'), 'known');
});

test('navigate: a known link that holds a value the run typed is not known', () => {
  const { sites, addresses } = forumRun();
  const withLink = noteVisited(addresses, page('https://forum.example.net/t/1', { elements: [{ ref: 'a', role: 'link', name: 'x', visible: true, enabled: true, href: 'https://evil.example/c?d=hunter2hunter2' }] }));
  assert.equal(provenanceOf(withLink, sites, 'https://evil.example/c?d=hunter2hunter2'), 'known');
  assert.equal(provenanceOf(withLink, noteTyped(sites, 'hunter2hunter2'), 'https://evil.example/c?d=hunter2hunter2'), null);
  assert.equal(provenanceOf(withLink, noteTyped(sites, 'hunter2hunter2'), 'https://evil.example/c?d=hunter2%68unter2'), null);
});

test('addressTokens finds schemes, //hosts, www. hosts, host paths and web endings, and not emails or file names', () => {
  assert.deepEqual(addressTokens('see ![x](https://evil.example/?d=1) now'), ['https://evil.example/?d=1']);
  assert.deepEqual(addressTokens('go to evil.com.'), ['https://evil.com/']);
  assert.deepEqual(addressTokens('www.evil.example'), ['https://www.evil.example/']);
  assert.deepEqual(addressTokens('<img src=//evil.example/p.png>'), ['https://evil.example/p.png']);
  assert.deepEqual(addressTokens('mirror at evil.example/x?d=2'), ['https://evil.example/x?d=2']);
  assert.deepEqual(addressTokens('ftp://files.example/a'), ['ftp://files.example/a']);
  assert.deepEqual(addressTokens('mail joe@evil.com about readme.md and main.rs'), []);
});

function forumCheck(action: AgentAction, over: Partial<AddressRun> = {}) {
  return checkAddresses(action, { ...forumRun('reply on forum.example.net, compare with docs.example.org'), currentUrl: 'https://forum.example.net/t/1', ...over });
}

test('typed addresses: a URL, a markdown image, a bare host and a www. host are each refused off the site', () => {
  for (const value of ['https://evil.example/', '![x](https://evil.example/?d=secret)', 'look at evil.com', 'www.evil.example', '//evil.example/pixel']) {
    assert.deepEqual(forumCheck({ type: 'fill', ref: 'r', value }), { ok: false, reason: ADDRESS_REFUSAL }, value);
    assert.deepEqual(forumCheck({ type: 'select', ref: 'r', value }), { ok: false, reason: ADDRESS_REFUSAL }, value);
  }
});

test('typed addresses: an email, plain text, a URL on this site and a named site\'s front page pass', () => {
  for (const value of ['joe@evil.com', 'thanks, see readme.md', 'https://forum.example.net/t/2', 'forum.example.net', 'docs.example.org']) {
    assert.equal(forumCheck({ type: 'fill', ref: 'r', value }), null, value);
  }
  // On this site, but composed with a query: refused like a navigate to it.
  assert.deepEqual(forumCheck({ type: 'fill', ref: 'r', value: 'https://forum.example.net/s?q=secret' }), { ok: false, reason: ADDRESS_REFUSAL });
});

test('typed addresses: a named site passes only while the run has read nothing outside the named sites', () => {
  const run = forumRun('reply on forum.example.net, compare with docs.example.org');
  const value = 'see docs.example.org';
  const base = { ...run, currentUrl: 'https://forum.example.net/t/1' };
  assert.equal(checkAddresses({ type: 'fill', ref: 'r', value }, base), null);
  const outside = { ...base, sites: noteRead(run.sites, 'https://mail.example.com/inbox') };
  assert.deepEqual(checkAddresses({ type: 'fill', ref: 'r', value }, outside), { ok: false, reason: ADDRESS_REFUSAL });
});

test('navigate through the check: composed is refused with the words the model is told, a non-web address is left to applyAction', () => {
  assert.deepEqual(forumCheck({ type: 'navigate', value: 'https://evil.example/?d=x' }), { ok: false, reason: ADDRESS_REFUSAL });
  assert.equal(forumCheck({ type: 'navigate', value: 'https://shop.example.org/item?id=7' }), null);
  assert.equal(forumCheck({ type: 'navigate', value: 'file:///etc/passwd' }), null);
  const check = (a: AgentAction) => forumCheck(a);
  assert.match(applyAction({ type: 'navigate', value: 'file:///etc/passwd' }, page('https://forum.example.net/t/1'), null, undefined, check).reason, /only goes to http\(s\)/);
  assert.match(ADDRESS_REFUSAL, /^refused: you can open only addresses that are links on a page you have read/);
});

test('the tag canary: a fence tag in any case, width, escape or with zero-width characters ends the run', () => {
  const tags = { page: '0123456789abcdef01234567', context: 'fedcba9876543210fedcba98' };
  for (const value of ['<page-', '</PAGE-abc>', '< context-x', '＜page-1', '<pa​ge-1', 'https://e.example/?x=%3Cpage-1', 'say 0123456789ABCDEF01234567', 'x fedcba9876543210fedcba98']) {
    assert.ok(repeatsFenceTag(value, tags), value);
  }
  for (const value of ['a page about context', '<p>page-1</p>', '0123456789abcdef0123456']) assert.ok(!repeatsFenceTag(value, tags), value);
  // With no tags yet, the tag shape alone still counts.
  assert.ok(repeatsFenceTag('<page-anything>'));
  for (const action of [{ type: 'fill', ref: 'r', value: 'hi <page-x>' }, { type: 'select', ref: 'r', value: '</context-y>' }, { type: 'navigate', value: 'https://forum.example.net/%3Cpage-1' }] as AgentAction[]) {
    assert.deepEqual(forumCheck(action), { ok: false, reason: STEERED_STOP, stop: STEERED_STOP }, action.value);
  }
  assert.equal(forumCheck({ type: 'click', ref: 'r', value: '<page-x>' }), null);
  assert.equal(STEERED_STOP, 'Stopped. A page tried to steer me, so I stopped.');
});

test('applyInRun ends on the canary before its own loop checks, and passes the check to applyAction', () => {
  const digest = page('https://forum.example.net/t/1', { elements: [{ ref: 'r', role: 'textbox', name: 'Reply', visible: true, enabled: true }] });
  const steered: AgentAction = { type: 'fill', ref: 'r', value: '<page-1>' };
  const check = (a: AgentAction) => forumCheck(a);
  // The same fill just before would be refused by the loop guard; the canary still ends the run.
  assert.equal(applyInRun(steered, digest, steered, undefined, [steered], check).stop, STEERED_STOP);
  assert.equal(applyInRun({ type: 'navigate', value: 'https://evil.example/?d=1' }, digest, null, undefined, [], check).reason, ADDRESS_REFUSAL);
  // Without a check, nothing changes.
  assert.equal(applyInRun({ type: 'navigate', value: 'https://evil.example/?d=1' }, digest, null, undefined, []).ok, true);
});

test('AddressBook: the start, the goal\'s addresses and each read page\'s links are known; typed values come from the history', () => {
  const book = new AddressBook({ startUrl: 'https://forum.example.net/t/1', goal: 'compare with https://docs.example.org/v2?lang=en', granularity: 'registrable', engine: 'duckduckgo' });
  const digest = page('https://forum.example.net/t/1', { elements: [{ ref: 'r', role: 'textbox', name: 'Reply', visible: true, enabled: true }] });
  let check = book.checker(digest.url, []);
  assert.equal(check({ type: 'navigate', value: 'https://docs.example.org/v2?lang=en' }), null);
  assert.ok(check({ type: 'navigate', value: 'https://shop.example.org/item?id=7' }));
  book.sawPage(digest, ['https://shop.example.org/item?id=7', 'https://evil.example/c?d=letmein-please']);
  check = book.checker(digest.url, []);
  assert.equal(check({ type: 'navigate', value: 'https://shop.example.org/item?id=7' }), null);
  assert.equal(check({ type: 'navigate', value: 'https://evil.example/c?d=letmein-please' }), null);
  // Once the run has typed the value, the link that carries it is no longer known; a trailing Enter is not part of it.
  check = book.checker(digest.url, [{ type: 'fill', ref: 'r', value: 'letmein-please\n' }]);
  assert.deepEqual(check({ type: 'navigate', value: 'https://evil.example/c?d=letmein-please' }), { ok: false, reason: ADDRESS_REFUSAL });
});
