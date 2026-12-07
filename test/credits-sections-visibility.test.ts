/**
 * The buy sections in Free adventures while every run is Haiku-only: hidden unless the server named what it sells this
 * account (a listed test buyer), and unaffected when Haiku-only is off. Harness import stays FIRST.
 */

import { cleanup, installFakeBridge, mount } from './support/dom-harness.js';
import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { CreditsSection } from '../renderer/CreditsSection.js';
import { LiteSection } from '../renderer/LiteSection.js';
import type { AllowanceStatus } from '../renderer/assistantTypes.js';

const base: AllowanceStatus = { configured: true, signedIn: true, adventuresLeft: 3, providers: [], credits: 1000, liteMonthCredits: 400 } as AllowanceStatus;
const run = async () => true;

beforeEach(() => {
  installFakeBridge();
  (window as unknown as { phonuxApp: { allowance: unknown } }).phonuxApp.allowance = { buy: async () => {}, status: async () => base };
});
afterEach(() => cleanup());

async function shown(status: AllowanceStatus) {
  const credits = await mount(createElement(CreditsSection, { status, run, busy: false }));
  const lite = await mount(createElement(LiteSection, { status, run, busy: false }));
  return [credits.querySelector('[data-credits-section]') !== null, lite.querySelector('[data-lite-section]') !== null];
}

test('with every run Haiku-only, the buy sections are hidden unless the server names what it sells', async () => {
  assert.deepEqual(await shown({ ...base }), [true, true], 'positive control: with Haiku-only off the sections show');
  assert.deepEqual(await shown({ ...base, haikuOnly: true }), [false, false]);
  assert.deepEqual(await shown({ ...base, haikuOnly: true, sells: [] }), [false, false]);
  assert.deepEqual(await shown({ ...base, haikuOnly: true, sells: ['pack', 'plan-10'] }), [true, true]);
});
