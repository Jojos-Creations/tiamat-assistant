/** The check the Assistant registers with the Browser: a page is driven exactly while the run works in it. */
import './hostFixture.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { WebContents } from 'electron';
import type { RunDeps } from '../main/electron/act-run-types.js';
import type { ActionDigest } from '../act/types.js';
import { lentContext } from './support/lent-context.js';
import { setStandInUserData, standInForElectron } from './support/electron-stand-in.js';

standInForElectron();
const { assistantAddon } = await import('../main.js');
const { startRun } = await import('../main/electron/act-service.js');

const DIGEST: ActionDigest = { url: 'https://example.com/', title: 'A page', excerpt: 'Text.', elements: [] };
const PANEL = { id: 7, isDestroyed: () => false } as unknown as WebContents;

/** A run that works in a visible panel, calling `during` from inside its first turn. */
function runIn(during: () => void): Promise<string> {
  const deps: RunDeps = {
    openTarget: () => ({ webContents: PANEL, shared: true }),
    navigate: async () => {},
    buildDigest: async () => DIGEST,
    proposeAction: async () => {
      during();
      return { type: 'done' };
    },
    executeAction: async () => {},
    destroy: () => {},
  };
  return startRun('a goal', DIGEST.url, () => {}, deps);
}

test('with the Assistant\'s check registered, a page is driven exactly while the run works in it', async () => {
  const userData = mkdtempSync(join(tmpdir(), 'driven-page-'));
  setStandInUserData(userData);
  try {
    const { ctx, drivenPageChecks } = lentContext(userData);
    await assistantAddon.register(ctx);
    assert.equal(drivenPageChecks.length, 1, 'registering the add-on gave the Browser one check');
    const driven = (id: number): boolean => drivenPageChecks.some((check) => check(id));

    const seen: Array<[boolean, boolean]> = [];
    assert.equal(driven(7), false, 'before the run');
    await runIn(() => seen.push([driven(7), driven(8)]));
    assert.deepEqual(seen, [[true, false]], 'positive control: the run\'s page is driven and another is not');
    assert.equal(driven(7), false, 'after the run');
  } finally {
    rmSync(userData, { recursive: true, force: true });
  }
});
