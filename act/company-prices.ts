/**
 * The models the Assistant may run on with another company's key, each with its price, best choice first. A model
 * with no row here is never picked and never run, so a run's spend limit always has a real price behind it. The
 * allowance server reads addons/assistant/act/cost.ts's PRICES only, so nothing here can become a funded model.
 *
 * Prices are USD per 1M tokens, read on 2026-11-26 from each company's own page:
 * developers.openai.com/api/docs/models, ai.google.dev/gemini-api/docs/pricing, console.groq.com/docs/models,
 * docs.x.ai/developers/pricing, openrouter.ai/api/v1/models, api-docs.deepseek.com/quick_start/pricing. Moonshot's
 * page draws its table in script, so its rows come from benchlm.ai/moonshot/api-pricing, which copies it. Where a
 * price varies (DeepSeek's peak hours) the higher one is used; a company that publishes no cached price is charged
 * the full input price for cached tokens.
 */

import type { AiCompany } from './ai-keys.js';
import type { LocalAiServer } from './local-ai.js';

/** A company whose key is billed; an AI server on this computer costs nothing and has no rows here. */
export type PricedCompany = Exclude<AiCompany, 'anthropic' | LocalAiServer>;

/** One model a company's key may run on. */
export interface CompanyModel {
  id: string;
  /** USD per 1M tokens. */
  input: number;
  cachedInput: number;
  output: number;
  /** Whether the model reads screenshots; without it the Assistant works from page text alone. */
  images: boolean;
}

const m = (id: string, input: number, cachedInput: number, output: number, images: boolean): CompanyModel => ({ id, input, cachedInput, output, images });

/** Per company, best choice first. Anthropic keys run on addons/assistant/act/claude.ts's own models and prices. */
export const COMPANY_MODELS: Readonly<Record<PricedCompany, readonly CompanyModel[]>> = {
  openai: [m('gpt-6-luna', 0.1, 0.01, 0.5, true), m('gpt-5-mini', 0.25, 0.025, 2, true), m('gpt-6.1-terra', 1, 0.05, 5, true)],
  gemini: [m('gemini-2.5-flash', 0.3, 0.03, 2.5, true), m('gemini-3.1-flash-lite', 0.25, 0.025, 1.5, true), m('gemini-3.5-flash', 1.5, 0.15, 9, true)],
  groq: [m('openai/gpt-oss-120b', 0.15, 0.15, 0.6, false), m('openai/gpt-oss-20b', 0.075, 0.075, 0.3, false)],
  xai: [m('grok-4.20-0309-non-reasoning', 1.25, 0.2, 2.5, false), m('grok-4.3', 1.25, 0.2, 2.5, false)],
  // OpenRouter's key check returns no model list, so its first row is the one used.
  openrouter: [m('openai/gpt-6-luna', 0.1, 0.01, 0.5, true)],
  deepseek: [m('deepseek-flash', 0.3, 0.006, 1.2, false), m('deepseek-v4-pro', 1.32, 0.044, 3.96, false)],
  moonshot: [m('kimi-k2.6', 0.95, 0.16, 4, false), m('kimi-k3.1-pro', 2, 0.2, 10, false)],
};

const BY_ID = new Map(Object.values(COMPANY_MODELS).flatMap((rows) => rows.map((row) => [row.id, row] as const)));

/** The priced row for `id`, or undefined when the Assistant must not run on it. */
export function pricedModel(id: string): CompanyModel | undefined {
  return BY_ID.get(id);
}

/**
 * The first priced model the key's own list offers. A company whose check returns no list (OpenRouter) gets its first
 * row; one whose list holds none of its rows gets null, and the key is not saved.
 */
export function pickPricedModel(company: PricedCompany, offered: readonly string[] | null): string | null {
  const rows = COMPANY_MODELS[company];
  if (offered === null) return rows[0]?.id ?? null;
  return rows.find((row) => offered.includes(row.id))?.id ?? null;
}

/** What a turn on `id` cost in nanodollars, or null for a model with no price. Cache writes are charged at 1.25x input. */
export function companyCostNano(id: string, t: { inputTokens: number; outputTokens: number; cacheWriteTokens?: number; cacheReadTokens?: number }): number | null {
  const p = BY_ID.get(id);
  if (!p) return null;
  const perToken = (usdPerMillion: number) => usdPerMillion * 1000;
  return Math.ceil(
    t.inputTokens * perToken(p.input) +
      t.outputTokens * perToken(p.output) +
      (t.cacheReadTokens ?? 0) * perToken(p.cachedInput) +
      (t.cacheWriteTokens ?? 0) * perToken(p.input) * 1.25,
  );
}

/**
 * The most one run on `id` may spend: 100,000 output tokens' worth, the same rule that gives Claude's models their
 * limits in addons/assistant/act/cost.ts. Zero for a model with no price, so such a run stops before its first turn.
 */
export function companyRunLimitNano(id: string): number {
  const p = BY_ID.get(id);
  return p ? p.output * 1000 * 100_000 : 0;
}
