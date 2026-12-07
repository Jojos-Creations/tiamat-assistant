/**
 * The Assistant's hidden window under the real Electron binary: it leaves the person's own session handlers alone, holds
 * the debugger only while it works, will not press Enter for a control that never got the focus, and answers a box only
 * for the words it was allowed to answer. See test/fixtures/act-assistant-window/probe.mjs.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildElectron, removeBuild, runProbe } from './support/electron-probe.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.join(here, '..');
let build: string;
let stdout = '';
const result = <T>(key: string): T => {
  const m = new RegExp(`^RESULT ${key} (.*)$`, 'm').exec(stdout);
  assert.ok(m, `no ${key} line in: ${stdout.slice(-1500)}`);
  return JSON.parse(m![1]!) as T;
};

before(async () => {
  build = buildElectron(repoRoot, 'act-assistant-window');
  stdout = await runProbe(path.join(here, 'fixtures', 'act-assistant-window', 'probe.mjs'), [], { cwd: repoRoot, build, timeoutMs: 120_000 });
});
after(() => removeBuild(build));

test('opening the Assistant\'s window leaves the session\'s own permission handler answering', () => {
  const r = result<{ before: number; after: number }>('PERMS');
  assert.equal(r.before, 1, 'positive control: the handler answered before the window opened');
  assert.equal(r.after, 2, 'and still answers after it');
});

test('the debugger is released after a digest and an action, and one another client holds is left attached', () => {
  assert.deepEqual(result('DEBUG'), { afterDigest: false, afterAction: false, sharedStays: true, reattach: true });
});

test('Enter with the ref of a control that cannot take the focus presses nothing; with one that can, it presses', () => {
  const r = result<{ refused: string | null; afterHelp: string; afterPay: string }>('FOCUS');
  assert.match(r.refused ?? 'not refused', /cannot take the keyboard focus/);
  assert.equal(r.afterHelp, 'start', 'the form was not submitted by a key meant for Help');
  assert.equal(r.afterPay, 'PAID-SUBMITTED', 'positive control: Enter on a control that holds the focus is pressed');
});

test('a confirm is dismissed and noted; an armed yes is for that box\'s words, not another box', () => {
  const r = result<{ dismissed: string; note: string; otherBox: string; armedBoxAnswered: string; boxOfDigest: string }>('DIALOG');
  assert.equal(r.dismissed, 'NO');
  assert.match(r.note, /Pay \$500 now\?/);
  assert.equal(r.boxOfDigest, 'Pay $500 now?', 'the words the browser saw are the digest\'s box');
  assert.equal(r.otherBox, 'NO2', 'a different box that opens first is not answered yes');
  assert.equal(r.armedBoxAnswered, 'YES', 'the box that was allowed gets its yes');
});

test('page text that copies the app\'s note of a dismissed box arms nothing, and a destructive confirm that follows is not answered yes', () => {
  const r = result<{ box: string | null; noteInExcerpt: boolean; armError: string | null; title: string }>('SPOOF');
  assert.equal(r.noteInExcerpt, true, 'positive control: the spoofed note is in the digest\'s text');
  assert.equal(r.box, null, 'but it is not a box the browser saw');
  assert.match(r.armError ?? 'armed without error', /no JavaScript box was noted/);
  assert.equal(r.title, 'KEPT', 'the destructive confirm was dismissed');
});

test('through the app\'s own session wiring, a permission refused to the Assistant\'s window is told to the run', () => {
  assert.deepEqual(result('WIRE'), { told: 'notifications' });
});

test('a page that asks for the location is refused, the action returns a remark instead of stopping the run, and the search box still works', () => {
  const r = result<{ geoThrew: string | null; geoRemark: string | null; geoTitle: string; fillThrew: string | null; typed: string }>('GEO');
  assert.equal(r.geoTitle, 'GEO-ERR-1', 'the page was told PERMISSION_DENIED (positive control: its error callback ran, not the success one)');
  assert.equal(r.geoThrew, null, 'the click did not throw');
  assert.equal(r.geoRemark, 'location denied, nothing shared');
  assert.equal(r.fillThrew, null);
  assert.equal(r.typed, 'pizza near me', 'the run went on and used the search box');
});
