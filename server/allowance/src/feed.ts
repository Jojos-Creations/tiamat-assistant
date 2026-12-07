/**
 * What the status board shows about the alpha: today's shared pool, the places taken, and each recent day's use, as
 * totals only. No account id or usage key leaves here, so the reader learns how much is used and never by whom.
 */

import type { BudgetOp, BudgetReply } from './budget.js';
import type { DurableObjectNamespace, Env } from './env.js';
import type { InviteCounts, InviteOp } from './invites.js';
import { usdToNano } from './prices.js';
import type { UsageRow } from './stats.js';

/** Days of use the summary reports, newest first. */
export const SUMMARY_DAYS = 2;
/** Days before a reported day that decide whether an account is new on it. */
export const NEW_ACCOUNT_LOOKBACK_DAYS = 7;
/** The usage row accounts share once a day has more than MAX_USAGE_ROWS_PER_DAY of them. */
const SHARED_ROW = '(other)';

/** One UTC day's funded use across all accounts. */
export interface DayUse {
  day: string;
  /** Accounts with any use, and how many of them are in the alpha. */
  accounts: number;
  alphaAccounts: number;
  /** Accounts with no funded use in the NEW_ACCOUNT_LOOKBACK_DAYS days before, which a returning account can be too. */
  newAccounts: number;
  runs: number;
  nano: number;
  /** What the heaviest account and the heaviest five spent, which is how one person's share of the day is read. */
  topNano: number;
  top5Nano: number;
  /** True when some accounts shared a row, so the account counts are a floor. */
  shared: boolean;
}

export interface AlphaSummary {
  at: number;
  pool: {
    day: string;
    capNano: number;
    guestCapNano: number;
    spentNano: number;
    reservedNano: number;
    guestSpentNano: number;
    /**
     * Turns the cap turned away today, the guests' share of them, and when the first was. A guest turned away by
     * the guests' smaller cap counts too, so a first refusal does not by itself mean the whole pool was spent.
     */
    refused: number;
    guestRefused: number;
    firstRefusedAt: number | null;
  };
  /** False when STATS_HASH_SECRET is unset, so no usage is recorded and `days` reads as zeros whatever was used. */
  recording: boolean;
  alpha: { ends: string; openSeats: number; seatsTaken: number; codesClaimed: number; friendsAdmitted: number; mostFriendsByOne: number };
  days: DayUse[];
}

const dayOf = (ms: number) => new Date(ms).toISOString().slice(0, 10);

async function call<T>(ns: DurableObjectNamespace, name: string, op: unknown): Promise<T> {
  const res = await ns.get(ns.idFromName(name)).fetch(new Request('https://do/', { method: 'POST', body: JSON.stringify(op) }));
  return (await res.json()) as T;
}

/** One day's totals from its usage rows; `seenBefore` holds the row names of the days before it. */
export function summarizeDay(day: string, rows: Record<string, UsageRow>, seenBefore: ReadonlySet<string>): DayUse {
  const own = Object.entries(rows).filter(([key]) => key !== SHARED_ROW);
  const spent = own.map(([, row]) => row.nano).sort((a, b) => b - a);
  const all = Object.values(rows);
  return {
    day,
    accounts: own.length,
    alphaAccounts: own.filter(([, row]) => row.alpha === true).length,
    newAccounts: own.filter(([key]) => !seenBefore.has(key)).length,
    runs: all.reduce((sum, row) => sum + row.runs, 0),
    nano: all.reduce((sum, row) => sum + row.nano, 0),
    topNano: spent[0] ?? 0,
    top5Nano: spent.slice(0, 5).reduce((sum, n) => sum + n, 0),
    shared: SHARED_ROW in rows,
  };
}

/** The summary as of `now`. `env` carries the run-time settings, so the caps are the ones in force. */
export async function alphaSummary(env: Env, now: number): Promise<AlphaSummary> {
  const pool = await call<BudgetReply>(env.BUDGET, 'global', { op: 'read', now } satisfies BudgetOp);
  const counts = await call<InviteCounts>(env.INVITES, 'invites', { op: 'counts' } satisfies InviteOp);
  const usage: Record<string, UsageRow>[] = [];
  for (let i = 0; i < SUMMARY_DAYS + NEW_ACCOUNT_LOOKBACK_DAYS; i++) {
    usage.push(await call<Record<string, UsageRow>>(env.STATS, `usage:${dayOf(now - i * 86_400_000)}`, { op: 'readUsage' }));
  }
  const days: DayUse[] = [];
  for (let i = 0; i < SUMMARY_DAYS; i++) {
    const before = new Set(usage.slice(i + 1, i + 1 + NEW_ACCOUNT_LOOKBACK_DAYS).flatMap((rows) => Object.keys(rows)));
    days.push(summarizeDay(dayOf(now - i * 86_400_000), usage[i] ?? {}, before));
  }
  return {
    at: now,
    pool: {
      day: pool.day,
      capNano: usdToNano(env.DAILY_CAP_USD),
      guestCapNano: usdToNano(env.GUEST_DAILY_CAP_USD ?? '0'),
      spentNano: pool.spentNano,
      reservedNano: pool.reservedNano,
      guestSpentNano: pool.guestSpentNano,
      refused: pool.refused,
      guestRefused: pool.guestRefused,
      firstRefusedAt: pool.firstRefusedAt ?? null,
    },
    recording: Boolean(env.STATS_HASH_SECRET),
    alpha: {
      ends: env.ALPHA_ENDS ?? '',
      openSeats: Math.max(0, Math.floor(Number(env.ALPHA_OPEN_SEATS) || 0)),
      seatsTaken: counts.seatsTaken,
      codesClaimed: counts.codesClaimed,
      friendsAdmitted: counts.friendsAdmitted,
      mostFriendsByOne: counts.mostFriendsByOne,
    },
    days,
  };
}
