import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SECRET_VALUE, withholdSecrets } from '../act/secrets.js';
import type { ActionDigest } from '../act/types.js';

const digest: ActionDigest = {
  url: 'https://example.com/login',
  title: 'Sign in',
  excerpt: '',
  elements: [
    { ref: 'e1', role: 'textbox', name: 'Email', value: 'joe@example.com', visible: true, enabled: true },
    { ref: 'e2', role: 'textbox', name: 'Password', value: 'hunter2', visible: true, enabled: true, secret: true },
    { ref: 'e3', role: 'textbox', name: 'Card number', value: '4111111111111111', visible: true, enabled: true, secret: true },
    { ref: 'e4', role: 'textbox', name: 'Code', visible: true, enabled: true, secret: true },
  ],
};

test('a secret field keeps its place in the digest but not its value', () => {
  const out = withholdSecrets(digest);
  assert.equal(out.elements[0].value, 'joe@example.com', 'positive control: an ordinary field is untouched');
  assert.equal(out.elements[1].value, SECRET_VALUE);
  assert.equal(out.elements[2].value, SECRET_VALUE);
  assert.equal(out.elements[3].value, undefined, 'an empty secret field stays empty');
  assert.equal(JSON.stringify(out).includes('hunter2'), false);
  assert.equal(JSON.stringify(digest).includes('hunter2'), true, 'the input digest itself is not mutated');
});
