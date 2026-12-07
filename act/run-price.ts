/**
 * What an Assistant run costs the person on each model, as the model picker and its confirmation word it. Estimates
 * only: what a run really spends is in addons/assistant/act/cost.ts, and the server's ledger is what charges it.
 */

import { ACT_MODEL_CHOICES } from './models.js';
import { RUN_SPEND_LIMIT_NANO } from './cost.js';

/**
 * What an ordinary run costs on each model, in dollars of model cost: the act bench's average on ordinary page tasks
 * (Fast mode, low effort). Only an estimate for the person: a long run costs more, up to the run's spend limit.
 */
export const TYPICAL_RUN_USD: Readonly<Record<string, number>> = {
  'claude-haiku-5-5': 0.0018,
  'claude-sonnet-5-5': 0.02,
  'claude-opus-5-5': 0.04,
};

/** Price over model cost when credits pay, matching the allowance server's CREDIT_MARKUP default. */
export const CREDIT_MARKUP = 3;

/** One credit pack's credits, for saying how many runs it buys. */
export const PACK_CREDITS = 2500;

/** Cents or dollars as the person reads a price: "under 1¢", "5¢", "$3". */
export function priceLabel(usd: number): string {
  if (usd < 0.01) return 'under 1¢';
  if (usd < 1) return `${Math.round(usd * 100)}¢`;
  return Number.isInteger(usd) ? `$${usd}` : `$${usd.toFixed(2)}`;
}

/**
 * What a run on `model` costs the person: an ordinary run and the most one run may spend, in dollars. On credits the
 * markup applies; on the person's own key it is Anthropic's price. Null for a model with no estimate.
 */
export function runPrice(model: string, onCredits: boolean): { typical: number; most: number } | null {
  const typical = TYPICAL_RUN_USD[model];
  const limit = RUN_SPEND_LIMIT_NANO[model];
  if (typical === undefined || limit === undefined) return null;
  const k = onCredits ? CREDIT_MARKUP : 1;
  return { typical: typical * k, most: (limit / 1e9) * k };
}

/** The picker's line for a model: "Sonnet 5.5 · about 5¢ a run". */
export function modelOptionLabel(choice: { id: string; label: string }, onCredits: boolean): string {
  const p = runPrice(choice.id, onCredits);
  if (!p) return choice.label;
  const typical = priceLabel(p.typical);
  return `${choice.label} · ${typical.startsWith('under') ? typical : `about ${typical}`} a run`;
}

/** Whether `model` costs more than the default, so the first switch to it is confirmed. */
export function isDearerModel(model: string): boolean {
  const base = TYPICAL_RUN_USD[ACT_MODEL_CHOICES[0]!.id] ?? 0;
  return (TYPICAL_RUN_USD[model] ?? 0) > base;
}

/** What the confirmation before the first switch to a dearer model says: one run, the most one run costs, one pack. */
export function dearerModelWarning(model: string, onCredits: boolean, dailyLimitCredits?: number): string {
  const choice = ACT_MODEL_CHOICES.find((c) => c.id === model);
  const p = runPrice(model, onCredits);
  const base = runPrice(ACT_MODEL_CHOICES[0]!.id, onCredits);
  if (!choice || !p || !base) return '';
  const times = Math.round(p.typical / base.typical);
  const pack = onCredits ? ` A $${PACK_CREDITS / 100} pack is about ${Math.round(PACK_CREDITS / 100 / p.typical).toLocaleString('en-US')} runs on it.` : '';
  let limit = '';
  if (onCredits && dailyLimitCredits !== undefined) {
    limit =
      dailyLimitCredits > 0
        ? ` Your daily limit stops credit spending at ${priceLabel(dailyLimitCredits / 100)} a day; change it under Credits.`
        : ' You have no daily limit on credit spending; you can set one under Credits.';
  }
  return `${choice.label} costs about ${priceLabel(p.typical)} a run, about ${times} times as much as ${ACT_MODEL_CHOICES[0]!.label}, and one long run can cost up to ${priceLabel(p.most)}.${pack}${limit}`;
}
