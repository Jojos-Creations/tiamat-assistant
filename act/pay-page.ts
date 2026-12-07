/**
 * What a page and its form say about money, for the pause before paying (addons/assistant/act/pay-step.ts): which step an address
 * takes by being opened, whether a page takes payment or a form sends money, and whether a "Submit order" is an
 * ordinary form's. Pure, so it is tested without a browser.
 */

import type { StepKind } from './step-name.js';

export const tokens = (text: string): string[] => text.toLowerCase().split(/[^a-z]+/).filter(Boolean);
const ADDRESS_DELETE: ReadonlySet<string> = new Set(['delete', 'remove', 'destroy', 'erase']);
export const ADDRESS_MONEY: ReadonlySet<string> = new Set(['pay', 'payment', 'purchase', 'buy', 'order', 'checkout', 'booking', 'donate']);
const ADDRESS_DOES: ReadonlySet<string> = new Set(['confirm', 'complete', 'submit', 'place', 'process', 'execute', 'finish', 'do']);

/**
 * Which step an address takes just by being opened, or null: one whose path says delete, or says both a money word
 * and a word for carrying it out ("/order/confirm"). Most sites take such a step only from a button, so this is
 * narrow on purpose: a path that merely says "buy" is a shop's page.
 */
export function stepKindOfAddress(url: string | undefined): StepKind | null {
  let path: string;
  try {
    const u = new URL(url ?? '');
    path = `${u.pathname} ${u.search}`;
  } catch {
    return null;
  }
  const words = tokens(path);
  if (words.some((w) => ADDRESS_DELETE.has(w))) return 'delete';
  if (words.some((w) => ADDRESS_MONEY.has(w)) && words.some((w) => ADDRESS_DOES.has(w))) return 'pay';
  return null;
}

const CARD_FIELD = /\b(card number|card no|card details|number on card|^(?:routing|account)\s*:?\s*$|credit card|debit card|card ?holder|cvv|cvc|security code|expir\w*|name on card|iban|kartennummer|numéro de carte|número de tarjeta|numero di carta)\b/i;
export const PAY_PAGE = new Set(['checkout', 'payment', 'pay', 'billing', 'purchase', 'kasse', 'bezahlen', 'paiement', 'pago', 'pagamento', 'afrekenen']);

/** Whether the page is one that takes payment: it asks for a card, or its title or address says checkout or payment. */
export function takesPayment(page: { url: string; title: string; elements: readonly { name: string }[] }): boolean {
  if (page.elements.some((e) => CARD_FIELD.test(e.name))) return true;
  let path = '';
  try {
    path = new URL(page.url).pathname;
  } catch {
    // An address that does not parse says nothing either way.
  }
  return tokens(`${path} ${page.title}`).some((w) => PAY_PAGE.has(w));
}

/** Whether a form's address says it takes money ("/checkout/pay"), for a submit whose button has no name to judge. */
export function sendsMoney(formAction: string | undefined): boolean {
  let path = '';
  try {
    path = new URL(formAction ?? '').pathname;
  } catch {
    return false;
  }
  return tokens(path).some((w) => PAY_PAGE.has(w) || ADDRESS_MONEY.has(w));
}
