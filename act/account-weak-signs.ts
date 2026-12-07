/** Words an account page uses that a calculator's legend and results use too. Pure. */

/**
 * "Balance" over an amortization chart, "Mortgage Payoff Date". They stop the loosening of addons/assistant/act/private-loosen.ts on any
 * page except one that reads as a calculator (addons/assistant/act/calculator-page.ts); the strong signs (addons/assistant/act/account-signs.ts) never forgive.
 */
export const WEAK_ACCOUNT_SIGNS: readonly RegExp[] = [/\bbalances?\b/i, /\bpay ?off\b|\bpayoff\b/i];
