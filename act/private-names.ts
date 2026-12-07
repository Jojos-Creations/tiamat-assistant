/**
 * The names on a private page (addons/assistant/act/private-page.ts), found by what labels them: a greeting, "Account holder",
 * "Payee", "Patient" and so on. A name nothing labels is not found. Pure, so it is tested without a browser.
 */

/** Words that introduce a person's name. Matched case-insensitively; the name after must be capitalised, except after a greeting. */
const NAME_LABEL = new RegExp(
  '\\b(?:name on card|hi|hello|hey|welcome(?: back)?|good (?:morning|afternoon|evening)|dear|' +
    '(?:full |legal |first |last |member |patient |payee |account |card ?holder )?name|account (?:holder|owner)|(?:primary|joint) (?:owner|holder)|owner|' +
    'card ?member|customer|(?:co-?)?borrower|applicant|taxpayer|insured drivers?|member|patient|payee|recipient|' +
    'beneficiary|card ?holder|signed in as|logged in as|' +
    '(?:pay|paid|payment|transfer|transferred|sent|send|zelle) to|(?:received|deposit|zelle|payment) from|dr\\.?|doctor|provider|physician|prescriber|guarantor|insured|policy ?holder|subscriber|employee|spouse|dependent)' +
    '[ \\t]*[:,]?[ \\t\\u00a0]+',
  'gi',
);
/** `Sam`, `O'Neil`, `McDonald`, or a name in capitals, `SAM`. */
const NAME_WORD = "\\p{Lu}(?:['’]\\p{Lu})?\\p{Ll}[\\p{L}'’-]*|\\p{Lu}(?:['’-]?\\p{Lu})+";
/** Up to four name words, spaced, or as `Last, First`. */
const NAME_AT = new RegExp(`(?:${NAME_WORD}|\\p{Lu}\\.)(?:,?[ \\u00a0]+(?:${NAME_WORD}|\\p{Lu}\\.)){0,3}`, 'yu');
const GREETING = /^(?:hi|hello|hey|welcome(?: back)?|good (?:morning|afternoon|evening)|dear)\b/i;
/** After a greeting, a name may be typed in lower case (`Hi sam`); a second word only where the greeting ends (`Hello sam rivera.`). */
const LOWER_NAME_AT = /\p{Ll}[\p{Ll}'’-]{2,}(?: \p{Ll}[\p{Ll}'’-]{2,}(?=[.,!?:;)\n]|$))?/yu;
const NOT_LOWER_NAMES = new Set('to the your our and for all new back there again everyone guest you friend friends team welcome how valued customer customers member members user folks policyholder patient patients look neighbor sir madam'.split(' '));
/** Capitalised words that follow those labels on these pages without being anyone's name. */
const NOT_NAMES = new Set(
  (
    'Account Accounts Checking Savings Credit Card Cards Debit Bank Online Mobile Home Your My The This That Our All New ' +
    'Payment Payments Transfer Transfers Bill Bills Pay Statement Statements Balance Available Current Pending Profile ' +
    'Settings Sign Log Out In Menu Help Support Visa Mastercard Amex Discover External Internal Loan Loans Mortgage Auto ' +
    'Brokerage Investment Retirement Health Plan Plans Member Members Patient Patients Doctor Name Details Summary Overview ' +
    'Information Info Center Portal There Again Back Everyone Guest User Customer Team Today Yesterday Tomorrow Monday ' +
    'Tuesday Wednesday Thursday Friday Saturday Sunday January February March April May June July August September ' +
    'October November December Recipient Recipients Payee Payees Someone Contacts Contact Add Edit View Manage Search ' +
    'Select Choose Enter Message Messages Portal Records Results Claims Policy Policies Coverage Benefits Insurance ' +
    'Tax Taxes Return Returns Refund Not Yes No Me Us You Here Now Next Previous Dr Mr Mrs Ms Mx Miss Prof Sir Madam ' +
    'Services Service Directory Login Dashboard Resources Tools Options Preferences Documents Forms Inbox Activity ' +
    'History Rewards Offers Alerts Notifications Security Privacy Terms Agreement Number Id Status Access Area ' +
    'Welcome Hi Hello Hey Dear Find Care Benefit Atm Faq Faqs Network Financing Visits Visit Handbook Fdic'
  ).split(' '),
);

/** The name starting at `at` in `text`, less any words that are not names, or null. */
function nameAt(text: string, at: number): string | null {
  NAME_AT.lastIndex = at;
  const words = NAME_AT.exec(text)?.[0].split(/,?[  ]+/);
  if (!words) return null;
  const kept: string[] = [];
  for (const w of words) {
    const bare = w.replace(/\.$/, '');
    if (NOT_NAMES.has(bare.charAt(0) + bare.slice(1).toLowerCase())) break;
    kept.push(w);
  }
  while (kept.length && /^\p{Lu}\.$/u.test(kept[kept.length - 1]!)) kept.pop();
  if (!kept.length || (kept.length === 1 && kept[0]!.length < 2)) return null;
  return kept.join(' ');
}

/** A lower-case first name at `at`, or null. */
function lowerNameAt(text: string, at: number): string | null {
  LOWER_NAME_AT.lastIndex = at;
  const words = LOWER_NAME_AT.exec(text)?.[0].split(' ') ?? [];
  const cut = words.findIndex((w) => NOT_LOWER_NAMES.has(w));
  return words.slice(0, cut === -1 ? undefined : cut).join(' ') || null;
}

/** Every name a label introduces in `text`, with its single words of three letters or more, so "Sam" alone is caught too. */
export function namesIn(text: string): string[] {
  const found = new Set<string>();
  NAME_LABEL.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = NAME_LABEL.exec(text))) {
    const at = m.index + m[0].length;
    const name = nameAt(text, at) ?? (GREETING.test(m[0]) ? lowerNameAt(text, at) : null);
    if (!name) continue;
    found.add(name);
    for (const w of name.split(' ')) if (w.length >= 3 && !w.endsWith('.')) found.add(w);
  }
  return [...found];
}
