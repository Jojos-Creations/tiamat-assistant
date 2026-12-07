/** Signs of a person's own account, for addons/assistant/act/private-loosen.ts. Pure. */

/**
 * Signs of a person's own account: any one keeps a bank page's amounts hidden whatever the goal says. A masked
 * number, a loan, card or account number, transactions, statements and the like are all a person's own, and on a
 * calculator page (addons/assistant/act/private-loosen.ts) they still stop the loosening.
 */
export const STRONG_ACCOUNT_SIGNS: readonly RegExp[] = [
  /\b(routing|account|loan|card|member|policy|reference) (number|no\b|#)/i,
  /[•*·●∙]{2,}\s?\d{2,}|\b[xX]{2,}\s?\d{3,}|\.{3}\s?\d{4}\b|\b(?:ending|last\s+(?:4|four))(?:\s+(?:in|digits))?\s*:?\s*\d{2,}/i,
  /\b(recent|pending|posted) transactions?\b/i,
  /\bstatements?\b/i,
  /\bdirect deposit\b/i,
  /\boverdraft\b/i,
  /\b(checking|savings|money market) accounts?\b/i,
  /\b(credit limit|available credit)\b/i,
  /\bminimum payment\b/i,
  /\bbill ?pay\b/i,
  /\bzelle\b/i,
  /\bwire transfer\b/i,
  /\b(make a transfer|transfer funds|transfer money)\b/i,
  /\bwithdrawals?\b/i,
];
