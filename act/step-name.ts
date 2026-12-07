/**
 * What a control's own name says about the step it takes, judged from words alone: the pay, buy, send and delete words, and
 * which parts of a name describe something instead of doing it.
 */

import { foreignStepKind } from './step-foreign.js';
import { normalizeName, readingsOf, splitClauses } from './step-readings.js';
import { BUY, DELETE, foldLookalikes, PAY, SEND, strongestKind, WALLET_BRANDS, WHOLE_IDIOM, type Kind } from './step-words.js';

export type StepKind = 'pay' | 'buy' | 'send' | 'delete';

/** A name as it is shown to a person: whitespace collapsed and every character kept. Matching reads normalizeName instead. */
export const clean = (s: string | undefined): string => (s ?? '').replace(/\s+/g, ' ').trim();

const ABOUT_WORDS = 'history|methods?|options|settings|preferences|polic(?:y|ies)|terms|help|faq|learn more|how to|status|tracking|plans|pricing|details|info(?:rmation)?';
/** A name about paying rather than a control that pays ("Payment details"): its name is not the step. */
const ABOUT = new RegExp(`\\b(${ABOUT_WORDS})\\b`, 'i');

const STEP_LEAD =
  'pay|buy|purchase|donate|top[\\s-]?up|order|re-?order|place|complete|confirm|submit|finish|process|authori[sz]e|make|bezahlen|zahlen|kaufen|bestellen|payer|payez|acheter|commander|pagar|pagare|comprar|acquista|acquistare|betalen|betaal|kopen|bestel';
/** A clause that opens with the step's own verb does it, whatever else it mentions: "Pay with saved card details". */
const LEADS_WITH_STEP = new RegExp(`^(${STEP_LEAD})\\b`, 'i');
/** The step word followed at once by a word for a record or a page is a noun phrase, not the step: "Purchase history". "Purchase plans" still buys. */
const NOUN_PHRASE = new RegExp(`^(${STEP_LEAD})\\s+(history|status|tracking|details|info(?:rmation)?|settings|preferences|polic(?:y|ies)|terms|help|faq)\\b`, 'i');

/** A clause that asks or names something instead of telling: "How do I pay?", "Ways to pay", the lone noun "Payment", "Paying for your order". */
const NOT_ACTION = /\?\s*$|^(how|what|why|when|where|which|who|can|ways?)\b|^(payments?|paying|buying|purchasing|ordering|sending|deleting)(\s+for\b|$)/i;

/** The words of a clause that take a step, or null when it only describes or asks. */
function actionOf(clause: string): string | null {
  if (NOT_ACTION.test(clause)) return null;
  if (!ABOUT.test(clause)) return clause;
  if (LEADS_WITH_STEP.test(clause) && !NOUN_PHRASE.test(clause)) return clause;
  // A step verb after the last about-word is still a step: "Agree to terms Pay €20".
  let last: RegExpMatchArray | undefined;
  for (const m of clause.matchAll(new RegExp(ABOUT.source, 'gi'))) last = m;
  const tail = clean(clause.slice((last?.index ?? 0) + (last?.[0].length ?? 0))).replace(/^to\s+/i, '');
  return LEADS_WITH_STEP.test(tail) ? tail : null;
}

/** A wallet's brand is a pay word only when nothing else pays: "Buy with PayPal" buys. */
const kindOfWords = (s: string, sendIn: string = s): StepKind | null =>
  PAY.test(s.replace(WALLET_BRANDS, ' ')) ? 'pay' : BUY.test(s) ? 'buy' : (SEND.test(sendIn) || SEND.test(s)) ? 'send' : PAY.test(s) ? 'pay' : null;

/** The step a name's Latin-script words say. Delete first: "Delete payment method" deletes. An unfolded reading is the name as the page wrote it. */
function latinKindOf(text: string, fold = true): StepKind | null {
  const n = fold ? foldLookalikes(text) : text;
  if (!n) return null;
  if (DELETE.test(n)) return 'delete';
  if (ABOUT.test(n)) {
    // Only the clauses that describe are set aside, so a pay or buy action anywhere else in the name still counts.
    const clauses = splitClauses(n);
    const doing = clauses.map(actionOf).filter((c): c is string => c !== null);
    if (doing.length < clauses.length) {
      // Also joined by "and", which the split took out of a phrase like "Approve and swap".
      return strongestKind(kindOfWords(doing.join(', '), n), kindOfWords(doing.join(' and '), n));
    }
  }
  return kindOfWords(n);
}

/**
 * Which step a control's own name says it takes, in any language, or null. Each normalised reading is read and the
 * strongest wins; a name they find nothing in is read once more as the page wrote it, so a normalising rule can add a
 * step but never hide one. Only a whole-name idiom ("Pay attention") sets a name aside.
 */
export function stepKindOfName(name: string | undefined): StepKind | null {
  const texts = readingsOf(name ?? '');
  if (texts.some((t) => WHOLE_IDIOM.test(foldLookalikes(t)))) return null;
  const normalised = [normalizeName(name ?? ''), normalizeName(name ?? '', ' ')];
  const found = normalised.flatMap((t) => (t ? [latinKindOf(t), foreignStepKind(t)] : [])).reduce<Kind | null>(strongestKind, null);
  return found ?? latinKindOf(texts[0] ?? '', false);
}
