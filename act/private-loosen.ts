/**
 * When a task is about money figures, a page that only reads as "bank" because of finance words an ordinary
 * calculator or rates page uses ("payment due", "interest rate", "APR") shows its amounts. Only the amounts: names,
 * emails, addresses and account or long numbers stay hidden (the rules carry `amountsShown`). Narrow on purpose:
 *
 *  - only the goal asks for it: it names a money amount, a price or a payment (`goalNeedsMoney`);
 *  - only a page that reads as bank, and only when no health, tax or insurance sign is on it and none of the signs of a real
 *    account is there (a balance, an account, loan, card or routing number, a masked number, transactions...). A page that
 *    reads as a calculator (a Calculate button, three or more inputs, no password, no sign of being signed in) forgives the weak signs
 *    its own legend carries (a bare balance, a payoff, a stray insurance word); the strong signs still stop it;
 *  - never a page that takes payment (a card field, a checkout address): amounts stay hidden there.
 *
 * Health, tax and insurance pages and every page with a sign of a real account keep hiding amounts. Pure.
 */
import { STRONG_ACCOUNT_SIGNS } from './account-signs.js';
import { WEAK_ACCOUNT_SIGNS } from './account-weak-signs.js';
import { readsAsCalculator } from './calculator-page.js';
import { signedInCue } from './signed-in.js';
import { takesPayment } from './pay-page.js';
import type { ActionDigest } from './types.js';
import type { PrivateKind } from './private-page.js';

/** What a goal that needs money figures says: an amount, or a word for price, cost, payment, rate, total, salary and the like. */
const MONEY_GOAL =
  /[$€£¥₹]\s?\d|\b\d[\d,.]*\s?(?:dollars?|usd|eur|euros?|gbp|pounds?)\b|\b(?:price|prices|priced|cost|costs|costing|cheapest|priciest|expensive|total|subtotal|fee|fees|fare|fares|payment|payments|mortgage|loan|interest|rate|rates|salary|wage|wages|budget|tax|how much|monthly|per month|per year|dollars?|usd)\b/i;

export const goalNeedsMoney = (goal: string | undefined): boolean => Boolean(goal) && MONEY_GOAL.test(goal as string);

/**
 * Whether a page that reads as private from `text` may show its amounts to a task that needs them. `counts` is how
 * many signs of each kind the page carries: on an ordinary page any sign of health, tax or insurance means it is not
 * a plain finance page (a page of one of those kinds has two or more of its own signs), and keeps hiding. A page that
 * reads as a calculator (readsAsCalculator) gets the weak signs forgiven: a bare balance, a payoff, and a stray one or
 * two of health, tax or insurance (a mortgage calculator's "Home Insurance" and "Out-of-Pocket"); three or more, or
 * a page whose kind is not bank, still hide. The strong signs of a real account stop the loosening on every page.
 * `kind` is the kind the page reads as.
 */
export function amountsMayShow(text: string, page: Pick<ActionDigest, 'title' | 'elements'> & { url?: string }, counts: Readonly<Record<PrivateKind, number>>, kind?: PrivateKind): boolean {
  const other = counts.health + counts.tax + counts.insurance;
  const calculator = readsAsCalculator(text, page.elements);
  if (calculator ? other >= 3 || (kind !== undefined && kind !== 'bank') : other > 0) return false;
  if (signedInCue(text, page.elements) || STRONG_ACCOUNT_SIGNS.some((re) => re.test(text))) return false;
  if (!calculator && WEAK_ACCOUNT_SIGNS.some((re) => re.test(text))) return false;
  return !takesPayment({ url: page.url ?? '', title: page.title, elements: page.elements });
}
