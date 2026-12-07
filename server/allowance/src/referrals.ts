/**
 * Referrals: each signed-in account has an invite code. A new account that enters one and then finishes
 * REFERRAL_AFTER_ADVENTURES adventures gives both accounts REFERRAL_RUNS free adventures. The friend's side is checked
 * on its own ledger, and the inviter's side on the inviter's, so neither ledger reads the other's state.
 */

import type { BillingState } from './billing.js';
import { randomBelow } from './random.js';

/** Free adventures each side gets, at most; a reward is a fixed number of runs so its cost cannot grow with use. */
export const REFERRAL_RUNS_MAX = 500;

/** Finished adventures the new account needs before either side is rewarded; a sign-up alone earns nothing. */
export const REFERRAL_AFTER_ADVENTURES = 3;
/** Rewards one inviter can earn in any 365 days, so one person cannot farm runs from made-up friends. */
export const REFERRAL_YEAR_CAP = 12;
/** How long after the account was made a friend's code is still taken: the reward is for bringing in new people. */
export const REFERRAL_NEW_ACCOUNT_MS = 14 * 86_400_000;
const YEAR_MS = 365 * 86_400_000;

export interface ReferralState extends BillingState {
  /** Free adventures left; a reward adds to them. */
  adventures?: number;
  /** When this ledger was made; absent on ledgers older than referrals, which are never new. */
  createdAt?: number;
  /** This account's own invite code, shown in Settings. */
  referralCode?: string;
  /** The inviter whose code this account entered; one per account, ever. */
  referredBy?: string;
  /** Finished adventures since the code was entered, until the reward is paid. */
  referralRuns?: number;
  referralPaid?: boolean;
  /** Rewards this account earned as an inviter in the last year, by the friend that earned each. */
  referralRewards?: { from: string; at: number }[];
}

const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

/** A fresh invite code, like `TB-7KQM-X2PD`, with no letters that read as digits. */
export function makeReferralCode(): string {
  const chars = Array.from({ length: 8 }, () => ALPHABET[randomBelow(ALPHABET.length)]).join('');
  return `TB-${chars.slice(0, 4)}-${chars.slice(4)}`;
}

/** REFERRAL_RUNS as a count; unset or 0 turns referrals off. */
export const referralRuns = (raw: string | undefined) => Math.min(REFERRAL_RUNS_MAX, Math.max(0, Math.floor(Number(raw) || 0)));

function giftRuns(s: ReferralState, runs: number): void {
  s.adventures = (s.adventures ?? 0) + runs;
}

/** Records that this account entered `referrerId`'s code; returns why it cannot, or undefined when it did. */
export function acceptReferral(s: ReferralState, referrerId: string, now: number): 'referral_used' | 'referral_not_new' | undefined {
  if (s.referredBy !== undefined) return 'referral_used';
  if (s.createdAt === undefined || now - s.createdAt > REFERRAL_NEW_ACCOUNT_MS) return 'referral_not_new';
  s.referredBy = referrerId;
  s.referralRuns = 0;
  return undefined;
}

/**
 * Counts one finished adventure toward a pending referral. When it is the last one needed and referrals are on, gives
 * this account its runs and returns the inviter to reward; while referrals are off the count waits.
 */
export function countReferralRun(s: ReferralState, runs: number): string | undefined {
  if (s.referredBy === undefined || s.referralPaid) return undefined;
  s.referralRuns = Math.min(REFERRAL_AFTER_ADVENTURES, (s.referralRuns ?? 0) + 1);
  if (s.referralRuns < REFERRAL_AFTER_ADVENTURES || runs <= 0) return undefined;
  s.referralPaid = true;
  giftRuns(s, runs);
  return s.referredBy;
}

/** Rewards in the last year, which REFERRAL_YEAR_CAP counts against. */
export const rewardsThisYear = (s: ReferralState, now: number) => (s.referralRewards ?? []).filter((r) => now - r.at < YEAR_MS).length;

/** Gives the inviter its runs for the friend `from`, once per friend and within the yearly cap; returns whether it did. */
export function rewardReferrer(s: ReferralState, from: string, runs: number, now: number): boolean {
  const recent = (s.referralRewards ?? []).filter((r) => now - r.at < YEAR_MS);
  if (recent.some((r) => r.from === from) || recent.length >= REFERRAL_YEAR_CAP || runs <= 0) return false;
  s.referralRewards = [...recent, { from, at: now }];
  giftRuns(s, runs);
  return true;
}
