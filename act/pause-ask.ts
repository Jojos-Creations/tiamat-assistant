import type { PauseAnswer, StepAsk } from './pay-step.js';
import type { PostAsk, SiteAsk } from './site-step.js';

export type { PauseAnswer };

/** A pay, buy, send or delete step (no `ask` field), a move to another site, or a post. */
export type PausedAsk = StepAsk | SiteAsk | PostAsk;

export const isSiteAsk = (ask: PausedAsk): ask is SiteAsk => 'ask' in ask && ask.ask === 'site';
export const isPostAsk = (ask: PausedAsk): ask is PostAsk => 'ask' in ask && ask.ask === 'post';
