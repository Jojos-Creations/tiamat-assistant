/** What `--act` records about the cards a run raised. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { describeSiteForLog, siteAsksOf } from '../main/electron/act-probe-log.js';

test('a card is one console line with its kind, address and answer, and a turn without one has none', () => {
  assert.equal(describeSiteForLog({ kind: 'move', url: 'https://b.test/x', answer: 'stop' }), 'ASKED move https://b.test/x -> stop');
  assert.equal(describeSiteForLog({ kind: 'post', url: '', answer: 'continue' }), 'ASKED post (no address) -> continue');
  assert.equal(describeSiteForLog(undefined), null);
});

test('the log lists every card in order with its turn, including the ones nobody answered', () => {
  const turns = [{ turn: 1 }, { turn: 2, site: { kind: 'move' as const, url: 'https://b.test/', answer: 'continue' as const } }, { turn: 3, site: { kind: 'return' as const, url: 'https://a.test/', answer: 'nobody' as const } }];
  assert.deepEqual(siteAsksOf(turns), [
    { turn: 2, kind: 'move', url: 'https://b.test/', answer: 'continue' },
    { turn: 3, kind: 'return', url: 'https://a.test/', answer: 'nobody' },
  ]);
  assert.deepEqual(siteAsksOf([{ turn: 1 }]), []);
});
