/** addons/assistant/act/focus-label.ts: what the phone panel is pointed at after an action. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { focusLabelFor } from '../act/focus-label.js';
import type { ActionDigest } from '../act/types.js';

const digest: ActionDigest = {
  url: 'https://example.com',
  title: 't',
  excerpt: '',
  elements: [
    { ref: 'r1', role: 'button', name: '  Open   menu ', visible: true, enabled: true },
    { ref: 'r2', role: 'textbox', name: '', visible: true, enabled: true },
  ],
};

test('an element action is labelled by the digest element\'s name, whitespace collapsed', () => {
  for (const type of ['click', 'fill', 'select', 'submit', 'look'] as const) {
    assert.equal(focusLabelFor({ type, ref: 'r1', value: 'x' }, digest), 'Open menu', type);
  }
});

test('read is labelled by its heading and done by its answer', () => {
  assert.equal(focusLabelFor({ type: 'read', value: 'Opening hours' }, digest), 'Opening hours');
  assert.equal(focusLabelFor({ type: 'done', value: '9am to 5pm' }, digest), '9am to 5pm');
});

test('no label for an unnamed element, a stale ref, or an action with no place on the page', () => {
  assert.equal(focusLabelFor({ type: 'click', ref: 'r2' }, digest), undefined);
  assert.equal(focusLabelFor({ type: 'click', ref: 'gone' }, digest), undefined);
  assert.equal(focusLabelFor({ type: 'done' }, digest), undefined);
  for (const type of ['navigate', 'scroll', 'pin', 'stuck'] as const) {
    assert.equal(focusLabelFor({ type, ref: 'r1', value: 'Open menu' }, digest), undefined, type);
  }
});

test('a long answer is clipped', () => {
  assert.equal(focusLabelFor({ type: 'done', value: 'a'.repeat(500) }, digest)?.length, 200);
});
