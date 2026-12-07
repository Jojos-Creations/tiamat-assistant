/** The sites taken off a task, and the chips that show the sites a run names. */
import './hostFixture.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { removedSitesOf } from '../main/ipc/act-removed-sites.js';
import { RUN_GRANULARITY as RUN } from '../act/address-provenance.js';
import { RUN_GRANULARITY as CLIENT, namedSitesOf } from '../renderer/namedSites.js';

test('the sites taken off a task are plain strings, a few of them, from the window\'s options only', () => {
  assert.deepEqual(removedSitesOf({ removedSites: ['a.example', 7, '', null, 'b.example'] }), ['a.example', 'b.example']);
  assert.deepEqual(removedSitesOf({ removedSites: 'a.example' }), []);
  assert.deepEqual(removedSitesOf(undefined), []);
  assert.equal(removedSitesOf({ removedSites: Array.from({ length: 50 }, (_, i) => `s${i}.example`) }).length, 20);
  assert.deepEqual(removedSitesOf({ removedSites: ['x'.repeat(300)] }), []);
});

test('the chips show the same sites the run names: the start site first, then the goal\'s, none twice', () => {
  assert.equal(CLIENT, RUN, 'the composer and the run use one granularity');
  assert.deepEqual(namedSitesOf('https://www.shop.example/cart', 'compare with https://other.example and https://shop.example/x'), ['shop.example', 'other.example']);
  assert.deepEqual(namedSitesOf(null, 'summarise readme.md'), [], 'a file name names nothing');
  assert.deepEqual(namedSitesOf('https://a.example/', ''), ['a.example']);
});
