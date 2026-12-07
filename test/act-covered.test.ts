/** A run that keeps being refused a click on the same covered element stops with a reason, rather than retrying to its step cap or spend limit. */

import './hostFixture.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startRun } from '../main/electron/act-service.js';
import { COVERED_STOP, CoveredRefusals, MAX_COVERED_REFUSALS } from '../main/electron/act-covered.js';
import { coveredMessage } from '../main/electron/cover-info.js';
import type { RunDeps, RunProgress } from '../main/electron/act-run-types.js';
import type { ActionDigest, AgentAction } from '../act/types.js';

const DIGEST: ActionDigest = {
  url: 'https://example.com/narrow',
  title: 'A narrow page',
  excerpt: 'x',
  elements: [
    { ref: 'e1', role: 'button', name: 'Buy', visible: true, enabled: true },
    { ref: 'e2', role: 'link', name: 'Help', visible: true, enabled: true },
  ],
};
const FAKE_WEBCONTENTS = {} as unknown as import('electron').WebContents;
const cover = { covered: 'Sign up for our newsletter' };

test('refusals are counted per ref, from the messages a covered click writes', () => {
  const c = new CoveredRefusals();
  assert.equal(c.stopAfter(coveredMessage('e1', cover, false)), false);
  assert.equal(c.stopAfter(coveredMessage('e2', cover, false)), false, 'another ref has its own count');
  assert.equal(c.stopAfter('click: ref e1 is not on the page'), false, 'other errors are not counted');
  assert.equal(c.stopAfter(coveredMessage('e1', cover, true)), false);
  assert.equal(c.stopAfter(coveredMessage('e1', cover, true)), true, `the ${MAX_COVERED_REFUSALS}rd refusal of e1 stops`);
});

const runWith = async (actions: AgentAction[]) => {
  let calls = 0;
  const events: RunProgress[] = [];
  const deps: RunDeps = {
    openTarget: () => ({ webContents: FAKE_WEBCONTENTS, shared: false }),
    navigate: async () => {},
    buildDigest: async () => DIGEST,
    proposeAction: async () => actions[calls++ % actions.length]!,
    executeAction: async (_t, action) => {
      if (action.type === 'click') throw new Error(coveredMessage(action.ref, cover, true));
    },
    destroy: () => {},
    // The covered control is a Buy button, which the run asks about first; here the person lets it.
    askPerson: async () => 'continue',
  };
  const result = await startRun('buy it', DIGEST.url, (p) => events.push(p), deps, undefined, { mode: 'accurate' });
  return { result, calls, events };
};

test('a run refused the same covered click three times stops and says why', async () => {
  // A scroll between tries, as a model does, so the repeat guard does not catch it first.
  const { result, calls, events } = await runWith([{ type: 'click', ref: 'e1' }, { type: 'scroll', value: 'down' }]);
  assert.equal(result, 'stuck');
  assert.equal(calls, 2 * MAX_COVERED_REFUSALS - 1);
  const end = events.at(-1)!;
  assert.equal(end.error, COVERED_STOP);
  assert.equal(end.stuckReason, 'model');
});

test('a run trying different covered controls is told each refusal and stops on the third try of any one', async () => {
  const { calls, events } = await runWith([{ type: 'click', ref: 'e1' }, { type: 'click', ref: 'e2' }]);
  assert.equal(calls, 2 * MAX_COVERED_REFUSALS - 1, 'e1 is refused a third time on the fifth turn');
  assert.ok(events.slice(0, -1).every((e) => e.error !== COVERED_STOP));
  assert.equal(events.at(-1)!.error, COVERED_STOP);
});
