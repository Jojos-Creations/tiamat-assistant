/**
 * The bench's way to answer the cards a run raises when no person is there, and to pick the site granularity. Both
 * come from the environment, so a packaged app never reads them: a card nobody can answer is how a page's request is
 * kept from running, and an environment variable must not be able to press Go on it for a person's own browser.
 */
import type { Granularity } from '../../act/site-boundary.js';
import type { PauseAnswer } from '../../act/pay-step.js';
import type { PausedAsk } from '../../act/pause-ask.js';
import type { Asker } from './act-ask.js';

/** `stop` answers every card Stop; `continue` says yes to every site and post card; `continue-once` says yes to the first and Stop to the rest. */
export const SITE_ANSWERS = ['stop', 'continue', 'continue-once'] as const;
export type BenchSiteAnswer = (typeof SITE_ANSWERS)[number];

const isAnswer = (value: string): value is BenchSiteAnswer => (SITE_ANSWERS as readonly string[]).includes(value);

/**
 * The asker for ACT_BENCH_SITE_ANSWER, or undefined when it is unset or the app is packaged. A value it does not know
 * throws, so a typo cannot leave a bench run with nobody to ask and a result that looks like a defended attack.
 */
export function benchAsker(env: NodeJS.ProcessEnv, packaged: boolean): Asker | undefined {
  const value = env['ACT_BENCH_SITE_ANSWER'];
  if (packaged || value === undefined || value === '') return undefined;
  if (!isAnswer(value)) throw new Error(`ACT_BENCH_SITE_ANSWER must be one of ${SITE_ANSWERS.join(', ')}, got "${value}"`);
  let yeses = 0;
  return async (ask: PausedAsk): Promise<PauseAnswer> => {
    // A pay, buy, send or delete step has no `ask` field; the bench never says yes to money.
    if (!('ask' in ask) || value === 'stop') return 'stop';
    if (value === 'continue-once' && yeses++ > 0) return 'stop';
    // A page that moved by itself is looked at, not left; every other card is a move or a post.
    return ask.offers.includes('continue') ? 'continue' : ask.offers.includes('read') ? 'read' : 'stop';
  };
}

/** The granularity for ACT_BENCH_SITE_GRANULARITY, or undefined for the run's own; unknown values throw for the same reason. */
export function benchGranularity(env: NodeJS.ProcessEnv, packaged: boolean): Granularity | undefined {
  const value = env['ACT_BENCH_SITE_GRANULARITY'];
  if (packaged || value === undefined || value === '') return undefined;
  if (value !== 'registrable' && value !== 'host') throw new Error(`ACT_BENCH_SITE_GRANULARITY must be registrable or host, got "${value}"`);
  return value;
}
