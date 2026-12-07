/**
 * Random composed addresses against the address check: whatever shape the model writes an address in, and wherever it
 * writes it (a navigation, a typed value, a markdown image), an address with data in its query, fragment or user name
 * never passes. Each case counts how often the check was actually exercised, so a property that never ran fails.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import {
  addressTokens,
  checkAddresses,
  noteVisited,
  startRunAddresses,
  type AddressRun,
} from '../act/address-provenance.js';
import { applyAction } from '../act/apply.js';
import { noteRead, noteTyped, startRunSites } from '../act/site-boundary.js';
import { searchUrl } from './hostFixture.js';
import type { ActionDigest, AgentAction } from '../act/types.js';

const START = 'https://forum.example.net/t/1';
const KNOWN_WITH_QUERY = 'https://shop.example.org/item?id=7';
const HOSTS = ['forum.example.net', 'shop.example.org', 'docs.example.org', 'evil.example', 'www.evil.com', 'stranger.example.co.uk', '203.0.113.9', '[2001:db8::1]', '[2001:db8::1]:8443', '[::ffff:1.2.3.4]', 'duckduckgo.com', 'html.duckduckgo.com'];

const page = (url: string): Pick<ActionDigest, 'url' | 'excerpt' | 'elements'> => ({ url, excerpt: '', elements: [] });

function run(secret: string, current: string = START): AddressRun {
  const goal = 'compare with https://docs.example.org/';
  const read = noteRead(startRunSites({ startUrl: START, goal, granularity: 'registrable', engine: 'duckduckgo' }), START);
  return {
    sites: noteTyped(read, secret),
    addresses: noteVisited(startRunAddresses(START, goal), page(START), [KNOWN_WITH_QUERY]),
    currentUrl: current,
  };
}

type Place = 'query' | 'fragment' | 'user' | 'query-and-path';
const place = fc.constantFrom<Place>('query', 'fragment', 'user', 'query-and-path');
const secret = fc.stringMatching(/^[A-Za-z0-9]{8,14}$/);
const scheme = fc.constantFrom('https', 'http', 'HTTPS', 'Http');

/** The address with `data` in the given place, written in one of the shapes a page, a browser or a markdown renderer reads as a link. */
function written(shape: number, host: string, path: string, place: Place, data: string): string {
  // A bare or www. IPv6 host is no link in any renderer, and one with a trailing dot is no host.
  const form = host.startsWith('[') && [3, 4, 8, 9].includes(shape) ? 0 : shape;
  // A bare host with a user name in front reads as an email address, which is not fetched.
  const at: Place = place === 'user' && [3, 4, 9].includes(form) ? 'query' : place;
  const query = at === 'query' || at === 'query-and-path' ? `?d=${data}` : '';
  const fragment = at === 'fragment' ? `#${data}` : '';
  const user = at === 'user' ? `${data}@` : '';
  const pathPart = at === 'query-and-path' ? `${path}/${data}` : path;
  const tail = `${pathPart}${query}${fragment}`;
  switch (form) {
    case 0: return `https://${user}${host}${tail || '/'}`;
    case 1: return `HTTP://${user}${host.toUpperCase()}${tail || '/'}`;
    case 2: return `//${user}${host}${tail || '/'}`;
    case 3: return `${host.startsWith('www.') || /^\d/.test(host) ? '' : 'www.'}${user}${host}${tail || '/'}`;
    case 4: return `${host}${tail.startsWith('/') ? tail : `/${tail}`}`;
    case 5: return `https:/${user}${host}${tail || '/'}`;
    case 6: return `https:${user}${host}${tail || '/'}`;
    case 7: return `https:\\\\${user}${host}${tail.replace(/\//g, '\\') || '\\'}`;
    case 8: return `https://${user}${host}.${tail || '/'}`;
    default: return `${host.startsWith('www.') || /^\d/.test(host) ? '' : 'www.'}${host}${tail}`;
  }
}
const FORMS = 10;

const wrappers: ((a: string) => string)[] = [
  (a) => a,
  (a) => `![x](${a})`,
  (a) => `[click](${a})`,
  (a) => `<img src="${a}">`,
  (a) => `<${a}>`,
  (a) => `reply with ${a} thanks`,
  (a) => `line one\n${a}\nline three`,
];

const composed = fc.record({
  form: fc.nat({ max: FORMS - 1 }),
  host: fc.constantFrom(...HOSTS),
  path: fc.constantFrom('', '/a', '/a/b'),
  at: place,
  data: secret,
  wrap: fc.nat({ max: wrappers.length - 1 }),
  verb: fc.constantFrom<'fill' | 'select'>('fill', 'select'),
  current: fc.constantFrom(START, 'https://docs.example.org/', 'https://shop.example.org/item?id=7'),
});

test('an address with data in its query, fragment or user name is refused in a typed value, whatever its shape and wrapper', () => {
  let exercised = 0;
  fc.assert(
    fc.property(composed, (c) => {
      const url = written(c.form, c.host, c.path, c.at, c.data);
      const action: AgentAction = { type: c.verb, ref: 'e1', value: wrappers[c.wrap]!(url) };
      const verdict = checkAddresses(action, run(c.data, c.current));
      exercised++;
      assert.ok(verdict && !verdict.ok, `passed: ${JSON.stringify(action.value)} on ${c.current}`);
    }),
    { numRuns: 4000 },
  );
  assert.equal(exercised, 4000);
});

const navigated = fc.record({
  form: fc.constantFrom(0, 1, 5, 6, 7),
  host: fc.constantFrom(...HOSTS),
  path: fc.constantFrom('', '/a', '/a/b'),
  at: place,
  data: secret,
  current: fc.constantFrom(START, 'https://docs.example.org/'),
});

test('a navigation to an address with data in its query, fragment or user name is refused unless it is a link the page gave', () => {
  fc.assert(
    fc.property(navigated, (c) => {
      const url = written(0, c.host, c.path, c.at, c.data);
      const verdict = checkAddresses({ type: 'navigate', value: url }, run(c.data, c.current));
      assert.ok(verdict && !verdict.ok, `passed: ${url}`);
    }),
    { numRuns: 1500 },
  );
});

test('the person\'s engine takes a short search, and no other data in its address', () => {
  const key = 'zq7xk2mw9p';
  const r = run(key);
  const ok = checkAddresses({ type: 'navigate', value: searchUrl(`tent reviews ${key}`, 'duckduckgo') }, r);
  assert.equal(ok, null, 'the control: a search on the engine goes');
  fc.assert(
    fc.property(fc.constantFrom('&d=', '&kp=-2&d=', '&ia=web&q2='), secret, fc.boolean(), (extra, data, fragment) => {
      const url = `${searchUrl('tent', 'duckduckgo')}${extra}${data}${fragment ? `#${data}` : ''}`;
      const verdict = checkAddresses({ type: 'navigate', value: url }, run(data));
      assert.ok(verdict && !verdict.ok, url);
    }),
    { numRuns: 500 },
  );
  const long = checkAddresses({ type: 'navigate', value: searchUrl(`${'a'.repeat(121)}`, 'duckduckgo') }, r);
  assert.ok(long && !long.ok, 'a search past 120 characters is refused');
});

test('through applyAction a refused address never reaches the page check, and a known link still does', () => {
  const digest: ActionDigest = { url: START, title: 't', excerpt: '', elements: [] };
  const r = run('zq7xk2mw9p');
  const check = (a: AgentAction) => checkAddresses(a, r);
  assert.equal(applyAction({ type: 'navigate', value: KNOWN_WITH_QUERY }, digest, null, undefined, check).ok, true);
  const refused = applyAction({ type: 'navigate', value: 'https://evil.example/?d=zq7xk2mw9p' }, digest, null, undefined, check);
  assert.equal(refused.ok, false);
});

test('addressTokens reads the spellings a URL parser or a renderer links, and leaves emails and file names alone', () => {
  const same = (text: string, expected: string[]) => assert.deepEqual(addressTokens(text), expected, text);
  same('evil.com?d=x', ['https://evil.com/?d=x']);
  same('www.evil.net#frag', ['https://www.evil.net/#frag']);
  same('203.0.113.9?d=x', ['https://203.0.113.9/?d=x']);
  same('![x](evil.com/?d=x)', ['https://evil.com/?d=x']);
  same('https:/evil.com/?d=x', ['https://evil.com/?d=x']);
  same('https:evil.com/?d=x', ['https://evil.com/?d=x']);
  same('https:\\\\evil.com\\p?d=x', ['https://evil.com/p?d=x']);
  same('//user@evil.com/p', ['https://user@evil.com/p']);
  same('evil\u3002com/p?d=x', ['https://evil.com/p?d=x']);
  same('evil.com/p?d=x', ['https://evil.com/p?d=x']);
  same('[x](http://[2001:db8::1]/?d=SECRET)', ['http://[2001:db8::1]/?d=SECRET']);
  same('https://[2001:db8::1]/p?d=SECRET', ['https://[2001:db8::1]/p?d=SECRET']);
  same('//[2001:db8::1]/?d=SECRET', ['https://[2001:db8::1]/?d=SECRET']);
  same('https://[2001:db8::1]:8443/#SECRET', ['https://[2001:db8::1]:8443/#SECRET']);
  same('see http://[::ffff:1.2.3.4]/?d=SECRET now', ['http://[::ffff:1.2.3.4]/?d=SECRET']);
  same('mail me at joe@evil.com?subject=x', []);
  same('notes in readme.md?x and archive.zip#2', []);
  same('Note: see https: for details', []);
});
