/** Which screens are recorded for playback: never a private page or a money step, and only the redacted picture. */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { recordableTurn } from '../main/electron/playback-record.js';
import { runSawPrivatePage, forModel, startPrivate } from '../main/electron/act-private.js';
import type { ActionDigest } from '../act/types.js';

test('an ordinary page records the picture the capture returns', async () => {
  assert.equal(await recordableTurn({ privatePage: false, moneyStep: false }, async () => 'PNG'), 'PNG');
});

test('a private page or a money step records nothing and never calls the capture', async () => {
  let calls = 0;
  const capture = async () => (calls++, 'PNG');
  assert.equal(await recordableTurn({ privatePage: true, moneyStep: false }, capture), null);
  assert.equal(await recordableTurn({ privatePage: false, moneyStep: true }, capture), null);
  assert.equal(calls, 0);
});

test('a capture whose redaction failed records nothing', async () => {
  assert.equal(await recordableTurn({ privatePage: false, moneyStep: false }, async () => null), null);
});

const digest = (title: string, body: string): ActionDigest => ({ url: 'https://example.com/x', title, excerpt: body, elements: [] });

test('a run that read a bank page stays unrecorded for the rest of the run, and a new run starts clean', () => {
  startPrivate('find a recipe');
  assert.equal(runSawPrivatePage(), false);
  forModel(digest('Recipes', 'a soup with leeks'));
  assert.equal(runSawPrivatePage(), false, 'negative control: an ordinary page does not mark the run');
  forModel(digest('Accounts', 'Available balance $1,200.00. Routing number 123456789. Recent transactions. Account number 000111.'));
  assert.equal(runSawPrivatePage(), true);
  forModel(digest('Recipes', 'a soup with leeks'));
  assert.equal(runSawPrivatePage(), true, 'sticky: the next ordinary page does not clear it');
  startPrivate('find a recipe');
  assert.equal(runSawPrivatePage(), false);
});
