/**
 * The two signals the pause reads beside a control's own name (addons/assistant/act/pay-step.ts): the step a control's other labels
 * name, and whether an address is a checkout. Pure, so they are tested without a browser.
 */

import { clean, stepKindOfName, type StepKind } from './step-name.js';

/** A paragraph is not a control's label, so a longer word is never a step. */
const LABEL_LIMIT = 80;

/** The first of a control's other words that names a step, or null. */
export function labelStep(words: readonly string[] | undefined): { kind: StepKind; word: string } | null {
  for (const w of words ?? []) {
    const word = clean(w);
    if (word.length > LABEL_LIMIT) continue;
    const kind = stepKindOfName(word);
    if (kind) return { kind, word };
  }
  return null;
}

const CHECKOUT_SEGMENTS: ReadonlySet<string> = new Set(['checkout', 'pay', 'payment', 'payments']);

/**
 * Whether an address is a checkout by its path. Whole segments only, so "/payday" and "/payments-faq" are not one; a
 * "review" step counts only after "order", since "/review" alone is any shop's page.
 */
export function checkoutAddress(url: string | undefined): boolean {
  let path: string;
  try {
    path = new URL(url ?? '').pathname;
  } catch {
    return false;
  }
  const segments = path.toLowerCase().split('/').filter(Boolean);
  return segments.some((s, i) => CHECKOUT_SEGMENTS.has(s) || (s === 'order' && segments[i + 1] === 'review'));
}
