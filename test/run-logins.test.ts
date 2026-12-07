/** Which sites a run is signed in on from its first page: the start site and the goal's, never the search engine. */
import './hostFixture.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loginAddresses } from '../act/run-logins.js';
import { copyStartLogins } from '../main/electron/run-logins.js';
import type { RunStart } from '../act/site-boundary.js';
import type { WebContents } from 'electron';

const start = (over: Partial<RunStart>): RunStart => ({ startUrl: 'https://forum.example.net/t/1', goal: 'summarise the thread', granularity: 'registrable', engine: 'duckduckgo', ...over });

test('a run is signed in on its start site and the sites its goal names, one address each', () => {
  assert.deepEqual(loginAddresses(start({})), ['https://forum.example.net/t/1']);
  assert.deepEqual(loginAddresses(start({ goal: 'compare with https://shop.example.org/cart and www.news.example.com' })), [
    'https://forum.example.net/t/1',
    'https://shop.example.org/cart',
    'https://www.news.example.com/',
  ]);
  assert.deepEqual(loginAddresses(start({ goal: 'see https://www.forum.example.net/a and forum.example.net/b' })), ['https://forum.example.net/t/1']);
});

test('a site the person took off the named list is signed out', () => {
  assert.deepEqual(loginAddresses(start({ goal: 'compare with https://shop.example.org/', removedSites: ['example.org'] })), ['https://forum.example.net/t/1']);
});

test('a run that starts on the search engine or nowhere carries the engine\'s cookies to no one', () => {
  assert.deepEqual(loginAddresses(start({ startUrl: 'https://duckduckgo.com/' })), []);
  assert.deepEqual(loginAddresses(start({ startUrl: null })), []);
  assert.deepEqual(loginAddresses(start({ startUrl: 'https://duckduckgo.com/?q=tents' })), []);
  assert.deepEqual(loginAddresses(start({ startUrl: null, goal: 'check https://shop.example.org/' })), ['https://shop.example.org/']);
});

test('the start logins are asked for one address at a time, and a failure of one does not stop the others', async () => {
  const asked: string[] = [];
  const d = { useLogins: async (_t: WebContents, url: string) => { asked.push(url); if (url.includes('shop')) throw new Error('no'); } };
  await copyStartLogins(d, {} as WebContents, start({ goal: 'compare with https://shop.example.org/ and https://news.example.com/' }));
  assert.deepEqual(asked, ['https://forum.example.net/t/1', 'https://shop.example.org/', 'https://news.example.com/']);
  await copyStartLogins({}, {} as WebContents, start({}));
});
