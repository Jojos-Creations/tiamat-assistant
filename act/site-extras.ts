/** The posting card's words, and the press and hold some site cards ask for. */
import type { PauseAnswer } from './pay-step.js';
import type { PostAsk, SiteWords } from './site-step.js';

/** How long a risky yes is held down. Counted from when the card was sent, after the arm delay, and checked in the main process too. */
export const HOLD_MS = 1000;

/** True when answering `answer` on `ask` must be held down: the card says so, and a yes with the person's logins always is. */
export const needsHold = (ask: { hold?: boolean }, answer: PauseAnswer): boolean => answer === 'logins' || (ask.hold === true && (answer === 'continue' || answer === 'read'));

/** The card's words for a posting ask. */
export function wordPostAsk(ask: PostAsk): SiteWords {
  return {
    title: 'I stopped before posting',
    body: `The next step sends what I typed to ${ask.host}, where others may see it.`,
    lines: [],
    answers: [
      { answer: 'continue', label: 'Let it post' },
      { answer: 'mine', label: "I'll finish it myself" },
      { answer: 'stop', label: 'Stop the adventure' },
    ],
  };
}
