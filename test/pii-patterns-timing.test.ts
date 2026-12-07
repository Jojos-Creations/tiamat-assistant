/**
 * The PII patterns run on page text in the main process, where a slow match stops the whole window, so a long text a
 * page can supply must match in time proportional to its length. Each input here took seconds with unbounded repeats.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EMAIL_PATTERN } from '../act/pii-patterns.js';
import { hidePrivateText, privateRules } from '../act/private-page.js';
import { textIsPii } from '../main/electron/cdp-redact.js';

// Each input took 8 s or more with unbounded repeats and takes tens of milliseconds bounded; the limit leaves room for
// a loaded machine.
const LIMIT_MS = 2_000;

function timed<T>(run: () => T): { ms: number; value: T } {
  const start = performance.now();
  const value = run();
  return { ms: performance.now() - start, value };
}

const HOSTILE: Record<string, string> = {
  'dotted labels after an @': `a@${'a.'.repeat(60_000)}`,
  'a long local part with no domain': `${'a'.repeat(120_000)}@`,
  'a run of mask characters': '*'.repeat(150_000),
  'a run of bullets': '•'.repeat(150_000),
};

for (const [what, text] of Object.entries(HOSTILE)) {
  test(`the page-text PII check finishes quickly on ${what}`, () => {
    const { ms } = timed(() => textIsPii(text));
    assert.ok(ms < LIMIT_MS, `${Math.round(ms)} ms`);
  });

  test(`hiding a private page's text finishes quickly on ${what}`, () => {
    const rules = privateRules('bank', 'Checking account');
    const { ms } = timed(() => hidePrivateText(text, rules));
    assert.ok(ms < LIMIT_MS, `${Math.round(ms)} ms`);
  });
}

test('the bounded email pattern still finds real addresses, and the tail of an over-long one', () => {
  const re = new RegExp(EMAIL_PATTERN);
  for (const address of ['joe.smith+x@mail.example.co.uk', 'a@b.io', `${'l'.repeat(64)}@${'d'.repeat(63)}.example.com`]) {
    assert.equal(re.exec(`write to ${address} today`)?.[0], address, address);
  }
  assert.ok(re.test(`${'l'.repeat(200)}@example.com`), 'an over-long local part is still caught by its last characters');
  assert.equal(hidePrivateText('Card ••••••4421 on file', privateRules('bank', 'Checking account')), 'Card [number] on file');
});
