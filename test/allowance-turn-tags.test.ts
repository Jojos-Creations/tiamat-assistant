/** The allowance server's turn parser and a turn's fence tags: optional, and only of the one shape. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { InvalidRequest, parseFundedTurn } from '../server/allowance/src/validate.js';

const TURN = { goal: 'find the price', digest: { url: 'https://shop.test/', title: 'Shop', excerpt: 'Boots $89', elements: [] }, history: [] };
const parse = (turn: Record<string, unknown>) => parseFundedTurn({ runId: 'run-12345678', fallback: false, turn });
const TAGS = { page: '0123456789abcdef01234567', context: 'fedcba9876543210fedcba98' };

test('a turn with no tags is accepted and carries none', () => {
  assert.equal(parse(TURN).turn.tags, undefined);
});

test('a turn with two tags of 24 hex characters keeps them', () => {
  assert.deepEqual(parse({ ...TURN, tags: TAGS }).turn.tags, TAGS);
});

test('tags of any other shape are refused', () => {
  for (const tags of [
    { page: TAGS.page },
    { ...TAGS, extra: TAGS.page },
    { ...TAGS, page: TAGS.page.toUpperCase() },
    { ...TAGS, page: TAGS.page.slice(1) },
    { ...TAGS, context: `${TAGS.context}0` },
    { ...TAGS, page: '0123456789abcdef0123456>' },
    { ...TAGS, page: 12 },
    'tags',
    [TAGS.page, TAGS.context],
  ]) {
    assert.throws(() => parse({ ...TURN, tags }), InvalidRequest, JSON.stringify(tags));
  }
});
