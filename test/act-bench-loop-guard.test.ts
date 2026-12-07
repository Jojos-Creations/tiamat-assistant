/**
 * The acting loop's pure rules the bench's "next link did not advance" and "scroll was rejected as a repeat" came from:
 * the loop guard compared only the action (type, ref, value), so the same "next" ref on page 3 as on page 2, or a second
 * scroll down, was refused as a loop even though the page had moved. See also test/act-bench-misreads.test.ts.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { digestKey } from '../act/action-limits.js';
import { applyAction } from '../act/apply.js';
import { goalKeywords } from '../act/digest.js';
import type { ActionDigest } from '../act/types.js';

const digest = (url: string, excerpt: string): ActionDigest => ({
  url,
  title: 't',
  excerpt,
  elements: [{ ref: 'e155', role: 'link', name: 'next', visible: true, enabled: true }],
});

test('the loop guard rejects the same click on the same page, but not on the next page of a listing (same ref, new URL)', () => {
  const click = { type: 'click' as const, ref: 'e155' };
  const page2 = digest('https://books.toscrape.com/catalogue/page-2.html', 'page 2');
  const page3 = digest('https://books.toscrape.com/catalogue/page-3.html', 'page 3');
  assert.equal(applyAction(click, page2, click, digestKey(page2)).ok, false);
  assert.equal(applyAction(click, page3, click, digestKey(page2)).ok, true);
  assert.equal(applyAction(click, page2, click).ok, false, 'no key given: assume unchanged, as before');
});

test('scrolling down twice is allowed when the text moved, and rejected when it did not', () => {
  const down = { type: 'scroll' as const, value: 'down' };
  const a = digest('https://docs.python.org/3/library/functions.html', 'first screen');
  const b = digest('https://docs.python.org/3/library/functions.html', 'second screen');
  assert.equal(applyAction(down, b, down, digestKey(a)).ok, true);
  assert.equal(applyAction(down, a, down, digestKey(a)).ok, false);
});

test('goalKeywords keeps the words worth searching a page for', () => {
  assert.deepEqual(
    goalKeywords('Find in which Python version the strict argument was added to the built-in zip() function, according to the official docs, and report the version.'),
    ['python', 'version', 'strict', 'argument', 'added', 'built-in', 'zip', 'function'],
  );
  assert.deepEqual(goalKeywords(undefined), []);
});
