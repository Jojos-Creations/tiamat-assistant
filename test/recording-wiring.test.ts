/** How a run reads the Browser's recording choice: on every turn, from what the Browser lends and nothing else. */
import { lendFixture } from './hostFixture.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { playbackPersist } from '../main/electron/playback-persist.js';

test('a run records nothing while the Browser says recording is off, and records once it turns on, with no restart', async () => {
  const saved: unknown[] = [];
  const store = { save: (...a: unknown[]) => (saved.push(a), true) };
  const redact = {
    FULL_VIEWPORT_FRACTION: { x: 0, y: 0, width: 1, height: 1 },
    captureAnnotatedScreenshot: async () => ({ base64: 'UE5H', labels: [] }),
  };
  let on = false;
  lendFixture({ recording: { enabled: () => on } });
  const persist = playbackPersist(store, redact as never, () => false);
  const target = { isDestroyed: () => false } as never;
  const turn = () => persist(target, 'run-1', 1, { goal: 'g', url: 'https://example.com', moneyMode: false });

  await turn();
  assert.equal(saved.length, 0, 'off: nothing recorded');
  on = true;
  await turn();
  assert.equal(saved.length, 1, 'the choice turns recording on, with no restart');
  on = false;
  await turn();
  assert.equal(saved.length, 1, 'turning it off applies to the next step');
});

test('the live run deps take their persistTurn from that wiring and read no other recording switch', () => {
  const source = readFileSync(join(import.meta.dirname, '../main/electron/act-live-deps.ts'), 'utf8');
  assert.match(source, /playbackPersist\(store, screenshotRedact, /);
  assert.doesNotMatch(source, /persistTurnFor|assistant-recording/);
});
