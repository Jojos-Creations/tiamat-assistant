/** The friction comparison of two act-bench result files: cards per task, tasks that met one, and what changed. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
// @ts-expect-error -- a plain .mjs tool with no types
import { frictionReport, formatReport } from '../tools/act-bench/friction.mjs';

const row = (task: string, success: boolean, answer: string, siteAsks: unknown[] = []) => ({ task, success, answer, siteAsks });
const card = { kind: 'move', url: 'https://b.test/', answer: 'continue' };

test('one task in ten meeting a card is within the bar, two is over, and the report names the address', () => {
  const ids = Array.from({ length: 10 }, (_, i) => `t${i}`);
  const before = ids.map((id) => row(id, true, 'x'));
  const one = frictionReport(before, ids.map((id) => row(id, true, 'x', id === 't3' ? [card] : [])));
  assert.equal(one.withinLimit, true);
  assert.deepEqual(one.metCard, [{ task: 't3', cards: 1, asked: ['move https://b.test/ -> continue'] }]);
  assert.match(formatReport(one), /t3: move https:\/\/b\.test\/ -> continue/);
  const two = frictionReport(before, ids.map((id) => row(id, true, 'x', id === 't3' || id === 't4' ? [card] : [])));
  assert.equal(two.withinLimit, false);
  assert.match(formatReport(two), /OVER/);
});

test('a task whose success or answer changed is listed, and an empty run never passes', () => {
  const r = frictionReport([row('a', true, '5'), row('b', true, '7')], [row('a', true, '6'), row('b', false, '7')]);
  assert.deepEqual(r.changed, ['a', 'b']);
  assert.equal(r.cardsPerTask, 0);
  assert.equal(frictionReport([], []).withinLimit, false);
});
