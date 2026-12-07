/** The run's persistTurn: what is saved, and every reason it saves nothing. Fakes stand in for the store, the redaction and the page. */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { persistTurnFor } from '../main/electron/playback-record.js';
import { forModel, startPrivate } from '../main/electron/act-private.js';
import type { ActionDigest } from '../act/types.js';

type Redact = Parameters<typeof persistTurnFor>[1];
type Persist = ReturnType<typeof persistTurnFor>;

const digest = (title: string, body: string): ActionDigest => ({ url: 'https://example.com/x', title, excerpt: body, elements: [] });
const BANK = digest('Accounts', 'Available balance $1,200.00. Routing number 123456789. Recent transactions. Account number 000111.');

/** `shot` is what the redaction returns (null for a failed one); paying and recording are the two settings. */
function rig(opts: { shot?: string | null; paying?: boolean; recording?: boolean } = {}) {
  const saved: { runId: string; turn: number; dataUrl: string; meta: { goal: string; url: string } }[] = [];
  const captures: { fraction: unknown; extra: unknown }[] = [];
  const redact = {
    FULL_VIEWPORT_FRACTION: { x: 0, y: 0, width: 1, height: 1 },
    captureAnnotatedScreenshot: async (_t: unknown, _d: ActionDigest, fraction: unknown, extra: unknown) => {
      captures.push({ fraction, extra });
      return opts.shot === null ? null : { base64: opts.shot ?? 'UE5H', labels: [] };
    },
  } as unknown as Redact;
  const store = { save: (runId: string, turn: number, dataUrl: string, meta: { goal: string; url: string }) => (saved.push({ runId, turn, dataUrl, meta }), true) };
  const persist: Persist = persistTurnFor(store, redact, () => opts.paying ?? false, () => opts.recording ?? true);
  const target = { isDestroyed: () => false } as unknown as Parameters<Persist>[0];
  const run = (moneyMode = false) => persist(target, 'run-1', 3, { goal: 'find a soup', url: 'https://example.com', moneyMode });
  return { run, saved, captures };
}

test('an ordinary page saves the redacted picture, captured at full viewport with no extra patterns', async () => {
  startPrivate('find a soup');
  const r = rig();
  await r.run();
  assert.deepEqual(r.saved, [{ runId: 'run-1', turn: 3, dataUrl: 'data:image/png;base64,UE5H', meta: { goal: 'find a soup', url: 'https://example.com' } }]);
  assert.equal(r.captures.length, 1);
  assert.deepEqual(r.captures[0]!.fraction, { x: 0, y: 0, width: 1, height: 1 });
  assert.deepEqual(r.captures[0]!.extra ?? [], []);
});

test('a run that saw a private page captures nothing and saves nothing', async () => {
  startPrivate('find a soup');
  forModel(BANK);
  const r = rig();
  await r.run();
  assert.equal(r.captures.length, 0);
  assert.equal(r.saved.length, 0);
});

test('money mode captures nothing and saves nothing', async () => {
  startPrivate('find a soup');
  const r = rig();
  await r.run(true);
  assert.equal(r.captures.length, 0);
  assert.equal(r.saved.length, 0);
});

test('paying switched on captures nothing and saves nothing', async () => {
  startPrivate('find a soup');
  const r = rig({ paying: true });
  await r.run();
  assert.equal(r.captures.length, 0);
  assert.equal(r.saved.length, 0);
});

test('a redaction that returns null saves nothing', async () => {
  startPrivate('find a soup');
  const r = rig({ shot: null });
  await r.run();
  assert.equal(r.captures.length, 1, 'positive control: the capture was tried');
  assert.equal(r.saved.length, 0);
});

test('recording switched off captures nothing and saves nothing, and switched on saves', async () => {
  startPrivate('find a soup');
  const off = rig({ recording: false });
  await off.run();
  assert.equal(off.captures.length, 0);
  assert.equal(off.saved.length, 0);
  const on = rig({ recording: true });
  await on.run();
  assert.equal(on.saved.length, 1);
});
