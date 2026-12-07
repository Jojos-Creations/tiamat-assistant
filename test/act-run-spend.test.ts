/**
 * One run's spend limit: the loop warns once when most of it is used, stops before a turn would go over it, and the
 * allowance server refuses a funded turn only past a looser limit, so the app's own stop and message come first.
 */

import '../test/hostFixture.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startRun } from '../main/electron/act-service.js';
import { RunSpend, SPEND_STOP, SPEND_WARNING } from '../main/electron/act-run-spend.js';
import type { RunDeps, RunProgress } from '../main/electron/act-run-types.js';
import type { ActionDigest, AgentAction } from '../act/types.js';
import type { ClaudeCallStats } from '../act/claude.js';
import { costNano, RUN_SPEND_LIMIT_NANO, SERVER_RUN_LIMIT_FACTOR } from '../act/cost.js';
import { AccountLedger, type LedgerReply } from '../server/allowance/src/ledger.js';
import { FakeStorage } from './allowance-fakes.js';

const HAIKU = 'claude-haiku-5-5';
const LIMIT = RUN_SPEND_LIMIT_NANO[HAIKU]!;

const stats = (inputTokens: number): ClaudeCallStats => ({ ms: 1, inputTokens, outputTokens: 0, raw: null });

test('a run counts each call once, warns once at three quarters, and stops before a turn would go over', () => {
  const spend = new RunSpend(() => 1_000);
  const s = stats(4); // 400 nanodollars on Haiku
  spend.add(HAIKU, s);
  spend.add(HAIKU, s); // the same stats again: a failed call left the last one in place
  assert.equal(spend.spentNano, 400);
  assert.equal(spend.warnNow(HAIKU), false);
  assert.equal(spend.wouldExceed(HAIKU), false);
  spend.add(HAIKU, stats(4));
  assert.equal(spend.warnNow(HAIKU), true);
  assert.equal(spend.warnNow(HAIKU), false, 'the warning is given once');
  assert.equal(spend.wouldExceed(HAIKU), true, '800 spent plus a 400 turn is over 1000');
  // A model with no price (an older ANTHROPIC_MODEL) costs nothing and is never stopped.
  spend.add('claude-old', stats(1_000_000));
  assert.equal(spend.spentNano, 800);
});

const DIGEST: ActionDigest = {
  url: 'https://example.com/long',
  title: 'A very long page',
  excerpt: 'x',
  elements: [{ ref: 'r1', role: 'link', name: 'Next', visible: true, enabled: true }],
};
const FAKE_WEBCONTENTS = {} as unknown as import('electron').WebContents;

test('a run whose turns are large tells the person first, then stops at the limit before the step cap', async () => {
  // Each turn costs a tenth of the limit, so the warning comes on turn 8 and the stop before turn 10.
  const perTurnTokens = LIMIT / 10 / 100;
  let calls = 0;
  let last: ClaudeCallStats | null = null;
  const deps: RunDeps = {
    openTarget: () => ({ webContents: FAKE_WEBCONTENTS, shared: false }),
    navigate: async () => {},
    buildDigest: async () => DIGEST,
    proposeAction: async () => {
      calls += 1;
      last = stats(perTurnTokens);
      return { type: 'click', ref: `ghost-${calls}` } satisfies AgentAction;
    },
    lastCallStats: () => last,
    activeModel: () => HAIKU,
    executeAction: async () => {},
    destroy: () => {},
  };
  const events: RunProgress[] = [];
  const result = await startRun('read the whole page', DIGEST.url, (p) => events.push(p), deps, undefined, { mode: 'accurate' });

  assert.equal(result, 'stuck');
  assert.equal(calls, 10, 'ten turns of a tenth each, then no eleventh');
  const warnings = events.filter((e) => e.notice === SPEND_WARNING);
  assert.equal(warnings.length, 1);
  const end = events.at(-1)!;
  assert.equal(end.stuckReason, 'budget');
  assert.equal(end.error, SPEND_STOP);
  assert.ok(events.indexOf(warnings[0]!) < events.indexOf(end), 'the warning comes before the stop');
});

test('a run with small turns is never warned or stopped by the limit', async () => {
  let calls = 0;
  let last: ClaudeCallStats | null = null;
  const events: RunProgress[] = [];
  const result = await startRun('g', DIGEST.url, (p) => events.push(p), {
    openTarget: () => ({ webContents: FAKE_WEBCONTENTS, shared: false }),
    navigate: async () => {},
    buildDigest: async () => DIGEST,
    proposeAction: async () => {
      calls += 1;
      last = stats(3_000);
      return { type: 'click', ref: `ghost-${calls}` } satisfies AgentAction;
    },
    lastCallStats: () => last,
    activeModel: () => HAIKU,
    executeAction: async () => {},
    destroy: () => {},
  });
  assert.equal(result, 'stuck');
  assert.ok(!events.some((e) => e.notice === SPEND_WARNING || e.stuckReason === 'budget'));
  assert.equal(events.at(-1)!.stuckReason, 'cap');
});

test('the server refuses a funded turn only once the run is past the looser limit', async () => {
  const ledger = new AccountLedger({ storage: new FakeStorage() });
  const ask = (op: Record<string, unknown>) =>
    ledger.fetch(new Request('https://ledger/', { method: 'POST', body: JSON.stringify(op) })).then((r) => r.json() as Promise<LedgerReply>);
  const now = Date.now();
  assert.equal((await ask({ op: 'startRun', welcome: 5, runId: 'r', mode: 'accurate', now })).ok, true);
  const reserve = (inputTokens: number) =>
    ask({ op: 'reserveTurn', runId: 'r', fallback: false, inputTokens, maxTokens: 16_000, dailyCapNano: 1e12, now });

  // Spend just under the app's own limit: the server still serves the next turn.
  const first = await reserve(1_000);
  assert.equal(first.ok, true);
  await ask({ op: 'settleTurn', runId: 'r', reservedNano: (first as { reserveNano: number }).reserveNano, actualNano: LIMIT - 1 });
  assert.equal((await reserve(1_000)).ok, true, 'just past the app limit, the server leaves the stop to the app');

  // Past the looser limit, it refuses.
  await ask({ op: 'settleTurn', runId: 'r', reservedNano: 0, actualNano: LIMIT * SERVER_RUN_LIMIT_FACTOR });
  const refused = await reserve(1_000);
  assert.deepEqual(refused, { ok: false, reason: 'run_spend' });
  assert.ok(costNano(HAIKU, 1_000, 16_000) < LIMIT * (SERVER_RUN_LIMIT_FACTOR - 1), 'one turn reservation fits in the gap between the two limits');
});
