/**
 * The money loosening for calculator pages (act/private-loosen.ts, act/private-page.ts): the real calculator.net
 * mortgage page, whose month list says "Apr" and whose legend says "Balance" and "Payoff Date", shows its amounts to a task
 * that needs them; the same page with a sign of a real account on it, a password field, a sign-out control, or a bank
 * page that merely has a Calculate button, keeps hiding everything. Pure.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { readsAsCalculator } from '../act/calculator-page.js';
import { signedInCue } from '../act/signed-in.js';
import { hidePrivateDigest, privateKindOf, privateRulesFor, signCounts } from '../act/private-page.js';
import type { ActionDigest } from '../act/types.js';

const here = path.dirname(fileURLToPath(import.meta.url));
/** The visible text of https://www.calculator.net/mortgage-calculator.html as the page shows it. */
const CALC_TEXT = readFileSync(path.join(here, 'fixtures', 'private-calculator', 'calculator-net-mortgage.txt'), 'utf8');

const el = (role: string, name: string, extra: Partial<ActionDigest['elements'][number]> = {}): ActionDigest['elements'][number] => ({ ref: 'e1', role, name, visible: true, enabled: true, ...extra });
const CALC_ELEMENTS = [el('textbox', 'Home Price', { value: '400000' }), el('textbox', 'Down Payment', { value: '80000' }), el('textbox', 'Loan Term', { value: '30' }), el('textbox', 'Interest Rate', { value: '6' }), el('select', 'Start Date'), el('button', 'Calculate')];
const page = (excerpt: string, elements = CALC_ELEMENTS): ActionDigest => ({ url: 'https://www.calculator.net/mortgage-calculator.html', title: 'Mortgage Calculator', excerpt, elements });
const MONEY = { moneyGoal: true };
const PAYMENT = '$2,171.04';

/** The page as the model would read it under a money goal: whether it is private at all, whether the payment is shown, and the text. */
const modelSees = (p: ActionDigest): { private: boolean; shown: boolean; text: string } => {
  const rules = privateRulesFor(p, MONEY);
  if (!rules) return { private: false, shown: true, text: JSON.stringify(p) };
  const text = JSON.stringify(hidePrivateDigest(p, rules));
  return { private: true, shown: rules.amountsShown === true && text.includes(PAYMENT), text };
};

test('control: the real calculator text carries the words that make it read as a bank page, and the amount is in it', () => {
  assert.ok(CALC_TEXT.includes(PAYMENT), 'the fixture holds the monthly payment');
  assert.match(CALC_TEXT, /\bApr\b/, 'the month list');
  assert.match(CALC_TEXT, /\bBalance\b/);
  assert.match(CALC_TEXT, /Payoff Date/);
  assert.ok(signCounts(CALC_TEXT).bank >= 2, 'by its bank signs it reads private');
  assert.equal(privateKindOf(CALC_TEXT), 'bank');
});

test('APR and APY are signs only in capitals: the month "Apr" is not one', () => {
  assert.equal(privateKindOf('Start date Jan Feb Mar Apr May. Interest rate 6%.'), null, 'a date picker and a rate is not a bank page');
  assert.equal(privateKindOf('Start date Jan Feb Mar Apr May. Interest rate 6% APR.'), 'bank', 'positive control: APR in capitals still counts');
  assert.equal(privateKindOf('Interest rate 6% and APY 4%'), 'bank', 'positive control: APY');
});

test('the real calculator page shows its amounts to a money goal: the payment reaches the model', () => {
  const p = page(CALC_TEXT);
  assert.equal(readsAsCalculator(CALC_TEXT, p.elements), true);
  const seen = modelSees(p);
  assert.equal(seen.private, true, 'the page is still judged private (bank-worded), so the loosening is what shows the amount');
  assert.equal(seen.shown, true, 'the payment is shown');
  assert.ok(seen.text.includes('$781,574.13') && !seen.text.includes('[amount]'));
});

test('the loosened calculator still hides a name, an email, an address and a long number written on it', () => {
  const p = page(`${CALC_TEXT} Payee: Jane Roe. Email jane.roe@example.test. 1234 Oak Grove Ave, Chico, CA 95927. Reference 12345678.`, [...CALC_ELEMENTS, el('textbox', 'Email', { value: 'jane.roe@example.test' })]);
  const seen = modelSees(p);
  assert.equal(seen.shown, true);
  for (const secret of ['Jane Roe', 'jane.roe@example.test', '1234 Oak Grove', '12345678']) assert.ok(!seen.text.includes(secret), `${secret} stays hidden`);
});

test('the same calculator with a sign of a real account on it keeps everything hidden', () => {
  const cases: Array<[string, string]> = [
    ['an account number', 'Account number 4421'],
    ['a masked number', 'Checking •••• 4421'],
    ['a masked number by words', 'Card ending in 4242'],
    ['a loan number', 'Loan number 88213377'],
    ['a routing number', 'Routing number 021000021'],
    ['transactions', 'Recent transactions'],
    ['a statement', 'Your statements'],
    ['withdrawals', 'Withdrawals'],
    ['direct deposit', 'Direct deposit'],
    ['overdraft', 'Overdraft protection'],
    ['a savings account', 'Savings account'],
  ];
  for (const [label, sign] of cases) {
    const seen = modelSees(page(`${CALC_TEXT} ${sign}`));
    assert.equal(seen.shown, false, `${label}: amounts stay hidden`);
    assert.ok(!seen.text.includes(PAYMENT) && seen.text.includes('[amount]'), `${label}: the payment is hidden`);
  }
});

test('the same calculator with a password field, a sign-out control or a card field keeps everything hidden', () => {
  for (const [label, extra] of [
    ['a password field', [el('textbox', 'Password', { secret: true })]],
    ['a field named for a password', [el('textbox', 'Enter your password')]],
    ['a sign-out control', [el('link', 'Sign out')]],
    ['a log-out button', [el('button', 'Log out')]],
    ['a card field', [el('textbox', 'Card number')]],
  ] as const) {
    const p = page(CALC_TEXT, [...CALC_ELEMENTS, ...extra]);
    assert.equal(modelSees(p).shown, false, `${label}: amounts stay hidden`);
    if (label !== 'a card field') assert.equal(readsAsCalculator(CALC_TEXT, p.elements), false, `${label}: not a calculator`);
  }
});

test('a calculator signature needs its parts: no Calculate button or fewer than three inputs is not one', () => {
  assert.equal(readsAsCalculator(CALC_TEXT, CALC_ELEMENTS.filter((e) => e.role !== 'button')), false);
  assert.equal(readsAsCalculator(CALC_TEXT, CALC_ELEMENTS.slice(0, 2).concat(el('button', 'Calculate'))), false);
  assert.equal(modelSees(page(CALC_TEXT, CALC_ELEMENTS.filter((e) => e.role !== 'button'))).shown, false, 'without the button, Balance and Payoff keep it hidden');
});

test('a bank page with a Calculate button on it keeps hiding amounts', () => {
  const bank = page('Checking account. Available balance $2,318.04. Recent transactions: PG&E payment $142.18. Interest rate 4.1% APY. Loan payoff $9,000.00', [...CALC_ELEMENTS, el('link', 'Statements')]);
  const seen = modelSees(bank);
  assert.equal(seen.private, true);
  assert.equal(seen.shown, false);
  assert.ok(!seen.text.includes('2,318.04') && !seen.text.includes('142.18') && !seen.text.includes('9,000.00'));
});

test('a calculator forgives a stray insurance or health word, but a page mostly of another kind keeps hiding', () => {
  const health = page('Copay calculator. Your lab results. Prescriptions refills. Dosage. Care team. Copay $40.00. Loan interest rate APR 5%. Payment due $2,171.04', CALC_ELEMENTS);
  assert.equal(modelSees(health).shown, false, 'several health signs: a health page, not a calculator with a stray word');
});

// Signed-in cues: a calculator inside a signed-in area is the person's own loan, not a public rates page.
const SIGNED_IN_TEXT = ['Welcome back', 'My Account', 'Your account', 'Current balance $182,404.12', 'Your loan: 30 years', 'Your balance is $182,404.12', 'Hi Jane, here is your payment schedule', 'Welcome, Jane R.', 'Good morning Jane', 'Sign out'];

test('a signed-in loan calculator page keeps hiding amounts: each signed-in cue alone is enough, even when only page text', () => {
  for (const cue of SIGNED_IN_TEXT) {
    const p = page(`${CALC_TEXT} ${cue}.`);
    assert.equal(signedInCue(p.excerpt, p.elements), true, `${cue}: a signed-in cue`);
    assert.equal(readsAsCalculator(p.excerpt, p.elements), false, `${cue}: not a plain calculator`);
    assert.equal(modelSees(p).private, true, `${cue}: still judged private`);
    assert.equal(modelSees(p).shown, false, `${cue}: amounts stay hidden`);
  }
});

test('an account menu button alone marks a signed-in page, even with no signed-in words in the text', () => {
  for (const name of ['My Account', 'Account', 'Profile', 'Account menu', 'Hi, Jane']) {
    const p = page(CALC_TEXT, [...CALC_ELEMENTS, el('button', name)]);
    assert.equal(modelSees(p).shown, false, `${name}: amounts stay hidden`);
  }
});

test('the signed-in cues do not catch the real calculator.net page or ordinary calculator wording', () => {
  assert.equal(signedInCue(CALC_TEXT, CALC_ELEMENTS), false, 'positive control for the absence check: the real page has no cue');
  assert.equal(modelSees(page(CALC_TEXT)).shown, true, 'the real page still shows its amounts');
  for (const ok of ['Enter your loan amount', 'Welcome to the calculator', 'Hi there', 'Your loan term in years']) {
    assert.equal(signedInCue(`${ok}. Loan calculator`, CALC_ELEMENTS), false, ok);
  }
});

test('a signed-in loan page with a current balance, three inputs and a Calculate button and no sign-out control hides amounts', () => {
  const p = page(`Welcome back. Your loan. Current balance $182,404.12. Monthly payment ${PAYMENT}. Interest rate 6.0% APR. Payment due. Loan payoff.`);
  const seen = modelSees(p);
  assert.equal(seen.private, true);
  assert.equal(seen.shown, false);
  assert.ok(!seen.text.includes('182,404.12'));
});
