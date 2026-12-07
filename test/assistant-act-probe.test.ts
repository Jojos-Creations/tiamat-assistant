/** `--act` is an entry the Assistant offers: it reads its arguments, logs each turn and wall event, writes one JSON file, and exits 0 only for a finished run. */
import './hostFixture.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runActProbe, type ActProbeDeps } from '../main/act-probe.js';
import type { WallEvent } from '../main/electron/actuate-walls.js';
import type { RunProgress } from '../main/electron/act-run-types.js';

function fakeDeps(result: 'done' | 'stuck', wall?: WallEvent) {
  const written: Array<{ path: string; json: { goal: string; url: string; result: string; turns: unknown[]; wallEvents: unknown[] } }> = [];
  const lines: string[] = [];
  const started: unknown[][] = [];
  const deps: ActProbeDeps = {
    startRun: (async (goal, url, report, _d, _l, options) => {
      started.push([goal, url, options]);
      report({ turn: 1, action: { type: 'click', ref: 'r1' } } as RunProgress);
      return result;
    }) as ActProbeDeps['startRun'],
    onWallEvent: (listener) => {
      if (wall) listener(wall);
      return () => void lines.push('wall listener removed');
    },
    writeFile: (path, text) => void written.push({ path, json: JSON.parse(text) }),
    log: (line) => void lines.push(line),
  };
  return { deps, written, lines, started };
}

test('a finished run writes its log and exits 0; a run that does not finish exits 1', async () => {
  const wall: WallEvent = { type: 'wall-detected', kind: 'captcha', reason: 'a check', url: 'https://example.com/' };
  const done = fakeDeps('done', wall);
  assert.equal(await runActProbe(['electron', '.', '--act', 'https://example.com/', '--goal', 'find it', '--out', 'x.json', '--mode', 'accurate'], done.deps), 0);
  assert.deepEqual(done.started, [['find it', 'https://example.com/', { mode: 'accurate' }]]);
  assert.equal(done.written.length, 1);
  assert.equal(done.written[0]!.path, 'x.json');
  assert.equal(done.written[0]!.json.result, 'done');
  assert.equal(done.written[0]!.json.turns.length, 1);
  assert.equal(done.written[0]!.json.wallEvents.length, 1, 'the wall event is in the same artifact');
  assert.ok(done.lines.some((l) => l.includes('click ref=r1')) && done.lines.some((l) => l.includes('WALL DETECTED (captcha)')));
  assert.ok(done.lines.includes('wall listener removed'), 'the wall listener is removed at the end');

  const stuck = fakeDeps('stuck');
  assert.equal(await runActProbe(['--act', 'https://example.com/', '--goal', 'find it'], stuck.deps), 1);
  assert.equal(stuck.written[0]!.path, 'act-log.json', 'the log has a default name');
  assert.deepEqual(stuck.started, [['find it', 'https://example.com/', { mode: undefined }]], 'an absent mode leaves the default');
});

test('a missing url or goal exits 1 without starting a run; a bare flag does not swallow the next flag', async () => {
  const errors: unknown[] = [];
  const original = console.error;
  console.error = (...a: unknown[]) => void errors.push(a);
  try {
    for (const argv of [['--act'], ['--act', 'https://example.com/'], ['--act', 'https://example.com/', '--goal'], ['--act', 'https://example.com/', '--goal', '--out', 'x.json']]) {
      const run = fakeDeps('done');
      assert.equal(await runActProbe(argv, run.deps), 1, argv.join(' '));
      assert.equal(run.started.length, 0, `${argv.join(' ')} started a run`);
    }
  } finally {
    console.error = original;
  }
  assert.equal(errors.length, 4, 'each refusal printed the usage line');
});
