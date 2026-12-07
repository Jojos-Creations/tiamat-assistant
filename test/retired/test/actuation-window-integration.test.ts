/**
 * The real hidden --act window (addons/assistant/main/electron/actuate.ts openActuationWindow), in the built app under Electron:
 * a page in it cannot open a pop-up and cannot navigate itself to a file: URL. A plain window with the same page is
 * the control, so a refusal here is the window's doing and not the harness's.
 */
import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import electronPath from 'electron';
import { acquireExclusiveDesktopBuildLock } from './support/exclusive-desktop-build.js';
import { markAdsChosen } from './support/ads-chosen.js';

const repoRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
let releaseBuildLock: (() => void) | null = null;
let userDataDir: string;
let result: {
  startUrl: string;
  targetUrl: string;
  actuation: { popupsOpened: number; urlAfterNavigation: string };
  control: { popupsOpened: number; urlAfterNavigation: string };
};

before(() => {
  releaseBuildLock = null;
  return acquireExclusiveDesktopBuildLock(repoRoot).then((release) => {
    releaseBuildLock = release;
    execFileSync('npm', ['run', 'build:desktop'], { cwd: repoRoot, stdio: 'pipe' });
    userDataDir = mkdtempSync(path.join(tmpdir(), 'sb-actwin-test-'));
    markAdsChosen(userDataDir);
    const run = spawnSync(
      electronPath as unknown as string,
      [path.join(repoRoot, 'test/support/actuation-window-probe.mjs'), `--user-data-dir=${userDataDir}`, repoRoot],
      { cwd: repoRoot, encoding: 'utf8', timeout: 60_000 },
    );
    const line = run.stdout.split('\n').find((l) => l.startsWith('PROBE_RESULT '));
    assert.ok(line, `the probe printed no result (exit ${run.status}): ${run.stderr.slice(-800)}`);
    result = JSON.parse(line.slice('PROBE_RESULT '.length));
  });
});

after(() => {
  try { rmSync(userDataDir, { recursive: true, force: true }); } catch { /* best-effort */ }
  releaseBuildLock?.();
});

test('control: an unconfined window lets its page open a pop-up and navigate to a file: URL', () => {
  assert.ok(result.control.popupsOpened >= 1, 'window.open opened a window');
  assert.equal(result.control.urlAfterNavigation, result.targetUrl, 'location.href moved the page');
});

test('the hidden actuation window denies window.open and refuses a file: navigation', () => {
  assert.equal(result.actuation.popupsOpened, 0, 'no pop-up window');
  assert.equal(result.actuation.urlAfterNavigation, result.startUrl, 'the page stayed where it was');
});
