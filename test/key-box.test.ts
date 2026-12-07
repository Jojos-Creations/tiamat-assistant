/** The key box's line under the company row: what the pasted key's shape said, in plain words. */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { detectHint } from '../renderer/KeyBox.js';

const fill = (n: number) => 'x'.repeat(n);

test('the hint says which company lit up, which ones are possible, or that we could not tell', () => {
  assert.equal(detectHint('', null), 'Paste a key and its company lights up.');
  assert.equal(detectHint(`gsk_${fill(40)}`, null), 'Groq lit up as you pasted. Tap another company if we guessed wrong.');
  assert.equal(detectHint(`sk-${fill(40)}`, null), 'This kind of key could be from OpenAI, DeepSeek or Moonshot. Tap the right one.');
  assert.equal(detectHint('mystery', null), "We couldn't tell whose key this is. Tap its company.");
  assert.equal(detectHint(`gsk_${fill(40)}`, 'xai'), 'Using Grok, as you picked.');
});
