/**
 * What a person typed into a field on a page whose amounts are shown for the task (addons/assistant/act/private-loosen.ts): the
 * Assistant may read an amount they typed (a calculator's input), never an identifier. Everything else typed stays hidden.
 * Pure.
 *
 *  - not a number shape at all: hidden (a name, an email, a phone in brackets);
 *  - a hyphen or a space between digit groups ("123-45-6789", "4111 1111 1111 1111", "01-02-1990"), or eight or more
 *    digits: hidden (a social security, card, phone, account number or date);
 *  - a currency sign, a comma-grouped number, a decimal or a percent ("$300,000", "1,798.65", "6.5%"): readable;
 *  - a bare whole number ("300000" but also a ZIP, "95927"): readable only in a field whose own name says it is an amount.
 */

const NUMBER_SHAPE = /^[\s$€£¥₹\d.,%-]+$/;
const CURRENCY = /[$€£¥₹]/;
const GROUPED = /^\d{1,3}(?:,\d{3})+(?:\.\d+)?$/;
const DECIMAL_OR_PERCENT = /^(?:\d+\.\d+|\d+(?:\.\d+)?%)$/;
/** A field name that says a bare whole number typed there is a figure, not an identifier. */
const AMOUNT_FIELD = /\b(?:amount|price|payment|total|loan|rate|term|years?|months?|down|cost|fee|rent|income|salary|budget)\b/i;

/** Whether `text`, typed into the field named `fieldName`, may stay readable on a page whose rules are `amountsShown`. */
export function typedAmountMayShow(amountsShown: boolean | undefined, text: string, fieldName?: string): boolean {
  if (amountsShown !== true || !NUMBER_SHAPE.test(text)) return false;
  const t = text.trim();
  if (/\d[-\s]+\d/.test(t) || (t.match(/\d/g) ?? []).length >= 8) return false;
  if (CURRENCY.test(t) || GROUPED.test(t) || DECIMAL_OR_PERCENT.test(t)) return true;
  return /^\d+$/.test(t) && AMOUNT_FIELD.test(fieldName ?? '');
}
