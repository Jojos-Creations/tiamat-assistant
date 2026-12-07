/** The page runs the digest script in its own world, so what it returns is clamped in Node and never trusted for the url. */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clampDigest, MAX_DIGEST_ELEMENTS, EXCERPT_CHARS } from '../act/digest.js';

const el = (n: number, extra: Record<string, unknown> = {}) => ({ ref: `e${n}`, role: 'button', name: 'Go', visible: true, enabled: true, ...extra });

test('a well-formed digest passes through, with the url taken from the browser rather than the page', () => {
  const raw = JSON.stringify({ url: 'https://evil.example/spoof', title: 'T', parts: { lines: ['X'] }, elements: [el(1, { value: 'v' }), el(2, { secret: true, value: 'pw' })] });
  const d = clampDigest(raw, 'https://real.example/page');
  assert.equal(d.url, 'https://real.example/page');
  assert.equal(d.title, 'T');
  assert.equal(d.excerpt, 'X', 'the excerpt is written from the script\'s parts');
  assert.deepEqual(d.elements[0], { ref: 'e1', role: 'button', name: 'Go', visible: true, enabled: true, value: 'v' });
  assert.equal(d.elements[1]!.secret, true, 'the secret flag survives, so its value is still withheld later');
});

test('a link\'s href is kept and capped; a non-string href is dropped', () => {
  const d = clampDigest({ elements: [el(1, { href: 'https://a.example/x' }), el(2, { href: 'h'.repeat(5000) }), el(3, { href: { toString: 1 } }), el(4, { href: '' })] }, 'https://a.example/');
  assert.equal(d.elements[0]!.href, 'https://a.example/x');
  assert.equal(d.elements[1]!.href!.length, 2048);
  assert.equal('href' in d.elements[2]!, false);
  assert.equal('href' in d.elements[3]!, false);
});

test('counts and lengths are capped', () => {
  const many = Array.from({ length: MAX_DIGEST_ELEMENTS + 50 }, (_, i) => el(i + 1));
  const d = clampDigest({ title: 'x'.repeat(5000), parts: { lines: ['y'.repeat(EXCERPT_CHARS + 1000)], fresh: 'z'.repeat(5000), elsewhere: 'w'.repeat(5000), more: true }, elements: [el(1, { name: 'n'.repeat(5000), value: 'v'.repeat(5000) }), ...many] }, 'https://a.example/');
  assert.equal(d.elements.length, MAX_DIGEST_ELEMENTS);
  assert.ok(d.title.length <= 300);
  assert.ok(d.excerpt.length > 4000 && d.excerpt.length <= EXCERPT_CHARS, `${d.excerpt.length}`);
  assert.ok(d.excerpt.length < EXCERPT_CHARS, 'what the page returns in one field is cut before it is written, not after');
  assert.ok(d.elements[0]!.name.length <= 240);
  assert.ok(d.elements[0]!.value!.length <= 500);
});

test('malformed fields are dropped or coerced, never passed on', () => {
  const d = clampDigest(
    { title: 7, parts: 5, elements: [null, 'x', { ref: 'not-a-ref', role: 'a', name: 'n' }, { ref: 'e1', role: 5 }, el(3, { visible: 'yes', enabled: 1, secret: 'true', name: { toString: 1 } })] },
    'https://a.example/',
  );
  assert.equal(d.title, '');
  assert.equal(d.excerpt, '');
  assert.equal(d.elements.length, 1);
  assert.deepEqual(d.elements[0], { ref: 'e3', role: 'button', name: '', visible: false, enabled: false });
});

test('unparseable or non-object output gives an empty digest at the real url', () => {
  for (const raw of ['not json', null, 42, '[]', undefined]) {
    assert.deepEqual(clampDigest(raw, 'https://a.example/'), { url: 'https://a.example/', title: '', excerpt: '', elements: [] }, String(raw));
  }
});
