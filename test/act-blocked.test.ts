/** The block guard's own contract: one lookup per address, and what a hit emits, in which order. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBlockGuard, type BlockGuardInit } from '../main/electron/act-blocked.js';
import type { BlockHit } from '../host-types.js';
import type { RunProgress } from '../main/electron/act-run-types.js';

const HIT: BlockHit = { list: 'malware', host: 'bad.example', source: 'URLhaus' } as BlockHit;
const TARGET = {} as BlockGuardInit['target'];
const SUMMARY = { url: 'https://bad.example/', title: 't', elementCount: 3 };

function guard(opts: { screenshot?: () => Promise<string | undefined> } = {}) {
  const log: string[] = [];
  const progress: RunProgress[] = [];
  const lookups: string[] = [];
  const g = createBlockGuard({
    deps: {
      checkUrl: async (url) => {
        lookups.push(url);
        return HIT;
      },
      emitWall: () => void log.push('wall'),
      lastCallStats: () => {
        log.push('stats');
        return { calls: 7 } as never;
      },
      captureScreenshot: async () => {
        log.push('screenshot');
        return opts.screenshot ? opts.screenshot() : 'SHOT';
      },
    },
    allowAdult: false,
    runId: 'run-1',
    target: TARGET,
    onProgress: (p) => {
      log.push('progress');
      progress.push(p);
    },
  });
  return { g, log, progress, lookups };
}

test('a destination is looked up once per run, however often it is asked about', async () => {
  const { g, lookups } = guard();
  await Promise.all([g.blockedBy('https://a.example/'), g.blockedBy('https://a.example/')]);
  await g.blockedBy('https://a.example/');
  await g.blockedBy('https://b.example/');
  assert.deepEqual(lookups, ['https://a.example/', 'https://b.example/']);
});

test('no address and no lookup dependency are no hit', async () => {
  const { g, lookups } = guard();
  assert.equal(await g.blockedBy(undefined), null);
  assert.deepEqual(lookups, []);
});

test('a hit raises the wall, reads the stats, takes the screenshot, then reports progress, in that order', async () => {
  const { g, log } = guard();
  assert.equal(await g.endBlocked(HIT, 2, 'https://bad.example/', SUMMARY), 'stuck');
  assert.deepEqual(log, ['wall', 'stats', 'screenshot', 'progress']);
});

test('the progress event carries the reason, the stats and the screenshot', async () => {
  const { g, progress } = guard();
  await g.endBlocked(HIT, 2, 'https://bad.example/', SUMMARY, { type: 'navigate', value: 'https://bad.example/' });
  assert.equal(progress.length, 1);
  const p = progress[0]!;
  assert.equal(p.runId, 'run-1');
  assert.equal(p.turn, 2);
  assert.equal(p.stuckReason, 'blocked');
  assert.equal(p.error, 'Blocked: malware list: bad.example (URLhaus)');
  assert.equal(p.screenshot, 'SHOT');
  assert.deepEqual(p.stats, { calls: 7 });
  assert.equal(p.action?.type, 'navigate');
  assert.deepEqual(p.digestSummary, SUMMARY);
});

test('a screenshot that throws leaves the event without one', async () => {
  const { g, progress } = guard({ screenshot: async () => { throw new Error('gone'); } });
  await g.endBlocked(HIT, 0, 'https://bad.example/', SUMMARY);
  assert.equal(progress[0]!.screenshot, undefined);
  assert.equal('action' in progress[0]!, false);
});
