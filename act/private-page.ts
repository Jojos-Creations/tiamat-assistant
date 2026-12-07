/**
 * Private pages: a page that reads like banking, health, tax or insurance has its amounts, names, account numbers,
 * addresses, birthdays and contact details hidden from the Assistant, in the text it reads and in the pictures it looks
 * at. The person's own view of the page is never touched.
 *
 * A page is judged private from its own words only (two different signs of one kind), never from which site it is on,
 * so a bank nobody listed is caught the same as a famous one. Names are found by what labels them ("Hi", "Account
 * holder", "Payee", "Patient" and so on), and once found are hidden wherever else they appear on the page; a name
 * nothing labels can still get through. Pure, so it is tested without a browser.
 */

import { DIGITS_PATTERN, EMAIL_PATTERN } from './pii-patterns.js';
import { namesIn } from './private-names.js';
import { amountsMayShow } from './private-loosen.js';
import { withholdSecrets } from './secrets.js';
import type { ActionDigest, DigestElement } from './types.js';

export { namesIn };

export type PrivateKind = 'bank' | 'health' | 'tax' | 'insurance';

/** What the person's side is told about the page a step read: its kind, and whether the person showed it for this task. */
export interface PrivateMark {
  kind: PrivateKind;
  shown: boolean;
  /** The title as the model read it, while hidden: what a later task is told, since the real one may hold a name. */
  title?: string;
}

/** How each kind is named to the person and to the model. */
export const PRIVATE_KIND_LABEL: Record<PrivateKind, string> = {
  bank: 'bank',
  health: 'health',
  tax: 'tax or pay',
  insurance: 'insurance',
};

/** Words that mark a page of each kind. Two different ones are needed, so a shop saying "pay with your bank account" is not a bank page. */
const SIGNS: Record<PrivateKind, readonly RegExp[]> = {
  bank: [
    /\b(available|current|account|ledger|statement|outstanding) balance\b/i,
    /\brouting (number|no)\b/i,
    /\baccount (number|no)\b/i,
    /\b(recent|pending|posted) transactions?\b/i,
    /\bstatements?\b/i,
    /\bdirect deposit\b/i,
    /\boverdraft\b/i,
    /\b(checking|savings|money market) accounts?\b/i,
    /\b(credit limit|available credit)\b/i,
    /\bminimum payment\b/i,
    /\bpayment due\b/i,
    /\bbill ?pay\b/i,
    /\bzelle\b/i,
    /\bwire transfer\b/i,
    /\b(make a transfer|transfer funds|transfer money)\b/i,
    /\binterest (earned|paid|rate)\b/i,
    // Capitals only: "Apr" is a month in a date picker, and a calculator's month list carries it.
    /\b(APY|APR)\b/,
    /\bwithdrawals?\b/i,
  ],
  health: [
    /\bdiagnos[ie]s\b/i,
    /\bprescriptions?\b/i,
    /\bmedications?\b/i,
    /\b(lab|test) results\b/i,
    /\bpatients?\b/i,
    /\bvisit summary\b/i,
    /\ballergies\b/i,
    /\bimmunizations?\b/i,
    /\b(health|medical) records?\b/i,
    /\bmychart\b/i,
    /\breferrals?\b/i,
    /\bco-?pays?\b/i,
    /\bdosage\b/i,
    /\brefills?\b/i,
    /\bcare team\b/i,
    /\bclinical notes?\b/i,
  ],
  tax: [
    /\btax returns?\b/i,
    /\brefund status\b/i,
    /\badjusted gross income\b/i,
    /\bw-?2\b/i,
    /\b1099\b/i,
    /\bsocial security number\b/i,
    /\bssn\b/i,
    /\bpay ?stubs?\b/i,
    /\b(net|gross) pay\b/i,
    /\bwithholding\b/i,
    /\btaxpayer\b/i,
    /\bfiling status\b/i,
    /\bearnings statement\b/i,
    /\b(year[- ]to[- ]date|ytd)\b/i,
  ],
  insurance: [
    /\bpolicy (number|no)\b/i,
    /\bpolicy ?holder\b/i,
    /\bclaims?\b/i,
    /\bmember id\b/i,
    /\bpremiums?\b/i,
    /\bdeductible\b/i,
    /\bout[- ]of[- ]pocket\b/i,
    /\bexplanation of benefits\b/i,
    /\bcoverage\b/i,
    /\bbeneficiar(y|ies)\b/i,
    /\bsubscriber id\b/i,
    /\bgroup (number|no)\b/i,
  ],
};

const ORDER: readonly PrivateKind[] = ['bank', 'health', 'tax', 'insurance'];

/** How many different signs of each kind `text` carries. */
export function signCounts(text: string): Record<PrivateKind, number> {
  const count = (kind: PrivateKind): number => SIGNS[kind].filter((re) => re.test(text)).length;
  return { bank: count('bank'), health: count('health'), tax: count('tax'), insurance: count('insurance') };
}

/** The kind of private page `text` reads as, or null for an ordinary page. The kind with the most different signs wins. */
export function privateKindOf(text: string): PrivateKind | null {
  const counts = signCounts(text);
  let best: PrivateKind | null = null;
  let bestCount = 1;
  for (const kind of ORDER) {
    if (counts[kind] > bestCount) {
      best = kind;
      bestCount = counts[kind];
    }
  }
  return best;
}

// --- What is hidden ---------------------------------------------------------------------------------------------

const MONTH = '(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\\.?';
const DATE = `\\d{1,2}[/.-]\\d{1,2}[/.-]\\d{2,4}|\\d{4}-\\d{2}-\\d{2}|${MONTH}\\s+\\d{1,2},?\\s+\\d{4}|\\d{1,2}\\s+${MONTH}\\s+\\d{4}`;
/** A birthday: only a date its label calls one. Group 1 is the label, kept; group 2 the date, hidden. */
const BIRTHDAY = `(\\b(?:date of birth|birth\\s?date|birthday|born(?: on)?|dob|d\\.o\\.b\\.?)\\s*:?\\s*)(${DATE})`;
/** A masked account or card number, `••4421`, `****4421`, `...4421`, `x4421`, or one introduced by "ending in". */
// The mask run is capped so a page-long run of `*` is not rescanned from every start.
const ACCOUNT = '(?:[•*·●∙]{1,16}|\\.{3}|…|\\b[xX]{1,4})[\\s-]?\\d{2,6}\\b|\\b(?:ending(?:\\s+in)?|last\\s+(?:4|four)(?:\\s+digits)?)\\s*:?\\s*\\d{2,6}\\b|#\\s?\\d{3,}';
const CURRENCY = '[$€£¥₹]|US\\$|\\b(?:USD|EUR|GBP|CAD|AUD|MXN|JPY|INR|CHF)\\b';
const NUMBER = '\\d{1,3}(?:[,.\\s]\\d{3})+(?:[.,]\\d{1,2})?|\\d+(?:[.,]\\d{1,2})?';
/** A money amount: with a currency sign or code before or after, or a bare number with cents (`2,318.04`, `-45.00`, `2318.04`). */
const AMOUNT = `[-−–+]?\\s?(?:(?:${CURRENCY})\\s?(?:${NUMBER})|(?:${NUMBER})\\s?(?:${CURRENCY}|\\b(?:dollars?|euros?|pounds?)\\b)|(?<![\\d./,]|\\d-)\\b\\d+(?:,\\d{3})*\\.\\d{2}\\b(?![./-]\\d))`;
const STREET_TYPE =
  'Street|St|Avenue|Ave|Road|Rd|Boulevard|Blvd|Drive|Dr|Lane|Ln|Way|Court|Ct|Place|Pl|Terrace|Ter|Circle|Cir|Highway|Hwy|Parkway|Pkwy|Trail|Trl|Square|Sq|Loop';
/** A street address (`1234 Oak Grove Ave, Apt 5`), a P.O. box, or a city line with a state and ZIP (`Chico, CA 95927`). */
const ADDRESS =
  `\\b\\d{1,6}[A-Za-z]?\\s+(?:[NSEW]\\.?\\s+)?(?:[A-Z0-9][\\w'.-]*\\s+){0,4}(?:${STREET_TYPE})\\b\\.?(?:,?\\s*(?:Apt|APT|Unit|Suite|Ste|#)\\.?\\s*[\\w-]+)?` +
  '|\\b[Pp]\\.?\\s?[Oo]\\.?\\s+[Bb]ox\\s+\\d+' +
  "|\\b[A-Z][A-Za-z.'-]+(?:\\s+[A-Z][A-Za-z.'-]+){0,3},\\s*[A-Z]{2}\\s+\\d{5}(?:-\\d{4})?\\b";
const AMOUNT_WORD =
  'balance|amount|amt|total|due|owed?|payment|paid|deposit(?:ed)?|credit|debit|withdrawal|limit|premium|deductible|co-?pay|refund|income|salary|wages|(?:gross|net) pay';
/** A whole-number amount a money word introduces (`Balance: 2,318`, `Amount due 500`); the word stays readable. */
const LABELLED_AMOUNT = `(?<=\\b(?:${AMOUNT_WORD})(?:\\s+(?:due|owed|available|paid))?\\s*[:=]?\\s*)[-−]?(?:\\d{1,3}(?:,\\d{3})+|\\d+)(?:\\.\\d{2})?(?!\\d|[.,/-]\\d)`;
/** A run of five or more digits: member, claim and policy numbers are often shorter than the eight the general rule needs. */
const LONG_NUMBER = '\\b\\d{5,}\\b';
/** An identifier mixing capitals and at least three digits (`XYZ123456789`, `1EG4-TE5-MK73`, `D1234567`): member, licence and passport numbers. */
const MIXED_ID = '\\b(?=[A-Z0-9-]{6,}\\b)(?=(?:[A-Z-]*\\d){3})(?=[0-9-]*[A-Z])[A-Z0-9]+(?:-[A-Z0-9]+)*\\b';
/** A number its label calls an account, card or member number (`Account number: 4421`, `Visa 4421`, `Member ID: xyz123456`). */
const LABELLED_NUMBER =
  '(?<=\\b(?:account|acct|card|member|policy|claim|group|subscriber|license|licence|passport|medicare|medicaid|visa|mastercard|amex|discover|id)(?:\\s+(?:id|number|no\\.?|#))?\\s*[:#.]?\\s*)(?=(?:[a-z -]*\\d){3})(?=[a-z]*\\d)[a-z0-9]+(?:[- ][a-z0-9]*\\d[a-z0-9]*)*\\b';

const escape = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** One pattern to black out in a picture of a private page: a regex source and its flags (never `g`, added where it is used). */
export interface PrivatePattern {
  source: string;
  flags: string;
}

/** The rules a private page's text and pictures are hidden by. */
export interface PrivateRules {
  kind: PrivateKind;
  /** The names found on the page, longest first. */
  names: string[];
  /** Every pattern to black out in a picture of the page, names included. */
  patterns: PrivatePattern[];
  /** The task needs money figures and the page is only finance-worded (addons/assistant/act/private-loosen.ts): amounts are shown, everything else is still hidden. */
  amountsShown?: boolean;
}

/** The hiding rules for a page reading as `kind`, with the names found in `text`. */
export function privateRules(kind: PrivateKind, text: string, opts?: { amountsShown?: boolean }): PrivateRules {
  const showAmounts = opts?.amountsShown === true;
  const names = namesIn(text).sort((a, b) => b.length - a.length);
  const nameSource = names.length ? `(?<![\\p{L}\\p{N}])(?:${names.map(escape).join('|')})(?![\\p{L}\\p{N}])` : null;
  return {
    kind,
    names,
    ...(showAmounts ? { amountsShown: true } : {}),
    patterns: [
      { source: EMAIL_PATTERN, flags: '' },
      { source: BIRTHDAY, flags: 'i' },
      ...[ACCOUNT, ...(showAmounts ? [] : [AMOUNT]), ADDRESS, DIGITS_PATTERN, LONG_NUMBER].map((source) => ({ source, flags: '' })),
      ...(showAmounts ? [] : [{ source: LABELLED_AMOUNT, flags: 'i' }]),
      { source: MIXED_ID, flags: '' },
      { source: LABELLED_NUMBER, flags: 'i' },
      ...(nameSource ? [{ source: nameSource, flags: 'iu' }] : []),
    ],
  };
}

/** `rules` with the names `text` labels added, for text read later than the page it was made from (a section the model read). */
export function withNamesFrom(rules: PrivateRules, text: string): PrivateRules {
  const more = namesIn(text).filter((n) => !rules.names.includes(n));
  return more.length ? privateRules(rules.kind, [...rules.names, ...more].map((n) => `Name: ${n}`).join('\n'), { amountsShown: rules.amountsShown }) : rules;
}

/** `text` with everything `rules` hide replaced by a word saying what was there. */
export function hidePrivateText(text: string, rules: PrivateRules): string {
  if (!text) return text;
  let out = text.replace(new RegExp(EMAIL_PATTERN, 'g'), '[email]');
  out = out.replace(new RegExp(BIRTHDAY, 'gi'), (_m, label: string) => `${label}[birthday]`);
  out = out.replace(new RegExp(ACCOUNT, 'g'), '[number]');
  if (!rules.amountsShown) {
    out = out.replace(new RegExp(AMOUNT, 'g'), (m) => (/^\s/.test(m) ? ' [amount]' : '[amount]'));
    out = out.replace(new RegExp(LABELLED_AMOUNT, 'gi'), '[amount]');
  }
  out = out.replace(new RegExp(ADDRESS, 'g'), '[address]');
  out = out.replace(new RegExp(MIXED_ID, 'g'), '[number]').replace(new RegExp(LABELLED_NUMBER, 'gi'), '[number]');
  out = out.replace(new RegExp(DIGITS_PATTERN, 'g'), '[number]');
  out = out.replace(new RegExp(LONG_NUMBER, 'g'), '[number]');
  if (rules.names.length) {
    out = out.replace(new RegExp(`(?<![\\p{L}\\p{N}])(?:${rules.names.map(escape).join('|')})(?![\\p{L}\\p{N}])`, 'giu'), '[name]');
  }
  return out;
}

/** All the words of a digest the model reads, joined, for judging the page and finding names. */
export function digestText(digest: Pick<ActionDigest, 'title' | 'excerpt' | 'outline' | 'elements'>): string {
  const parts = [digest.title, digest.excerpt, ...(digest.outline ?? [])];
  for (const el of digest.elements) parts.push(el.name, el.value ?? '', el.section ?? '', el.row ?? '');
  return parts.join('\n');
}

/** The rules for `digest`'s page, or null when the page does not read as private. */
export function privateRulesFor(digest: Pick<ActionDigest, 'title' | 'excerpt' | 'outline' | 'elements'> & { url?: string }, opts?: { moneyGoal?: boolean }): PrivateRules | null {
  const text = digestText(digest);
  const kind = privateKindOf(text);
  if (!kind) return null;
  // A task that needs money figures may read the amounts on a page only finance words made "bank" (addons/assistant/act/private-loosen.ts); names, numbers and addresses stay hidden.
  return privateRules(kind, text, { amountsShown: opts?.moneyGoal === true && amountsMayShow(text, digest, signCounts(text), kind) });
}

/** What the model is told at the top of a private page's text, so it says it cannot see a value rather than guessing. */
export function privateNote(kind: PrivateKind, amountsShown = false): string {
  if (amountsShown) {
    return (
      `[This looks like a ${PRIVATE_KIND_LABEL[kind]} page, so its names, account numbers, addresses, birthdays and contact details ` +
      'are hidden from you, shown as [name], [number], [address], [birthday] and [email]. Money amounts are shown because your task needs them.]'
    );
  }
  return (
    `[This looks like a ${PRIVATE_KIND_LABEL[kind]} page, so its money amounts, names, account numbers, addresses, ` +
    'birthdays and contact details are hidden from you, shown as [amount], [name], [number], [address], [birthday] and ' +
    '[email]. You can still click and read everything else. If the goal needs a hidden value, say in your answer that ' +
    'the page hides it from you rather than guessing.]'
  );
}

/** A field whose typed value is personal whatever it holds, judged from the field's own name. */
const PERSONAL_FIELD =
  /\b(name|address|street|city|zip|postal|phone|mobile|email|e-mail|birth|dob|ssn|social security|tax id|member id|account|routing|policy|amount|balance|payment|total|salary|income|deposit|withdrawal)\b/i;

/** The same, when amounts are shown for the task: a field named for an amount, payment or total is a calculator input, not a personal value. */
const PERSONAL_FIELD_AMOUNTS_SHOWN = new RegExp(PERSONAL_FIELD.source.replace('|amount|balance|payment|total|', '|balance|'), 'i');

function hideElement(el: DigestElement, rules: PrivateRules): DigestElement {
  const out: DigestElement = { ...el, name: hidePrivateText(el.name, rules) };
  const personal = rules.amountsShown ? PERSONAL_FIELD_AMOUNTS_SHOWN : PERSONAL_FIELD;
  if (el.value !== undefined) out.value = el.value && personal.test(el.name) && !el.secret ? '[hidden]' : hidePrivateText(el.value, rules);
  if (el.section !== undefined) out.section = hidePrivateText(el.section, rules);
  if (el.row !== undefined) out.row = hidePrivateText(el.row, rules);
  if (el.reveal !== undefined) out.reveal = hidePrivateText(el.reveal, rules);
  return out;
}

/** `digest` as the model may read it on a page `rules` call private: every hidden value replaced, the note on top. */
export function hidePrivateDigest(digest: ActionDigest, rules: PrivateRules): ActionDigest {
  return {
    ...digest,
    title: hidePrivateText(digest.title, rules),
    excerpt: `${privateNote(rules.kind, rules.amountsShown)} ${hidePrivateText(digest.excerpt, rules)}`,
    ...(digest.outline ? { outline: digest.outline.map((h) => hidePrivateText(h, rules)) } : {}),
    elements: digest.elements.map((el) => hideElement(el, rules)),
  };
}

/** Why a stuck run on a hidden private page ends without its screenshot retry. */
export const PRIVATE_NO_SCREENSHOT = 'Screenshot-assisted retry skipped: this page reads as private, and a screenshot could show amounts or names in its pictures';

/** The address a "show this page for this task" choice is kept under: the page without its #fragment. */
export function privatePageKey(url: string): string {
  const hash = url.indexOf('#');
  return hash === -1 ? url : url.slice(0, hash);
}

/** Another page open beside a task, as the model may read it: secrets withheld unless allowed, and always hidden when it reads as private. */
export function openPageForModel(digest: ActionDigest, allowSecrets: boolean): ActionDigest {
  const withheld = allowSecrets ? digest : withholdSecrets(digest);
  const rules = privateRulesFor(withheld);
  return rules ? hidePrivateDigest(withheld, rules) : withheld;
}
