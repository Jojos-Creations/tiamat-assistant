/** Prices live with the app's (addons/assistant/act/cost.ts), so the server bills a turn exactly as the app counts it. */
import { PRICES } from '../../../act/cost.js';
export { costNano, PRICES } from '../../../act/cost.js';

/** The model a free turn runs on, and the one its stuck-turn retry runs on, when FREE_MODEL and FREE_FALLBACK_MODEL are unset. */
export const FUNDED_MODEL = 'claude-haiku-5-5';
export const FUNDED_FALLBACK_MODEL = 'claude-sonnet-5-5';

const priced = (m: string | undefined) => (m !== undefined && PRICES[m] !== undefined ? m : undefined);

/**
 * The free model and its stuck-turn retry from FREE_MODEL and FREE_FALLBACK_MODEL. An unknown model falls back to
 * Haiku; FREE_FALLBACK_MODEL "none" turns the retry off, and unset gives Sonnet only behind Haiku, so moving the free
 * model up never silently puts free runs on Opus.
 */
export function freeModels(model: string | undefined, fallback: string | undefined): { model: string; fallback?: string } {
  const base = priced(model?.trim()) ?? FUNDED_MODEL;
  const retry = fallback?.trim() === 'none' ? undefined : (priced(fallback?.trim()) ?? (base === FUNDED_MODEL ? FUNDED_FALLBACK_MODEL : undefined));
  return { model: base, ...(retry && retry !== base ? { fallback: retry } : {}) };
}

/** The model a stuck run is finished on when the person pays credits for it. */
export const RESCUE_MODEL = 'claude-sonnet-5-5';

/** A paid run that names no model runs on Sonnet; a stuck turn retries once on the next model up, Opus last. */
export const PAID_DEFAULT_MODEL = 'claude-sonnet-5-5';
export const PAID_FALLBACK_MODELS: Readonly<Record<string, string>> = {
  'claude-haiku-5-5': 'claude-sonnet-5-5',
  'claude-sonnet-5-5': 'claude-opus-5-5',
};

export function usdToNano(usd: string): number {
  const n = Number(usd);
  return Number.isFinite(n) && n > 0 ? Math.floor(n * 1e9) : 0;
}
