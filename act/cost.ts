/**
 * What an Assistant turn costs on Anthropic's API, and how much one run may spend. Shared by the app (which stops a
 * run at its limit and says so first) and the allowance server (which refuses a funded turn past a looser limit).
 */

/** The token counts of one finished call (addons/assistant/act/claude.ts's ClaudeCallStats has the same fields). */
export interface TurnTokens {
  inputTokens: number;
  outputTokens: number;
  cacheWriteTokens?: number;
  cacheReadTokens?: number;
}

/**
 * Prices in nanodollars per token, from https://platform.claude.com/docs/en/about-claude/pricing (2026-10-30).
 * Haiku 5.5 costs five times as much above 100k prompt tokens; the server's request limits keep prompts far below that.
 */
export const PRICES: Readonly<Record<string, { input: number; output: number }>> = {
  'claude-haiku-5-5': { input: 100, output: 500 },
  'claude-sonnet-5-5': { input: 2_000, output: 10_000 },
  'claude-opus-5-5': { input: 4_000, output: 20_000 },
};

/** What a turn costs: `inputTokens` is the uncached part of the prompt; cache writes cost 1.25x the input price, cache reads 0.1x. */
export function costNano(model: string, inputTokens: number, outputTokens: number, cacheWriteTokens = 0, cacheReadTokens = 0): number {
  const p = PRICES[model];
  if (!p) throw new Error(`no price for ${model}`);
  return inputTokens * p.input + outputTokens * p.output + Math.ceil(cacheWriteTokens * p.input * 1.25 + cacheReadTokens * p.input * 0.1);
}

/** A finished call's cost from its stats, or 0 for a model with no price (an older ANTHROPIC_MODEL a person set). */
export function statsCostNano(model: string, s: TurnTokens): number {
  if (!PRICES[model]) return 0;
  return costNano(model, s.inputTokens, s.outputTokens, s.cacheWriteTokens ?? 0, s.cacheReadTokens ?? 0);
}

/**
 * The most one run may spend, by the model it runs on. An ordinary run costs a small part of this; a run on a page so
 * long that every turn is large reaches it in a few dozen turns. Haiku's covers its one stronger retry on Sonnet.
 */
export const RUN_SPEND_LIMIT_NANO: Readonly<Record<string, number>> = {
  'claude-haiku-5-5': 50_000_000,
  'claude-sonnet-5-5': 1_000_000_000,
  'claude-opus-5-5': 2_000_000_000,
};

/** The run's limit on `model`; a model with no price gets none. */
export function runSpendLimitNano(model: string): number {
  return RUN_SPEND_LIMIT_NANO[model] ?? Number.POSITIVE_INFINITY;
}

/** The share of the limit at which the person is told the run is close to it. */
export const RUN_SPEND_WARN_SHARE = 0.75;

/** The server refuses a funded turn only past this many times the app's limit, so the app's own stop and message come first. */
export const SERVER_RUN_LIMIT_FACTOR = 1.5;
