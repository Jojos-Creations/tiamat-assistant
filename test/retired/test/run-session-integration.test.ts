/**
 * The Assistant's run session against the person's, under real Electron with one local server answering for several
 * names. Every check reads what the server was sent or what the other session holds, not an exit code.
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
let r: {
  persistent: boolean;
  leftOverBeforeRun: number;
  driverOnRunSession: boolean;
  signedOut: string[];
  withLogins: { a: string[]; b: string[] };
  geolocation: string;
  download: { prevented: boolean } | null;
  emptiedAfterRun: boolean;
  personAfter: string[];
  personPlanted: boolean;
  rotRun: string;
  rotPersonCookie: string[];
  rotRunSessionAfter: number;
  rotPersonNext: string;
};

before(() =>
  acquireExclusiveDesktopBuildLock(repoRoot).then((release) => {
    releaseBuildLock = release;
    execFileSync('npm', ['run', 'build:desktop'], { cwd: repoRoot, stdio: 'pipe' });
    userDataDir = mkdtempSync(path.join(tmpdir(), 'sb-runsession-test-'));
    markAdsChosen(userDataDir);
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => k !== 'NODE_OPTIONS'));
    const run = spawnSync(
      electronPath as unknown as string,
      [path.join(repoRoot, 'test/support/run-session-probe.mjs'), `--user-data-dir=${userDataDir}`, '--no-sandbox', repoRoot],
      { cwd: repoRoot, encoding: 'utf8', timeout: 120_000, env },
    );
    const line = run.stdout.split('\n').find((l) => l.startsWith('PROBE_RESULT '));
    assert.ok(line, `the probe printed no result (exit ${run.status}): ${run.stderr.slice(-800)}`);
    r = JSON.parse(line.slice('PROBE_RESULT '.length));
  }),
);

after(() => {
  try { rmSync(userDataDir, { recursive: true, force: true }); } catch { /* best-effort */ }
  releaseBuildLock?.();
});

test('the run session is in memory, apart from the person\'s, and the run\'s window works in it', () => {
  assert.equal(r.persistent, false);
  assert.equal(r.driverOnRunSession, true);
});

test('a cookie left in the run session from before is gone before the run\'s first page', () => {
  assert.equal(r.leftOverBeforeRun, 0);
});

test('signed out, a request to a site the person is signed in on carries no cookie', () => {
  assert.equal(r.signedOut.length >= 1, true, 'the server was asked, so an empty list means no cookie and not no request');
  assert.deepEqual(r.signedOut.filter((c) => c !== ''), []);
});

test('with the site\'s logins the request carries the person\'s cookie, and another site\'s does not', () => {
  assert.ok(r.withLogins.a.some((c) => c.includes('sid=person-a')), `the site's own cookie went: ${JSON.stringify(r.withLogins.a)}`);
  assert.equal(r.withLogins.b.length >= 1, true);
  assert.deepEqual(r.withLogins.b.filter((c) => c.includes('person-b')), []);
});

test('a page in the run is refused a permission and cannot start a download', () => {
  assert.match(r.geolocation, /denied/);
  assert.deepEqual(r.download, { prevented: true });
});

test('when the run\'s window goes the run session is empty, and the person\'s cookies are as they were and nothing the site set came back', () => {
  assert.equal(r.emptiedAfterRun, true);
  assert.deepEqual(r.personAfter, ['a.test=person-a', 'b.test=person-b', 'rot.test=T1']);
  assert.equal(r.personPlanted, false);
});

test('a site that issues a new token on each use: the run is signed in, and the person\'s own cookie is exactly as it was, so nothing the run set is copied back', () => {
  assert.equal(r.rotRun, 'signed in');
  assert.deepEqual(r.rotPersonCookie, ['sid=T1']);
  assert.equal(r.rotRunSessionAfter, 0);
});

test('a site that spends a token on first use signs the person out of its own pages once a run has used the copy (the cost of never copying a cookie back)', () => {
  assert.equal(r.rotPersonNext, 'signed out');
});

test('a guarded site\'s hand-off through the run target copies the exact host\'s login and no sibling host\'s', () => {
  assert.deepEqual(r.guardedCopy, ['mail.g.test=mail-g']);
});
