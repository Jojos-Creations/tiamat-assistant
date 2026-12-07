/** server/allowance's summary for the status board: pool refusals, places taken and each day's use, as totals only. */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { BudgetOp, BudgetReply } from '../server/allowance/src/budget.js';
import { alphaSummary, summarizeDay } from '../server/allowance/src/feed.js';
import { makeEnv, type namespace } from './allowance-fakes.js';

const NOW = Date.UTC(2026, 10, 20, 12);
const DAY_MS = 86_400_000;

async function call<T>(ns: ReturnType<typeof namespace>, name: string, op: unknown): Promise<T> {
  const res = await ns.get(ns.idFromName(name)).fetch(new Request('https://do/', { method: 'POST', body: JSON.stringify(op) }));
  return (await res.json()) as T;
}

test('a day is summed over its rows, with the heaviest accounts and the new ones picked out', () => {
  const day = summarizeDay(
    '2026-11-20',
    { a: { runs: 3, nano: 500, alpha: true }, b: { runs: 1, nano: 100 }, c: { runs: 2, nano: 900, alpha: true }, '(other)': { runs: 4, nano: 50 } },
    new Set(['a']),
  );
  assert.deepEqual(day, { day: '2026-11-20', accounts: 3, alphaAccounts: 2, newAccounts: 2, runs: 10, nano: 1550, topNano: 900, top5Nano: 1500, shared: true });
});

test('the heaviest five are five, however many accounts the day has', () => {
  const rows = Object.fromEntries([70, 10, 60, 20, 50, 30, 40].map((nano, i) => [`k${i}`, { runs: 1, nano }]));
  const day = summarizeDay('2026-11-20', rows, new Set());
  assert.equal(day.topNano, 70);
  assert.equal(day.top5Nano, 70 + 60 + 50 + 40 + 30);
  assert.equal(day.accounts, 7);
});

test('an empty day reads as zeros', () => {
  assert.deepEqual(summarizeDay('2026-11-20', {}, new Set()), { day: '2026-11-20', accounts: 0, alphaAccounts: 0, newAccounts: 0, runs: 0, nano: 0, topNano: 0, top5Nano: 0, shared: false });
});

test('the pool counts the turns its cap turns away, and guests among them', async () => {
  const env = makeEnv();
  const reserve = (nano: number, guestCapNano?: number) =>
    call<BudgetReply>(env.BUDGET, 'global', { op: 'reserve', nano, capNano: 1000, ...(guestCapNano !== undefined ? { guestCapNano } : {}), now: NOW } satisfies BudgetOp);
  assert.equal((await reserve(600)).ok, true);
  assert.equal((await reserve(100, 50)).guestFull, true);
  assert.equal((await call<BudgetReply>(env.BUDGET, 'global', { op: 'reserve', nano: 600, capNano: 1000, now: NOW + 3 } satisfies BudgetOp)).ok, false);
  const read = await call<BudgetReply>(env.BUDGET, 'global', { op: 'read', now: NOW + 5 } satisfies BudgetOp);
  assert.equal(read.refused, 2);
  assert.equal(read.guestRefused, 1);
  assert.equal(read.firstRefusedAt, NOW);
  assert.equal(read.day, '2026-11-20');
  const next = await call<BudgetReply>(env.BUDGET, 'global', { op: 'read', now: NOW + DAY_MS } satisfies BudgetOp);
  assert.equal(next.refused, 0);
  assert.equal(next.firstRefusedAt, undefined);
});

test('reading the pool stores nothing, so a reader a day off cannot reset it', async () => {
  const env = makeEnv();
  await call(env.BUDGET, 'global', { op: 'settle', reservedNano: 0, actualNano: 700, now: NOW } satisfies BudgetOp);
  const early = await call<BudgetReply>(env.BUDGET, 'global', { op: 'read', now: NOW - DAY_MS } satisfies BudgetOp);
  assert.equal(early.spentNano, 0);
  assert.equal(early.day, '2026-11-19');
  const late = await call<BudgetReply>(env.BUDGET, 'global', { op: 'read', now: NOW + DAY_MS } satisfies BudgetOp);
  assert.equal(late.spentNano, 0);
  const now = await call<BudgetReply>(env.BUDGET, 'global', { op: 'read', now: NOW } satisfies BudgetOp);
  assert.equal(now.spentNano, 700);
  assert.equal(now.day, '2026-11-20');
});

test('the summary carries totals and no row name', async () => {
  const env = makeEnv({ DAILY_CAP_USD: '5', GUEST_DAILY_CAP_USD: '1', ALPHA_OPEN_SEATS: '100', ALPHA_ENDS: '2026-12-29' });
  const usage = (ms: number, acct: string, runs: number, nano: number, alpha = false) =>
    call(env.STATS, `usage:${new Date(ms).toISOString().slice(0, 10)}`, { op: 'usage', acct, runs, nano, ...(alpha ? { alpha } : {}) });
  await usage(NOW - 3 * DAY_MS, 'returning-key', 1, 10);
  await usage(NOW - DAY_MS, 'yesterday-key', 2, 40);
  await usage(NOW, 'returning-key', 2, 300, true);
  await usage(NOW, 'fresh-key', 1, 700, true);
  await call(env.BUDGET, 'global', { op: 'settle', reservedNano: 0, actualNano: 1000, now: NOW } satisfies BudgetOp);
  await call(env.INVITES, 'invites', { op: 'seat', accountId: 'acct-1', seats: 100 });
  await call(env.INVITES, 'invites', { op: 'claim', codeHash: 'h1', accountId: 'acct-2' });
  await call(env.INVITES, 'invites', { op: 'claim', codeHash: 'h1', accountId: 'acct-2' });
  await call(env.INVITES, 'invites', { op: 'claim', codeHash: 'h2', accountId: 'acct-3' });
  await call(env.INVITES, 'invites', { op: 'claim', codeHash: 'h3', accountId: 'acct-4' });
  const limits = { perDay: 10, perTester: 50, total: 1000 };
  for (const friend of ['friend-1', 'friend-2', 'friend-2']) await call(env.INVITES, 'invites', { op: 'friend', inviterId: 'acct-2', accountId: friend, day: '2026-11-20', limits });
  await call(env.INVITES, 'invites', { op: 'friend', inviterId: 'acct-3', accountId: 'friend-3', day: '2026-11-20', limits });

  const s = await alphaSummary(env, NOW);
  assert.deepEqual(s.pool, { day: '2026-11-20', capNano: 5e9, guestCapNano: 1e9, spentNano: 1000, reservedNano: 0, guestSpentNano: 0, refused: 0, guestRefused: 0, firstRefusedAt: null });
  assert.equal(s.recording, true);
  assert.equal((await alphaSummary(makeEnv({ STATS_HASH_SECRET: '' }), NOW)).recording, false);
  assert.deepEqual(s.alpha, { ends: '2026-12-29', openSeats: 100, seatsTaken: 1, codesClaimed: 3, friendsAdmitted: 3, mostFriendsByOne: 2 });
  assert.deepEqual(s.days, [
    { day: '2026-11-20', accounts: 2, alphaAccounts: 2, newAccounts: 1, runs: 3, nano: 1000, topNano: 700, top5Nano: 1000, shared: false },
    { day: '2026-11-19', accounts: 1, alphaAccounts: 0, newAccounts: 1, runs: 2, nano: 40, topNano: 40, top5Nano: 40, shared: false },
  ]);
  const text = JSON.stringify(s);
  for (const hidden of ['returning-key', 'fresh-key', 'yesterday-key', 'acct-1', 'acct-2', 'h1', 'friend-1']) assert.equal(text.includes(hidden), false, hidden);
});
