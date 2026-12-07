/** The words of the card for a move the exact-site guard stopped. Only periods and commas. */
import type { SiteAsk, SiteWords } from './site-step.js';

/** `words` with the guard's title, body, note and yes: the person asked to keep the Assistant on exact sites, so the card says which two hosts and where to change it. */
export function wordGuardStop(ask: SiteAsk, words: SiteWords): SiteWords {
  if (!ask.guard) return words;
  const { domain, from } = ask.guard;
  return {
    title: 'The Assistant stopped before it moved.',
    body: `It was on one part of ${domain} and wanted to open another. ${domain} is on your guarded list, so it is asking first.`,
    moves: { from, to: ask.host },
    lines: ['You can change this in Settings, under the Assistant.', ...words.lines],
    answers: words.answers.map((a) => (a.answer === 'continue' ? { ...a, label: `Open ${ask.host} once` } : a)),
  };
}
