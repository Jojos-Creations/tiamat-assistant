import { companyCostNano, companyRunLimitNano, pricedModel } from '../../act/company-prices.js';
import { RUN_SPEND_WARN_SHARE, runSpendLimitNano, statsCostNano, type TurnTokens } from '../../act/cost.js';
import { devEnv } from '../../act/dev-env.js';

export const SPEND_WARNING = 'This adventure has used most of what one adventure may spend. It will stop before going over unless it finishes first.';
export const SPEND_STOP = 'Stopped before going over what one adventure may spend. Try a narrower goal, or start from the page that has the answer.';

/** One run's spend so far, counted from each call's own token counts. Each stats object is counted once. */
export class RunSpend {
  private spent = 0;
  private last = 0;
  private counted: object | null = null;
  private warned = false;

  constructor(private readonly limitFor: (model: string) => number = limitNano) {}

  /** Counts the call `stats` describes, made on `model`; a repeat of the last stats (a call that failed before answering) adds nothing. */
  add(model: string | undefined, stats: (TurnTokens & object) | null | undefined): void {
    if (!model || !stats || stats === this.counted) return;
    this.counted = stats;
    this.last = companyCostNano(model, stats) ?? statsCostNano(model, stats);
    this.spent += this.last;
  }

  /** Whether one more turn as large as the last would take the run past its limit on `model`. */
  wouldExceed(model: string | undefined): boolean {
    return model !== undefined && this.spent + this.last > this.limitFor(model);
  }

  /** True once, the first time the run has spent RUN_SPEND_WARN_SHARE of its limit. */
  warnNow(model: string | undefined): boolean {
    if (this.warned || model === undefined || this.spent < this.limitFor(model) * RUN_SPEND_WARN_SHARE) return false;
    this.warned = true;
    return true;
  }

  get spentNano(): number { return this.spent; }
}

/** tools/act-bench sets ACT_RUN_LIMIT_USD to try another limit; a packaged app always uses act/cost.ts's. */
function limitNano(model: string): number {
  const override = Number(devEnv('ACT_RUN_LIMIT_USD'));
  if (Number.isFinite(override) && override > 0) return Math.round(override * 1e9);
  return pricedModel(model) ? companyRunLimitNano(model) : runSpendLimitNano(model);
}
