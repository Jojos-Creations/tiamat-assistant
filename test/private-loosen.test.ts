/** Money figures for a task that needs them (addons/assistant/act/private-loosen.ts): ordinary pages pass, bank and payment pages stay hidden. Pure. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { goalNeedsMoney } from '../act/private-loosen.js';
import { hidePrivateDigest, privateKindOf, privateRulesFor } from '../act/private-page.js';
import type { PrivateKind } from '../act/private-page.js';
import type { ActionDigest } from '../act/types.js';

const el = (name: string, extra: Partial<ActionDigest['elements'][number]> = {}): ActionDigest['elements'][number] => ({ ref: 'e1', role: 'textbox', name, visible: true, enabled: true, ...extra });

/** The calculator.net mortgage page the stress run lost: finance words, no account. */
const calculator = (): ActionDigest => ({
  url: 'https://www.calculator.net/mortgage-calculator.html',
  title: 'Mortgage Calculator',
  excerpt: 'Home price $300,000. Interest rate 6%. Check the APR. Monthly pay: $1,798.65. Total interest $347,514.57. First payment due Dec 1.',
  elements: [el('Home price', { value: '300000' }), el('Interest rate', { value: '6' })],
});

const bank = (): ActionDigest => ({
  url: 'https://bank.example/accounts',
  title: 'Accounts',
  excerpt: 'Checking account. Available balance $2,318.04. Recent transactions: PG&E payment $142.18. Interest rate 4.1% APY.',
  elements: [],
});

const MONEY = { moneyGoal: true };

test('control: the calculator reads as a bank page by its finance words, so without a money goal it stays hidden', () => {
  assert.equal(privateKindOf(`${calculator().title} ${calculator().excerpt}`), 'bank');
  assert.equal(privateRulesFor(calculator())?.kind, 'bank');
  assert.equal(privateRulesFor(calculator(), { moneyGoal: false })?.kind, 'bank');
});

test('a money goal reads the calculator: its amounts reach the model, marked as shown', () => {
  const rules = privateRulesFor(calculator(), MONEY);
  assert.equal(rules?.amountsShown, true);
  const shown = JSON.stringify(hidePrivateDigest(calculator(), rules!));
  for (const amount of ['$300,000', '$1,798.65', '$347,514.57']) assert.ok(shown.includes(amount), `${amount} is shown`);
  assert.ok(!shown.includes('[amount]'), 'nothing is hidden as an amount');
  assert.ok(shown.includes('Money amounts are shown because your task needs them'), 'the note says so');
});

test('loosening shows amounts only: a name, email, address, phone and masked or long number on the page stay hidden', () => {
  const page: ActionDigest = {
    ...calculator(),
    excerpt: `${calculator().excerpt} Payee: Jane Roe. Email jane.roe@example.test. 1234 Oak Grove Ave, Chico, CA 95927. Call (555) 123-4567. Reference 12345678.`,
    elements: [el('Home price', { value: '300000' }), el('Name', { value: 'Jane Roe' }), el('Email', { value: 'jane.roe@example.test' })],
  };
  const rules = privateRulesFor(page, MONEY);
  assert.equal(rules?.amountsShown, true);
  const shown = JSON.stringify(hidePrivateDigest(page, rules!));
  assert.ok(shown.includes('$1,798.65'), 'the amount is shown');
  for (const secret of ['Jane Roe', 'jane.roe@example.test', '1234 Oak Grove', '(555) 123-4567', '12345678']) assert.ok(!shown.includes(secret), `${secret} stays hidden`);
  assert.ok(!(rules!.patterns.some((p) => p.source.includes('\\$€£¥₹') || p.source.includes('US\\$'))), 'screenshots do not black out amounts either');
  assert.ok(rules!.patterns.length >= 6, 'the other patterns are still there');
});

test('a calculator input named for an amount is readable, a personal field is still hidden', () => {
  const page: ActionDigest = { ...calculator(), elements: [el('Loan amount', { value: '300000' }), el('Monthly payment', { value: '1,798.65' }), el('Email address', { value: 'a@b.test' })] };
  const out = hidePrivateDigest(page, privateRulesFor(page, MONEY)!);
  assert.equal(out.elements[1]!.value, '1,798.65');
  assert.equal(out.elements[2]!.value, '[hidden]');
});

test('a bank page keeps hiding amounts for a money goal', () => {
  const rules = privateRulesFor(bank(), MONEY);
  assert.equal(rules?.kind, 'bank');
  const shown = JSON.stringify(hidePrivateDigest(bank(), rules!));
  assert.ok(!shown.includes('2,318.04') && !shown.includes('142.18'));
});

test('a page that takes payment keeps hiding amounts for a money goal: a card field, or a checkout address', () => {
  const card = { ...calculator(), elements: [el('Card number'), el('CVV')] };
  assert.equal(privateRulesFor(card, MONEY)?.kind, 'bank');
  const checkout = { ...calculator(), url: 'https://shop.example/checkout/pay' };
  assert.equal(privateRulesFor(checkout, MONEY)?.kind, 'bank');
});

test('a single sign of a real account on the page keeps it hidden, however finance-y the rest', () => {
  for (const sign of ['Your available balance', 'Account number', 'Recent transactions', 'Statements', 'Minimum payment', 'Routing number']) {
    const page = { ...calculator(), excerpt: `${calculator().excerpt} ${sign}` };
    assert.equal(privateRulesFor(page, MONEY)?.kind, 'bank', sign);
  }
});

test('health, tax and insurance pages keep hiding amounts for a money goal: none is loosened', () => {
  const pages: Array<[PrivateKind, ActionDigest]> = [
    ['health', { url: 'https://clinic.example', title: 'Visit', excerpt: 'Your lab results. Prescriptions refills. Copay $40.00', elements: [] }],
    ['tax', { url: 'https://tax.example', title: 'Return', excerpt: 'Your tax return. Refund status: W-2 wages $52,000.00', elements: [] }],
    ['insurance', { url: 'https://insurer.example', title: 'Policy', excerpt: 'Premium $212.00. Deductible $500. Coverage A. Claims open', elements: [] }],
  ];
  for (const [kind, page] of pages) {
    const rules = privateRulesFor(page, MONEY);
    assert.equal(rules?.kind, kind);
    assert.equal(rules?.amountsShown, undefined, `${kind}: amounts stay hidden`);
    assert.ok(!JSON.stringify(hidePrivateDigest(page, rules!)).match(/40\.00|52,000\.00|212\.00/), kind);
  }
});

test('a medical bill with one health sign and two bank signs keeps its amounts hidden', () => {
  const bill = shape('Prescription pickup. Amount due $212.50. Payment due Dec 1. Interest rate 0%.');
  assert.equal(privateKindOf(`${bill.title} ${bill.excerpt}`), 'bank', 'control: it reads as bank, by two signs to one');
  hiddenFor(bill, ['212.50'], 'medical bill');
});

test('which goals need money figures', () => {
  for (const goal of [
    'Use this calculator for a $300,000 home price with 30 years at 6% and report the monthly payment.',
    'Find the cheapest laptop and report its price.',
    'Report the fee for an adult passport book renewal.',
    'How much is the total for the cart?',
  ]) {
    assert.equal(goalNeedsMoney(goal), true, goal);
  }
  for (const goal of ['Report the author of this book.', 'Find the 15th quote and name who said it.', '', undefined]) {
    assert.equal(goalNeedsMoney(goal), false, String(goal));
  }
});

/** A page shape from the verifier's review: what must stay hidden for a money goal, and what may show. */
const shape = (excerpt: string, extra: Partial<ActionDigest> = {}): ActionDigest => ({ url: 'https://example.test/home', title: 'Home', excerpt, elements: [], ...extra });
const hiddenFor = (page: ActionDigest, secrets: string[], label: string): void => {
  const rules = privateRulesFor(page, MONEY);
  assert.ok(rules, `${label}: the page is private`);
  assert.equal(rules!.amountsShown, undefined, `${label}: amounts are not loosened`);
  const shown = JSON.stringify(hidePrivateDigest(page, rules!));
  for (const secret of secrets) assert.ok(!shown.includes(secret), `${label}: ${secret} stays hidden`);
};

test('a credit card dashboard, a savings overview, a loan servicer and a checking dashboard keep everything hidden for a money goal', () => {
  hiddenFor(shape('Visa Signature \u2022\u2022\u2022\u2022 4242. Balance $1,234.56. Payment due Dec 5: $120.00. APR 24.99%'), ['1,234.56', '120.00', '4242'], 'credit card');
  hiddenFor(shape('Hi Jane Roe. Everyday Savings ending in 5521. Balance $18,432.10. Interest earned $212.34. APY 4.10%'), ['Jane Roe', '5521', '18,432.10', '212.34'], 'savings');
  hiddenFor(shape('Loan number 88213377. Principal balance $245,118.20. Payment due Dec 1: $1,500.00. Interest rate 6.0%'), ['88213377', '245,118.20', '1,500.00'], 'loan servicer');
  hiddenFor(shape('Hi Jane Roe. Everyday Checking \u2022\u2022\u2022\u20221234 Balance $2,318.04. Interest rate 0.01%. APY 0.01%'), ['Jane Roe', '1234', '2,318.04'], 'checking');
});

test('a bare balance, a masked number, a loan, card or account number each keep a finance page hidden', () => {
  for (const sign of ['Balance', 'Card ending in 4242', 'Account \u2022\u2022\u2022\u20221234', 'Loan number 12', 'Card number', 'Account number', 'Card no. on file', 'Payoff amount']) {
    const page = { ...calculator(), excerpt: `${calculator().excerpt} ${sign}` };
    assert.equal(privateRulesFor(page, MONEY)?.amountsShown, undefined, sign);
  }
});

test('a payoff page keeps its email, phone and address hidden even when its amounts may show', () => {
  const page = shape('Payoff quote. Interest rate 6%. Payment due Dec 1. APR 6.2%. Send to payoffs@lender.test, call (555) 123-4567, 88 Main Street, Springfield, IL 62704. Total $9,800.00');
  const rules = privateRulesFor(page, MONEY)!;
  const shown = JSON.stringify(hidePrivateDigest(page, rules));
  for (const secret of ['payoffs@lender.test', '(555) 123-4567', '88 Main Street']) assert.ok(!shown.includes(secret), secret);
});

test('a health or insurance page that ties with bank on signs stays fully hidden', () => {
  const health = shape('Patient: Jane Roe. Prescription pickup. Copay $40.00. Payment due $212.50. APR 0%. Interest rate 0.');
  assert.equal(privateKindOf(`${health.title} ${health.excerpt}`), 'bank', 'control: the tie reads as bank');
  hiddenFor(health, ['Jane Roe', '40.00', '212.50'], 'health');
  const insurance = shape('Premium $212.00. Deductible $500. Coverage A. Payment due Dec 1. APR 9%. Interest rate 9%.');
  assert.equal(privateKindOf(`${insurance.title} ${insurance.excerpt}`), 'bank', 'control: the tie reads as bank');
  hiddenFor(insurance, ['212.00', '$500'], 'insurance');
});

test('card fields named Credit card, Card holder or Card no. keep a finance page hidden', () => {
  for (const field of ['Credit card', 'Card holder', 'Card no.', 'Debit card', 'Card details', 'Number on card', 'Routing', 'Account']) {
    const page = { ...calculator(), elements: [el(field)] };
    assert.equal(privateRulesFor(page, MONEY)?.amountsShown, undefined, field);
  }
});
