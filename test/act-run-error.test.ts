/**
 * A run whose start call is rejected (a page that never answers, a load that fails) used to show only the phase
 * "stuck" in the renderer, with nothing to say why. The receipt now carries the error message, and the status line
 * reads it. The harness import must stay first (it installs the jsdom globals).
 */
import { installFakeBridge } from './support/dom-harness.js';
import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { describeActStatus, lastRunIssue } from '../renderer/ActStatusBar.js';
import { resetActRunsForTests, runFailureMessage, startRun, useActRuns, type ActRun } from '../renderer/actRuns.js';

afterEach(() => resetActRunsForTests());

/** The runs store has no plain getter; read it through the hook's subscription by a throwaway render-free path. */
async function latestRun(): Promise<ActRun> {
  const { createElement } = await import('react');
  const { mount } = await import('./support/dom-harness.js');
  let seen: readonly ActRun[] = [];
  const Probe = () => {
    seen = useActRuns();
    return null;
  };
  await mount(createElement(Probe));
  return seen[seen.length - 1]!;
}

test('a rejected run keeps its error message in the receipt, so the status line says why it is stuck', async () => {
  installFakeBridge();
  Object.assign((window as unknown as { phonuxApp: object }).phonuxApp, {
    act: {
      start: () => Promise.reject(new Error("Error invoking remote method 'act:start': Error: the page did not answer: its script thread is busy or stuck (timed out after 20s)")),
      cancel: () => Promise.resolve(),
      onProgress: () => () => {},
      onWall: () => () => {},
    },
  });
  startRun('panel-1', 'find the price', 'https://example.com/', 7);
  await new Promise((r) => setTimeout(r, 20));
  const run = await latestRun();
  assert.equal(run.phase, 'stuck');
  const issue = lastRunIssue(run.receipt);
  assert.equal(issue, 'the page did not answer: its script thread is busy or stuck (timed out after 20s)');
  assert.match(describeActStatus(run.phase, issue), /^Stuck — the page did not answer/);
});

test('the wrapper Electron puts on a main-process error is removed, and an empty one still gives a reason', () => {
  assert.equal(runFailureMessage(new Error("Error invoking remote method 'act:start': Error: boom")), 'boom');
  assert.equal(runFailureMessage(new Error('plain')), 'plain');
  assert.match(runFailureMessage(undefined), /failed before it could report why/);
});
