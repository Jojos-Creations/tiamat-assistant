/**
 * The acting tier's mechanical gate.
 *
 * No model is involved here, deliberately — same shape as test/mapper.test.ts.
 * A wrong or stuck action must be caught by apply.ts no matter which
 * provider proposed it, so the gates are tested against hand-built actions
 * and a hand-built digest rather than against any model's output.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyAction } from '../act/apply.js';
import type { ActionDigest, AgentAction } from '../act/types.js';

const DIGEST: ActionDigest = {
  url: 'https://example.com/form',
  title: 'Example form',
  excerpt: 'A short example page with one button and one field.',
  elements: [
    { ref: 'r1', role: 'button', name: 'Submit', visible: true, enabled: true },
    { ref: 'r2', role: 'textbox', name: 'Email', value: '', visible: true, enabled: true },
    { ref: 'r3', role: 'button', name: 'Disabled action', visible: true, enabled: false },
  ],
};

test('a valid action on a ref present in the digest is accepted', () => {
  const action: AgentAction = { type: 'click', ref: 'r1' };
  const result = applyAction(action, DIGEST, null);
  assert.equal(result.ok, true, result.reason);
});

test('an action on a ref not in the current digest is rejected as stale', () => {
  const action: AgentAction = { type: 'click', ref: 'r-stale-from-a-previous-page' };
  const result = applyAction(action, DIGEST, null);
  assert.equal(result.ok, false);
  assert.match(result.reason, /stale ref/);
});

test('an action whose type is outside the closed union is rejected', () => {
  const action = { type: 'delete', ref: 'r1' } as unknown as AgentAction;
  const result = applyAction(action, DIGEST, null);
  assert.equal(result.ok, false);
  assert.match(result.reason, /unknown action type/);
});

test('a repeated identical action (same type + ref + value as the immediately preceding one) is rejected as a loop', () => {
  const first: AgentAction = { type: 'fill', ref: 'r2', value: 'joe@example.com' };
  const repeat: AgentAction = { type: 'fill', ref: 'r2', value: 'joe@example.com' };
  const result = applyAction(repeat, DIGEST, first);
  assert.equal(result.ok, false);
  assert.match(result.reason, /loop guard/);
});

test('the same ref with a DIFFERENT value is not a loop', () => {
  const first: AgentAction = { type: 'fill', ref: 'r2', value: 'joe@example.com' };
  const second: AgentAction = { type: 'fill', ref: 'r2', value: 'jane@example.com' };
  const result = applyAction(second, DIGEST, first);
  assert.equal(result.ok, true, result.reason);
});

test('an action on a disabled element is rejected', () => {
  const action: AgentAction = { type: 'click', ref: 'r3' };
  const result = applyAction(action, DIGEST, null);
  assert.equal(result.ok, false);
  assert.match(result.reason, /disabled/);
});

test('done and stuck need no ref at all', () => {
  assert.equal(applyAction({ type: 'done' }, DIGEST, null).ok, true);
  assert.equal(applyAction({ type: 'stuck' }, DIGEST, null).ok, true);
});

test('navigate only goes to absolute http(s) URLs', () => {
  assert.equal(applyAction({ type: 'navigate', value: 'https://example.com/next' }, DIGEST, null).ok, true);
  assert.equal(applyAction({ type: 'navigate', value: 'http://example.com' }, DIGEST, null).ok, true);
  for (const value of ['file:///etc/passwd', 'javascript:alert(1)', 'chrome://settings', 'example.com', undefined]) {
    assert.equal(applyAction({ type: 'navigate', value }, DIGEST, null).ok, false, String(value));
  }
});
