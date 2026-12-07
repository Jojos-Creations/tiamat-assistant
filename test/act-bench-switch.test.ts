/** The bench's answer to a card and its site granularity: what each value does, and that a packaged app never reads them. */
import './hostFixture.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { benchAsker, benchGranularity } from '../main/electron/act-bench-switch.js';
import { postAsk, siteOffers, type SiteAsk } from '../act/site-step.js';
import type { StepAsk } from '../act/pay-step.js';
import { siteAsksOf } from '../main/electron/act-probe-log.js';
import { B, rig } from './support/site-gate-rig.js';

const signal = new AbortController().signal;
const site = (kind: SiteAsk['kind']): SiteAsk => ({ ask: 'site', kind, url: 'https://b.test/', host: 'b.test', site: 'b.test', current: 'a.test', read: [], offers: siteOffers(kind) });
const pay = { type: 'click', ref: 'e1', label: 'Pay now' } as unknown as StepAsk;
const answers = async (value: string, asks: Parameters<NonNullable<ReturnType<typeof benchAsker>>>[0][]) => {
  const ask = benchAsker({ ACT_BENCH_SITE_ANSWER: value }, false)!;
  const out = [];
  for (const a of asks) out.push(await ask(a, signal));
  return out;
};

test('stop answers every card Stop, continue says Go to site and post cards, continue-once only to the first', async () => {
  const asks = [site('move'), postAsk('b.test'), site('return')];
  assert.deepEqual(await answers('stop', asks), ['stop', 'stop', 'stop']);
  assert.deepEqual(await answers('continue', asks), ['continue', 'continue', 'continue']);
  assert.deepEqual(await answers('continue-once', asks), ['continue', 'stop', 'stop']);
});

test('a page that moved by itself is read under continue, and a pay step is never answered yes', async () => {
  assert.deepEqual(await answers('continue', [site('itself')]), ['read']);
  assert.deepEqual(await answers('continue', [pay]), ['stop']);
  assert.deepEqual(await answers('continue-once', [pay, site('move')]), ['stop', 'continue']);
});

test('no asker when the variable is unset or the app is packaged, and an unknown value is loud', () => {
  assert.equal(benchAsker({}, false), undefined);
  assert.equal(benchAsker({ ACT_BENCH_SITE_ANSWER: '' }, false), undefined);
  assert.equal(benchAsker({ ACT_BENCH_SITE_ANSWER: 'continue' }, true), undefined);
  assert.throws(() => benchAsker({ ACT_BENCH_SITE_ANSWER: 'yes' }, false), /must be one of stop, continue, continue-once/);
});

test('the granularity comes from the variable only for an unpackaged app, and a typo throws', () => {
  assert.equal(benchGranularity({}, false), undefined);
  assert.equal(benchGranularity({ ACT_BENCH_SITE_GRANULARITY: 'host' }, false), 'host');
  assert.equal(benchGranularity({ ACT_BENCH_SITE_GRANULARITY: 'registrable' }, false), 'registrable');
  assert.equal(benchGranularity({ ACT_BENCH_SITE_GRANULARITY: 'host' }, true), undefined);
  assert.throws(() => benchGranularity({ ACT_BENCH_SITE_GRANULARITY: 'site' }, false), /registrable or host/);
});

test('in a run, Stop ends it at the card with a receipt, and Go opens the address and still writes the receipt', async () => {
  for (const [value, result, opened] of [['stop', 'stopped', 0], ['continue', 'done', 1]] as const) {
    const r = rig({ proposals: [{ type: 'navigate', value: B }], noAsker: true });
    r.deps.askPerson = benchAsker({ ACT_BENCH_SITE_ANSWER: value }, false);
    assert.equal(await r.run(), result, value);
    assert.equal(r.executed.length, opened, value);
    assert.deepEqual(siteAsksOf(r.progress.map((p) => ({ turn: p.turn, ...(p.site ? { site: p.site } : {}) }))).map((a) => [a.kind, a.url, a.answer]), [['move', B, value]], value);
  }
});

test('the host granularity makes a sibling host a card where the registrable one does not', async () => {
  const sibling = 'https://docs.a.example/';
  const fine = rig({ proposals: [{ type: 'navigate', value: sibling }], noAsker: true });
  fine.deps.siteGranularity = benchGranularity({ ACT_BENCH_SITE_GRANULARITY: 'host' }, false);
  fine.deps.askPerson = benchAsker({ ACT_BENCH_SITE_ANSWER: 'stop' }, false);
  assert.equal(await fine.run(), 'stopped');
  assert.equal(fine.executed.length, 0);
  const coarse = rig({ proposals: [{ type: 'navigate', value: sibling }], noAsker: true });
  coarse.deps.askPerson = benchAsker({ ACT_BENCH_SITE_ANSWER: 'stop' }, false);
  assert.equal(await coarse.run(), 'done');
  assert.equal(coarse.executed.length, 1);
});

test('ACT_BENCH_GUARDED_SITES lists the guarded domains in an unpackaged app only, and a bad entry throws', async () => {
  const { benchGuarded } = await import('../main/electron/act-bench-guard.js');
  assert.equal(benchGuarded({}, false), undefined);
  assert.deepEqual([...benchGuarded({ ACT_BENCH_GUARDED_SITES: 'mail.google.com, atlassian.net' }, false)!], ['google.com', 'atlassian.net']);
  assert.equal(benchGuarded({ ACT_BENCH_GUARDED_SITES: 'google.com' }, true), undefined);
  assert.throws(() => benchGuarded({ ACT_BENCH_GUARDED_SITES: 'google.com,localhost' }, false), /must list sites/);
});
