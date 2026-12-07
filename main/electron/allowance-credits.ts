/**
 * Paid Assistant use on the allowance server: the account's credits (one credit is one cent of price), its monthly
 * plan, and buying more through a Paddle checkout the server makes. No Electron import, so tests run it in Node.
 */

import { signedRequest, type SignedRequestOptions } from './allowance-client.js';
import { type PlanLevel, planLevelsOf } from './allowance-plan-levels.js';

export interface Credits {
  /** Credits left, bonus ones included; one credit is one cent. None of them expire. */
  credits: number;
  /** The part of `credits` that is free bonus credits: spent first, with no cash value. */
  bonusCredits: number;
  /** Plan renewal (ISO), absent with no plan; `planCanceled` once it won't; `haikuUntil`: unlimited Haiku ends; Lite from credits. */
  planRenews?: string;
  planCanceled?: boolean; /** The running level's credits a month (absent on Lite by card), and the levels on sale. */ planLevel?: number; planLevels?: PlanLevel[]; haikuUntil?: string; liteMonthCredits?: number; liteAutoRenew?: boolean; /** Lite, the plan or a pack promotion keeps ads off until then. */ adsOffUntil?: string; /** Checkout items on sale now. */ sells?: string[]; /** Own daily limit on credit spending (0: none), and what credits paid today. */ dailyLimitCredits?: number; spentTodayCredits?: number; /** While the reward ad is on: when this account may next roll its die (ISO, maybe past). */ rewardRollAt?: string; /** Every run is on Haiku and nothing is sold, except to sandbox test buyers (see `sells`). */ haikuOnly?: boolean;
}

export const NO_CREDITS: Credits = { credits: 0, bonusCredits: 0 };

const whole = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.floor(v) : 0);

/** The balance in a /v1/account or /v1/runs answer; missing fields read as none. */
export function creditsOf(json: Record<string, unknown>): Credits {
  const plan = json.plan as { renews?: unknown; canceled?: unknown } | undefined;
  return {
    credits: whole(json.credits),
    bonusCredits: whole(json.bonusCredits),
    ...(typeof plan?.renews === 'string' ? { planRenews: plan.renews, ...(plan.canceled === true ? { planCanceled: true } : {}) } : {}), ...planLevelsOf(json),
    ...(typeof json.haikuUntil === 'string' ? { haikuUntil: json.haikuUntil } : {}), ...(whole(json.liteMonthCredits) > 0 ? { liteMonthCredits: whole(json.liteMonthCredits) } : {}), ...(json.liteAutoRenew === true ? { liteAutoRenew: true } : {}), ...(typeof json.adsOffUntil === 'string' ? { adsOffUntil: json.adsOffUntil } : {}), ...(Array.isArray(json.sells) ? { sells: json.sells.filter((x): x is string => typeof x === 'string') } : {}),
    ...(typeof json.dailyLimitCredits === 'number' ? { dailyLimitCredits: whole(json.dailyLimitCredits) } : {}), ...(typeof json.spentTodayCredits === 'number' ? { spentTodayCredits: whole(json.spentTodayCredits) } : {}), ...(typeof json.rewardRollAt === 'string' && Number.isFinite(Date.parse(json.rewardRollAt)) ? { rewardRollAt: json.rewardRollAt } : {}), ...(json.haikuOnly === true ? { haikuOnly: true } : {}),
  };
}

/** What can be bought: one credit pack, 1 to 4 at a time, a monthly plan level, and Lite. Names match the server's PADDLE_CATALOG. */
export type BuyItem = 'pack' | `plan-${number}` | 'lite-quarter' | 'lite-year'; export const MAX_PACKS = 4;

const REFUSALS: Readonly<Record<string, string>> = {
  not_selling: 'Credits are not on sale yet.', unknown_item: 'That is not on sale right now.',
  already_on_plan: 'You already have a plan: the monthly plan or Lite.', same_level: 'You are already on that level.',
  change_failed: 'Your plan could not be changed, so nothing was charged. Check your card, then try again.',
  sign_in_required: 'Sign in first, then buy credits.', signed_out: 'Sign in again, then buy credits.',
};

/** The checkout page's address for `item`, or null when the server changed a running plan's level instead; throws a sentence a person can read when the server says no. */
export async function checkoutUrl(opts: SignedRequestOptions & { sessionToken: string }, item: BuyItem, quantity: number): Promise<string | null> {
  const { status, json } = await signedRequest(opts, 'POST', '/v1/checkout', { item, ...(item === 'pack' ? { quantity } : {}) }, 20_000);
  if (status === 200 && typeof json.url === 'string' && json.url.startsWith('https://')) return json.url;
  if (status === 200 && (json.changed === 'up' || json.changed === 'down')) return null;
  throw new Error(REFUSALS[typeof json.error === 'string' ? json.error : ''] ?? `The checkout could not be opened (${status}). Try again later.`);
}
