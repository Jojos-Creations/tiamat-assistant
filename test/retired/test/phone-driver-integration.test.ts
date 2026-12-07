/**
 * The real hidden desktop driver (addons/assistant/main/electron/actuate.ts openDesktopDriver), in the built app under Electron: desktop
 * width in the panel's aspect, the desktop identity, the panel's session, never shown; the panel follows its pages
 * and is scrolled to what the Assistant works on.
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
  base: string;
  identity: { w: number; h: number; ua: string; mobile: boolean; cookie: string };
  visibleAnywhere: boolean;
  phoneUrlAfterFollow: string;
  hit: boolean;
  scrollY: number;
  outline: string;
  miss: boolean;
  driverUrlAfterPhone: string;
  phoneDestroyed: boolean;
};

before(() => {
  return acquireExclusiveDesktopBuildLock(repoRoot).then((release) => {
    releaseBuildLock = release;
    execFileSync('npm', ['run', 'build:desktop'], { cwd: repoRoot, stdio: 'pipe' });
    userDataDir = mkdtempSync(path.join(tmpdir(), 'sb-driver-test-'));
    markAdsChosen(userDataDir);
    const run = spawnSync(
      electronPath as unknown as string,
      [path.join(repoRoot, 'test/support/phone-driver-probe.mjs'), `--user-data-dir=${userDataDir}`, repoRoot],
      { cwd: repoRoot, encoding: 'utf8', timeout: 90_000 },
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

test('the driver is 1280 wide in the panel\'s aspect, a desktop browser, on the panel\'s session, and never shown', () => {
  assert.equal(result.identity.w, 1280);
  assert.equal(result.identity.h, Math.round((1280 * 700) / 390));
  assert.match(result.identity.ua, /X11; Linux x86_64|Macintosh|Windows NT/);
  assert.doesNotMatch(result.identity.ua, /Mobile|Android/);
  assert.equal(result.identity.mobile, false);
  assert.match(result.identity.cookie, /probe=shared/, 'the cookie the panel\'s page set is the driver\'s too');
  assert.equal(result.visibleAnywhere, false, 'no window was ever shown');
});

test('the panel follows the driver\'s page and is scrolled to, and outlines, the element worked on', () => {
  assert.equal(result.phoneUrlAfterFollow, `${result.base}/b`);
  assert.equal(result.hit, true);
  assert.ok(result.scrollY > 1000, `scrolled to the button, got ${result.scrollY}`);
  assert.match(result.outline, /3px/);
});

test('a label the panel does not show is a miss, and a page opened in the panel reaches the driver', () => {
  assert.equal(result.miss, false);
  assert.equal(result.driverUrlAfterPhone, `${result.base}/a`);
  assert.equal(result.phoneDestroyed, false, 'the panel survives the driver');
});
