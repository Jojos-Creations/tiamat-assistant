/**
 * What the model is told about a navigation in the shared page: it is the person's only just after a real gesture, and
 * it is only ever an origin and a path.
 */
import { fakeGestureTracker } from './hostFixture.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { IpcMain, WebContents } from 'electron';
import { reportHumanAction, startRun } from '../main/electron/act-service.js';
import { registerActRunHandlers } from '../main/ipc/act-adblock-handlers.js';
import type { RunDeps } from '../main/electron/act-run-types.js';
import type { ActionDigest, AgentAction } from '../act/types.js';

const DIGEST: ActionDigest = {
  url: 'https://example.com/start',
  title: 'A page',
  excerpt: 'Nothing here.',
  elements: [{ ref: 'r1', role: 'link', name: 'Somewhere', visible: true, enabled: true }],
};

function depsFor(propose: RunDeps['proposeAction'], target: WebContents): RunDeps {
  return {
    openTarget: () => ({ webContents: target, shared: true }),
    navigate: async () => {},
    buildDigest: async () => DIGEST,
    proposeAction: propose,
    executeAction: async () => {},
    destroy: () => {},
  };
}

/** Runs one run whose first turn calls `during`, and returns the human entries the second turn saw. */
async function humanEntriesSeenAfter(during: () => void, target: WebContents): Promise<AgentAction[]> {
  const seen: AgentAction[][] = [];
  let calls = 0;
  await startRun(
    'a reachable goal',
    DIGEST.url,
    () => {},
    depsFor(async (_goal, _digest, history) => {
      calls += 1;
      seen.push([...history]);
      if (calls === 1) {
        during();
        return { type: 'click', ref: 'r1' } satisfies AgentAction;
      }
      return { type: 'done' } satisfies AgentAction;
    }, target),
  );
  return seen[1]!.filter((a) => a.actor === 'human');
}

const TARGET = { id: 42 } as unknown as WebContents;

test('a human navigate reaches the model as origin and path only, and a non-web address not at all', async () => {
  const humans = await humanEntriesSeenAfter(() => {
    reportHumanAction({ type: 'navigate', value: 'https://example.com/a/b?token=SECRET#frag' });
    reportHumanAction({ type: 'navigate', value: 'javascript:alert(1)' });
  }, TARGET);
  assert.deepEqual(humans.map((a) => a.value), ['https://example.com/a/b']);
});

test('guest:human-action reports a navigation as the person\'s only just after a real gesture', async () => {
  const listeners = new Map<string, (e: unknown, a: unknown) => void>();
  const ipc = {
    on: (channel: string, fn: (e: unknown, a: unknown) => void) => void listeners.set(channel, fn),
    handle: () => {},
  } as unknown as IpcMain;
  const gestureTracker = fakeGestureTracker();
  registerActRunHandlers(ipc, {
    getMainWindow: () => null,
    playbackStore: {} as never,
    hostIpc: ipc as never,
    gestureTracker,
    terms: { accepted: () => true, moneyWarned: () => true },
  });
  const send = (action: AgentAction) => listeners.get('guest:human-action')!({ sender: { id: 42 } }, action);

  const humans = await humanEntriesSeenAfter(() => {
    send({ type: 'navigate', value: 'https://example.com/pushed?q=1' });
    gestureTracker.recordGesture(42, Date.now());
    send({ type: 'navigate', value: 'https://example.com/clicked?q=2#h' });
    send({ type: 'click', ref: 'plain-click' });
  }, TARGET);

  assert.deepEqual(
    humans.map((a) => a.value ?? a.ref),
    ['https://example.com/clicked', 'plain-click'],
    'the pushState with no gesture is dropped; the one after a gesture is kept without its query; other actions are not gated',
  );
});
