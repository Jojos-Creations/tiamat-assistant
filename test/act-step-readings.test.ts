/**
 * Reading a name more than one way: a normalising rule may add a step to what a name says, never take one away. Electron-free.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stepKindOfName, type StepKind } from '../act/step-name.js';
import { judgeStep, stepKindOfBox } from '../act/pay-step.js';
import { clausesOf, normalizeName, readingsOf } from '../act/step-readings.js';

/** Characters a page can slip into a name, built from code points so the source shows what they are. */
const ch = (cp: number): string => String.fromCodePoint(cp);
const ZWSP = ch(0x200b);
const SHY = ch(0xad);
const EN = ch(0x2013);
const EM = ch(0x2014);

const positives = (JSON.parse(readFileSync(new URL('./fixtures/pay-wordings/positive.json', import.meta.url), 'utf8')) as { text: string; kind: StepKind }[]).filter(
  (p) => stepKindOfName(p.text) !== null,
);

test('an unspaced en or em dash still separates a description from the step beside it', () => {
  const cases: [string, StepKind][] = [
    [`Order history${EM}Pay now`, 'pay'],
    [`Order history${EN}Pay now`, 'pay'],
    [`Payment details${EM}Pay $20`, 'pay'],
    [`Billing info${EN}Pay now`, 'pay'],
    [`Payment methods${EM}Pay`, 'pay'],
    [`Shipping options${EM}Place order`, 'buy'],
    [`Pricing${EM}Buy now`, 'buy'],
  ];
  for (const [name, kind] of cases) assert.equal(stepKindOfName(name), kind, JSON.stringify(name));
  assert.deepEqual(clausesOf(`Order history${EM}Pay now`), ['Order history', 'Pay now']);
  assert.equal(normalizeName(`a${ch(0x2010)}b${ch(0x2011)}c${ch(0x2012)}d`), 'a-b-c-d', 'true hyphens fold');
  assert.equal(normalizeName(`a${EN}b`), `a${EN}b`, 'an en dash stays');
  assert.equal(stepKindOfName(`Check${EN}out with PayPal`), 'buy');
});

test('an invisible character between words is read as nothing and as a space, and either finds the step', () => {
  const cases: [string, StepKind][] = [
    [`Buy${ZWSP}it`, 'buy'],
    [`Buy${ZWSP}tickets`, 'buy'],
    [`Purchase${ZWSP}now`, 'buy'],
    [`Send${ZWSP}message`, 'send'],
    [`Delete${ZWSP}account`, 'delete'],
    [`Donate${ZWSP}today`, 'pay'],
    [`Buy${SHY}it`, 'buy'],
  ];
  for (const [name, kind] of cases) {
    assert.equal(stepKindOfName(name), kind, JSON.stringify(name));
    assert.equal(stepKindOfBox(name), kind, `box: ${JSON.stringify(name)}`);
  }
  assert.deepEqual(readingsOf(`Buy${ZWSP}it`), [`Buy${ZWSP}it`, 'Buyit', 'Buy it']);
  assert.deepEqual(readingsOf(''), []);
});

test('a sign-up commitment on a page that takes payment is found through an invisible character', () => {
  const page = { url: 'https://shop.example/checkout', title: 'Checkout', elements: [{ ref: 'e1', role: 'button', name: `Book${ZWSP}now` }] };
  assert.equal(judgeStep({ type: 'click', ref: 'e1' }, page)?.kind, 'pay');
});

test('a phrase for something else stays set aside, with or without an invisible character in it', () => {
  for (const n of ['Pay attention', `Pay${ZWSP} attention`, `Pay ${ZWSP}stub`, `Buy${SHY}-in`]) assert.equal(stepKindOfName(n), null, JSON.stringify(n));
  assert.equal(stepKindOfName(`Pay${ZWSP}attention fee $5`), 'pay');
});

test('a sample of real wordings still pauses with an invisible character between its words', () => {
  const sample = positives.filter((p) => p.text.includes(' ')).filter((_, i) => i % 2 === 0);
  assert.ok(sample.length > 100, `${sample.length} sampled`);
  const lost: string[] = [];
  for (const p of sample) {
    for (const gap of [ZWSP, SHY, ` ${ZWSP} `, `${ZWSP} `, ` ${SHY}`]) {
      const name = p.text.replace(/ /g, gap);
      if (stepKindOfName(name) === null) lost.push(JSON.stringify(name));
    }
  }
  assert.deepEqual(lost, []);
});

test('a real wording still pauses when an unspaced or spaced dash joins it to a description', () => {
  // Only wordings in ASCII: an English description beside a one-word name of another script is not a name a page has.
  const sample = positives.filter((p) => /^[\x20-\x7e]+$/.test(p.text)).filter((_, i) => i % 2 === 0);
  assert.ok(sample.length > 100, `${sample.length} sampled`);
  const lost: string[] = [];
  for (const p of sample) {
    for (const about of ['Order history', 'Payment details']) {
      for (const dash of [EN, EM, ` ${EN} `, ` ${EM} `]) {
        const name = `${about}${dash}${p.text}`;
        if (stepKindOfName(name) === null) lost.push(JSON.stringify(name));
      }
    }
  }
  assert.deepEqual(lost, []);
});

test('a step the name says as the page wrote it is kept when normalising would have set it aside as a description', () => {
  const fullWidthD = ch(0xff44);
  assert.equal(stepKindOfName('Please pay details'), null, 'control: the same words in ASCII describe');
  assert.equal(stepKindOfName(`Please pay ${fullWidthD}etails`), 'pay');
});

test('a name that only looks like a step word stays no step', () => {
  for (const n of ['Stain remover', 'Transfer learning']) assert.equal(stepKindOfName(n), null, n);
  for (const n of ['Remover', 'Remover conta', 'Transfer money']) assert.notEqual(stepKindOfName(n), null, n);
});
