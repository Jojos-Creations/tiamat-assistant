/**
 * A buy button whose purchase fails says so next to itself, in a sentence with no status code or Electron prefix, and
 * says nothing more once the next try goes through. Harness import stays FIRST.
 */

import { cleanup, click, installFakeBridge, mount } from './support/dom-harness.js';
import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { FreeAdventuresSection } from '../renderer/FreeAdventuresSection.js';
import type { AllowanceStatus } from '../renderer/assistantTypes.js';

const status = {
  configured: true,
  signedIn: true,
  adventuresLeft: 3,
  providers: [],
  credits: 1000,
  liteMonthCredits: 400,
  planLevels: [{ item: 'plan-10', credits: 1000 }],
  sells: ['lite-quarter'],
} as AllowanceStatus;

const checkout502 = "Error invoking remote method 'allowance:buy': Error: The checkout could not be opened (502). Try again later.";
const FAILED = 'Checkout could not open. Try again in a minute.';

let buyOutcomes: Array<string | null> = [];
let bought: unknown[][] = [];

beforeEach(() => {
  installFakeBridge();
  buyOutcomes = [];
  bought = [];
  (window as unknown as { phonuxApp: { allowance: unknown } }).phonuxApp.allowance = {
    status: async () => status,
    buy: async (...args: unknown[]) => {
      bought.push(args);
      const outcome = buyOutcomes.shift();
      if (outcome) throw new Error(outcome);
    },
  };
});
afterEach(() => cleanup());

const buttonNamed = (root: HTMLElement, label: string) => {
  const found = [...root.querySelectorAll('button')].find((b) => b.textContent === label);
  assert.ok(found, `button "${label}" is shown`);
  return found;
};
const problems = (root: HTMLElement) => [...root.querySelectorAll('[data-buy-problem]')].map((e) => e.textContent);

// Each button that opens a checkout or buys from credits, with the section that owns it.
const BUTTONS = ['Buy credits', 'Start the monthly plan', 'Every 3 months', 'Buy a month'];

for (const label of BUTTONS) {
  test(`"${label}": a failed purchase shows a plain sentence by the button, and the next success clears it`, async () => {
    const root = await mount(createElement(FreeAdventuresSection));
    const button = buttonNamed(root, label);

    buyOutcomes = [checkout502];
    await click(button);
    assert.equal(bought.length, 1, 'the purchase was attempted');
    const shown = problems(root);
    assert.equal(shown.length, 1, 'one message, by the button that failed');
    assert.match(shown[0] ?? '', /Try again in a minute\.$/);
    assert.doesNotMatch(root.textContent ?? '', /502|Error invoking|Error occurred|Try again later/);
    assert.equal(root.querySelector('[data-free-adventures-message]'), null, 'the failure is not also repeated at the top of the section');
    assert.equal(buttonNamed(root, label).disabled, false, 'the button can be pressed again');

    await click(buttonNamed(root, label));
    assert.equal(bought.length, 2, 'the second press bought');
    assert.deepEqual(problems(root), [], 'a purchase that went through leaves no failure showing');
  });
}

test('a checkout failure uses the exact checkout sentence; a refusal the server worded for people is kept', async () => {
  const root = await mount(createElement(FreeAdventuresSection));
  buyOutcomes = [checkout502, "Error invoking remote method 'allowance:buy': Error: Sign in again, then buy credits."];
  await click(buttonNamed(root, 'Buy credits'));
  assert.deepEqual(problems(root), [FAILED]);
  await click(buttonNamed(root, 'Buy credits'));
  assert.deepEqual(problems(root), ['Sign in again, then buy credits.'], 'the next try replaces the old message');
});

test('a dropped connection reads the same as a failed checkout', async () => {
  const root = await mount(createElement(FreeAdventuresSection));
  buyOutcomes = ["Error invoking remote method 'allowance:buy': TypeError: fetch failed"];
  await click(buttonNamed(root, 'Buy credits'));
  assert.deepEqual(problems(root), [FAILED]);
});

test('a failure stays beside its own button while another section buys fine', async () => {
  const root = await mount(createElement(FreeAdventuresSection));
  buyOutcomes = [checkout502];
  await click(buttonNamed(root, 'Buy credits'));
  assert.equal(problems(root).length, 1);
  await click(buttonNamed(root, 'Every 3 months'));
  assert.equal(problems(root).length, 1, 'the other section succeeded, so it added no message and did not clear this one');
});
