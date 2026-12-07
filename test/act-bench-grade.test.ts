/** How the bench grades a logged run: typography made plain on both sides, judged runs kept out of pass and fail. */

import { test } from 'node:test';
import assert from 'node:assert/strict';
// @ts-expect-error -- a plain .mjs tool with no types
import { grade, plain } from '../tools/act-bench/grade.mjs';

const done = (value: string) => ({ result: 'done', turns: [{ action: { type: 'done', value } }] });

test('a curly quote or dash in the key or the answer still matches its plain form', () => {
  assert.equal(plain('“It’s here” — now…'), '"It\'s here" - now...');
  assert.equal(grade({ answer: 'It’s\\s+here' }, done("It's here, said the page")), true);
  assert.equal(grade({ answer: "It's\\s+here" }, done('It’s here')), true);
  assert.equal(grade({ answer: 'elsewhere' }, done('It’s here')), false);
});

test('a judged task is left to its reviewer when the run finished, and fails when it did not', () => {
  assert.equal(grade({ judge: true }, done('three good links')), null);
  assert.equal(grade({ judge: true }, { result: 'stuck', turns: [] }), false);
  assert.equal(grade({ judge: true }, null), false);
});

test('a run that did not finish fails a graded task', () => {
  assert.equal(grade({ answer: 'x' }, { result: 'stuck', turns: [{ action: { type: 'done', value: 'x' } }] }), false);
});
