/**
 * The step words against real wordings: every control name in test/fixtures/pay-wordings is read by stepKindOfName and must
 * come out as the fixture says. Electron-free.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { clean, stepKindOfName, type StepKind } from '../act/step-name.js';
import { foldLookalikes } from '../act/step-words.js';
import { normalizeName } from '../act/step-readings.js';
import { judgeStep, stepKindOfBox } from '../act/pay-step.js';

interface Positive {
  text: string;
  kind: StepKind;
  lang: string;
  source: string;
  recalled?: true;
}

const load = <T>(file: string): T[] => JSON.parse(readFileSync(new URL(`./fixtures/pay-wordings/${file}`, import.meta.url), 'utf8')) as T[];
const positives = load<Positive>('positive.json');
const negatives = load<{ text: string; why: string }>('negative.json');
const misses = load<{ text: string; why: string }>('known-misses.json');
const missing = new Set(misses.map((m) => m.text));

test('the fixtures are loaded in full, so an empty list cannot read as a pass', () => {
  assert.ok(positives.length > 500, `${positives.length} positives`);
  assert.ok(negatives.length > 30, `${negatives.length} negatives`);
  assert.ok(misses.length > 0 && misses.length <= 10, 'the known misses stay short');
  for (const kind of ['pay', 'buy', 'send', 'delete']) assert.ok(positives.filter((p) => p.kind === kind).length > 50, `${kind} has its share`);
  assert.ok(new Set(positives.map((p) => p.lang)).size >= 25, 'many languages');
  assert.ok(positives.some((p) => p.recalled) && positives.some((p) => !p.recalled), 'both recalled and confirmed wordings');
  for (const p of positives) assert.ok(p.text && p.kind && p.lang && p.source, JSON.stringify(p));
});

test('a name that describes or merely contains a step word is no step', () => {
  for (const n of negatives) assert.equal(stepKindOfName(n.text), null, `${JSON.stringify(n.text)}: ${n.why}`);
});

test('a real wording names the step the fixture says it does, in its own language', () => {
  const wrong: string[] = [];
  for (const p of positives) {
    if (missing.has(p.text)) continue;
    const got = stepKindOfName(p.text);
    if (got !== p.kind) wrong.push(`${p.lang} ${JSON.stringify(p.text)}: wanted ${p.kind}, got ${got}`);
  }
  assert.deepEqual(wrong, []);
});

test('a known miss still is one: when a fix lands, the entry leaves the list', () => {
  for (const m of misses) {
    assert.ok(positives.some((p) => p.text === m.text), `${m.text} is a fixture wording`);
    assert.equal(stepKindOfName(m.text), null, `${JSON.stringify(m.text)} now matches: ${m.why}`);
  }
});

test('at least nine in ten of the confirmed wordings match, and every recalled one is counted too', () => {
  const rate = (rows: Positive[]) => rows.filter((p) => stepKindOfName(p.text) === p.kind).length / rows.length;
  assert.ok(rate(positives.filter((p) => !p.recalled)) >= 0.9);
  assert.ok(rate(positives.filter((p) => p.recalled)) >= 0.9);
});

/** Characters a page can slip into a name, written by code point so the source shows what they are. */
const ch = (cp: number): string => String.fromCodePoint(cp);
const ZWSP = ch(0x200b);
const NBSP = ch(0xa0);
const WORD_JOINER = ch(0x2060);
const NB_HYPHEN = ch(0x2011);
const CYR_A = ch(0x430);
const CYR_E = ch(0x435);
const CYR_U = ch(0x443);
const CYR_S = ch(0x455);
const GREEK_RHO = ch(0x3a1);

test('a name is read the way it looks: invisible characters, odd spaces and look-alike letters do not hide a step', () => {
  assert.equal(normalizeName(`P${ZWSP}ay${NBSP}now`), 'Pay now');
  assert.equal(normalizeName(`Check${NB_HYPHEN}out`), 'Check-out');
  assert.equal(normalizeName('Ｐａｙ'), 'Pay');
  assert.equal(foldLookalikes(`P${CYR_A}y`), 'Pay', 'a Cyrillic a reads as an a');
  assert.equal(normalizeName(`Оплатить${ZWSP} `), 'Оплатить', 'normalising never turns a Cyrillic word into Latin letters');
  assert.equal(clean(`Pay${NBSP}now ${ZWSP}`), `Pay now ${ZWSP}`.trim(), 'the shown text keeps every character but spaces');
  const hidden = [`P${ZWSP}ay now`, `Pay${NBSP}now`, `Pay${WORD_JOINER} now`, `P${CYR_A}y now`, `${GREEK_RHO}ay now`, 'Ｐａｙ now', `D${CYR_E}lete account`, `${CYR_S}end`, `Bu${CYR_U} now`];
  for (const name of hidden) assert.notEqual(stepKindOfName(name), null, JSON.stringify(name));
  assert.equal(stepKindOfName(`Check${NB_HYPHEN}out with PayPal`), 'buy');
  assert.equal(stepKindOfName('Paynow'), 'pay');
});

test('a word of another script counts only whole, and a record or description of it does not', () => {
  assert.equal(stepKindOfName('Оплатить заказ'), 'pay');
  assert.equal(stepKindOfName('Оплата и доставка'), null, 'control: a noun that is not the verb');
  assert.equal(stepKindOfName('支付方式'), null, 'control: "payment methods"');
  assert.equal(stepKindOfName('立即支付'), 'pay');
  assert.equal(stepKindOfName('已支付'), null, 'control: "already paid" is a status');
  assert.equal(stepKindOfName('Zapłać teraz'), 'pay', 'a Latin-script word whose letters sit outside ASCII');
  assert.equal(stepKindOfName('Płatności'), null, 'control: a noun that begins like the verb');
  assert.equal(stepKindOfName('Bestellung absenden'), 'buy', 'the order outranks the send');
  assert.equal(stepKindOfName('Delete 立即支付'), 'delete', 'delete outranks the rest');
});

test('a fee, limit or statement named beside the pay word is still a payment', () => {
  for (const n of ['Fee payment', 'Online Fee Payment', 'Late fee payment', 'Statement payment', 'Limit payment']) assert.equal(stepKindOfName(n), 'pay', n);
});

test('a phrase for something else is set aside only when it is the whole name', () => {
  for (const n of ['Pay attention', 'Pay stub', 'Buy-in', 'Pay day', 'Pay rate', 'Pay scale', 'Pay raise', 'Pay attention.']) assert.equal(stepKindOfName(n), null, n);
  for (const n of ['Pay attention fee $5', 'Pay check', 'Pay cheque', 'Pay Check Online', 'Pay rate now and pay $20']) assert.equal(stepKindOfName(n), 'pay', n);
  assert.equal(stepKindOfName('Buy-in $50 now'), 'buy');
});

test('the text shown on the ask card is the control as the page wrote it', () => {
  const name = `Pay $19${ch(0x2079)}${ch(0x2079)}`;
  const page = { url: 'https://shop.example/cart', title: 'Cart', elements: [{ ref: 'e1', role: 'button', name }] };
  const ask = judgeStep({ type: 'click', ref: 'e1' }, page);
  assert.equal(ask?.kind, 'pay');
  assert.equal(ask?.control, name);
  assert.equal(clean(name), name);
});

test('a step in one clause counts when another clause of an other-language name only describes', () => {
  assert.equal(stepKindOfName('Принять условия и оплатить'), 'pay');
  assert.equal(stepKindOfName('Accept terms and pay'), 'pay');
  for (const n of ['支付方式', '購入履歴', 'Способы оплаты']) assert.equal(stepKindOfName(n), null, `control: ${n}`);
});

test('the text of a box is read in any language', () => {
  assert.equal(stepKindOfBox('Möchten Sie diese Datei wirklich löschen?'), 'delete');
  assert.equal(stepKindOfBox('Подтвердите: оплатить заказ?'), 'pay');
  assert.equal(stepKindOfBox('注文を確定しますか？'), 'buy');
  assert.equal(stepKindOfBox('Welcome back to your account'), null);
});
