/** What a person types on a page whose amounts are shown for the task: amounts stay readable, identifiers never. Pure, and through hideTyped. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { typedAmountMayShow } from '../act/typed-amount.js';
import { forModel, hideTyped, startPrivate } from '../main/electron/act-private.js';
import type { ActionDigest } from '../act/types.js';

const el = (ref: string, name: string): ActionDigest['elements'][number] => ({ ref, role: 'textbox', name, visible: true, enabled: true });
/** A loan application: finance words only, identifier fields, no sign of a real account and no card field. */
const application = (): ActionDigest => ({
  url: 'https://lender.example/apply',
  title: 'Home loan application',
  excerpt: 'Estimate your monthly payment. Interest rate 6%. Check the APR. First payment due Dec 1.',
  elements: [el('e1', 'Home price'), el('e2', 'Identification number'), el('e3', 'ZIP code'), el('e4', 'Phone'), el('e5', 'Date of birth')],
});

const IDENTIFIERS = ['123-45-6789', '4111 1111 1111 1111', '555-123-4567', '000123456789', '01-02-1990', '123,456,789', 'Jane Roe', '(555) 123-4567'];
const AMOUNTS = ['300000', '1,798.65', '$300,000', '6.5%', '1500', '30'];

test('the pure rule: identifiers are never amounts, whatever field they are typed into', () => {
  for (const text of IDENTIFIERS) {
    for (const field of ['Home price', 'Loan amount', 'Identification number', undefined]) assert.equal(typedAmountMayShow(true, text, field), false, `${text} in ${field}`);
  }
  assert.equal(typedAmountMayShow(true, '95927', 'ZIP code'), false, 'a ZIP is a bare whole number: readable only in an amount-named field');
});

test('the pure rule: a currency sign, a comma-grouped number, a decimal or a percent is an amount in any field; a bare whole number only in an amount-named field', () => {
  for (const text of ['$300,000', '1,798.65', '6.5%', '€ 20.00', '45.5']) assert.equal(typedAmountMayShow(true, text, 'Notes'), true, text);
  for (const text of ['300000', '1500', '30', '6']) {
    assert.equal(typedAmountMayShow(true, text, 'Home price'), true, `${text} in Home price`);
    assert.equal(typedAmountMayShow(true, text, 'Loan term (years)'), true, `${text} in term`);
    assert.equal(typedAmountMayShow(true, text, 'ZIP code'), false, `${text} in ZIP code`);
    assert.equal(typedAmountMayShow(true, text, undefined), false, `${text} in no field`);
  }
});

test('the pure rule: nothing is readable unless the page is loosened', () => {
  for (const flag of [false, undefined]) assert.equal(typedAmountMayShow(flag, '$300,000', 'Home price'), false);
});

test('hideTyped on a loosened page: the application\'s identifiers are hidden and the amounts readable', () => {
  startPrivate('Report the monthly payment on a $300,000 home loan.');
  forModel(application());
  for (const [ref, text] of [['e2', '123-45-6789'], ['e2', '4111 1111 1111 1111'], ['e4', '555-123-4567'], ['e2', '000123456789'], ['e5', '01-02-1990'], ['e3', '95927'], ['e1', '123-45-6789'], ['e1', 'Jane Roe']]) {
    assert.equal(hideTyped(text, ref), '[hidden]', `${text} typed into ${ref}`);
  }
  assert.equal(hideTyped('95927'), '[hidden]', 'no field known');
  for (const text of AMOUNTS) assert.equal(hideTyped(text, 'e1'), text, text);
  assert.equal(hideTyped('$300,000', 'e3'), '$300,000');
});

test('hideTyped on a page that is not loosened hides every typed value, amounts too', () => {
  startPrivate('Report the author of this book.');
  forModel(application());
  for (const text of [...AMOUNTS, ...IDENTIFIERS]) assert.equal(hideTyped(text, 'e1'), '[hidden]', text);
});
