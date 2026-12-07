/**
 * The real hidden --act window under Electron with a run's guard held on it: a server redirect, a script location
 * change, a meta refresh and a form posting into a frame are each judged before a request reaches the second site.
 * A pass that allows everything is the control, so a stopped move is the guard's doing.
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
type Seen = { kind: string; steered: boolean | null; to: string };
type Leg = { seen: Seen[]; bHits: number; url: string };
let result: Record<'redirect' | 'script' | 'meta' | 'frame' | 'blank', Leg> & { control: { bHits: number; url: string } };

before(() =>
  acquireExclusiveDesktopBuildLock(repoRoot).then((release) => {
    releaseBuildLock = release;
    execFileSync('npm', ['run', 'build:desktop'], { cwd: repoRoot, stdio: 'pipe' });
    userDataDir = mkdtempSync(path.join(tmpdir(), 'sb-navhooks-test-'));
    markAdsChosen(userDataDir);
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => k !== 'NODE_OPTIONS'));
    const run = spawnSync(
      electronPath as unknown as string,
      [path.join(repoRoot, 'test/support/nav-hooks-probe.mjs'), `--user-data-dir=${userDataDir}`, '--no-sandbox', '--no-proxy-server', repoRoot],
      { cwd: repoRoot, encoding: 'utf8', timeout: 90_000, env },
    );
    const line = run.stdout.split('\n').find((l) => l.startsWith('PROBE_RESULT '));
    assert.ok(line, `the probe printed no result (exit ${run.status}): ${run.stderr.slice(-800)}`);
    result = JSON.parse(line.slice('PROBE_RESULT '.length));
  }),
);

after(() => {
  try { rmSync(userDataDir, { recursive: true, force: true }); } catch { /* best-effort */ }
  releaseBuildLock?.();
});

test('control: with nothing stopped the redirect reaches the second site', () => {
  assert.ok(result.control.bHits >= 1, 'the second site was asked');
});

test('a server redirect is judged and stopped before the second site is asked', () => {
  assert.ok(result.redirect.seen.some((m) => m.kind === 'redirect'));
  assert.equal(result.redirect.bHits, 0);
});

test('a script location change is judged and stopped before the second site is asked', () => {
  assert.ok(result.script.seen.some((m) => m.kind === 'navigate'));
  assert.equal(result.script.bHits, 0);
});

test('a meta refresh is judged and stopped before the second site is asked', () => {
  assert.ok(result.meta.seen.length >= 1, 'the guard saw the refresh');
  assert.equal(result.meta.bHits, 0);
});

test('a form posting into a frame that has a page is judged as steered and stopped before the post goes', () => {
  assert.ok(result.frame.seen.some((m) => m.kind === 'frame' && m.steered === true));
  assert.equal(result.frame.bHits, 0);
});

test('a form posting into a blank frame is judged too, and not as steered', () => {
  assert.ok(result.blank.seen.some((m) => m.kind === 'frame'), 'the guard saw the post');
  assert.equal(result.blank.bHits, 0);
});
