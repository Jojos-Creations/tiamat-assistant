/**
 * The plans in Free adventures: each plan under its own name, one press to cancel or keep it, and no part of it
 * gated on what the buy sections show. Harness import stays FIRST.
 */

import { cleanup, click, installFakeBridge, mount, settle } from './support/dom-harness.js';
import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { PlansSection } from '../renderer/PlansSection.js';
import type { AccountPlan } from 'tiamat-renderer-host';

const LITE: AccountPlan = { id: 'sub_01lite', product: 'browser', label: 'Lite', renews: '2026-12-02T12:00:00.000Z', endsAt: null, canCancel: true, canUndoCancel: false, canChange: false };
const NO_ADS: AccountPlan = { ...LITE, id: 'sub_01noads', label: 'No ads for a year' };

interface Fake {
  calls: string[];
  plans: AccountPlan[];
  fail?: Error;
  listeners: ((topics: readonly string[] | null) => void)[];
}

function install(f: Fake) {
  const ending = (p: AccountPlan): AccountPlan => ({ ...p, renews: null, endsAt: '2026-12-02T12:00:00.000Z', canCancel: false, canUndoCancel: true });
  const kept = (p: AccountPlan): AccountPlan => ({ ...p, canCancel: true, canUndoCancel: false, endsAt: null, renews: '2026-12-02T12:00:00.000Z' });
  const find = (id: string) => f.plans.find((p) => p.id === id) as AccountPlan;
  (window as unknown as { phonuxApp: { tiamatAccount: unknown } }).phonuxApp.tiamatAccount = {
    plans: async () => {
      f.calls.push('plans');
      return f.plans;
    },
    cancelPlan: async (id: string) => {
      f.calls.push(`cancel ${id}`);
      if (f.fail) throw f.fail;
      return ending(find(id));
    },
    undoCancelPlan: async (id: string) => {
      f.calls.push(`undo ${id}`);
      return kept(find(id));
    },
    managePlans: async () => void f.calls.push('manage'),
    onChanged: (h: (topics: readonly string[] | null) => void) => {
      f.listeners.push(h);
      return () => void f.listeners.splice(f.listeners.indexOf(h), 1);
    },
  };
}

async function shown(): Promise<HTMLElement> {
  const root = await mount(createElement(PlansSection));
  await settle();
  return root;
}

beforeEach(() => installFakeBridge());
afterEach(() => cleanup());

const button = (root: Element, name: string) => [...root.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') ?? b.textContent) === name) as HTMLButtonElement | undefined;

test('each plan shows under its own name with its renewal, and nothing shows without a plan', async () => {
  const empty: Fake = { calls: [], plans: [], listeners: [] };
  install(empty);
  assert.equal((await mount(createElement(PlansSection))).querySelector('[data-plans-section]'), null);
  assert.ok(empty.calls.includes('plans'), 'positive control: the plans were asked for');
  await cleanup();
  installFakeBridge();
  const f: Fake = { calls: [], plans: [LITE, NO_ADS], listeners: [] };
  install(f);
  const root = await shown();
  const rows = [...root.querySelectorAll('[data-plan-row]')];
  assert.equal(rows.length, 2);
  assert.match(rows[0]?.textContent ?? '', /Lite\s+Renews Dec 2\./);
  assert.match(rows[1]?.textContent ?? '', /No ads for a year/);
});

test('one press cancels a plan, the row then says when it ends, and one press keeps it', async () => {
  const f: Fake = { calls: [], plans: [LITE], listeners: [] };
  install(f);
  const root = await shown();
  await click(button(root, 'Cancel plan: Lite') as Element);
  await settle();
  assert.deepEqual(f.calls.filter((c) => c !== 'plans'), ['cancel sub_01lite'], 'no confirmation step between the press and the cancel');
  assert.match(root.querySelector('[data-plan-row]')?.textContent ?? '', /Ends Dec 2\. You keep it until then/);
  assert.equal(button(root, 'Cancel plan: Lite'), undefined);
  await click(button(root, 'Keep plan: Lite') as Element);
  await settle();
  assert.match(root.querySelector('[data-plan-row]')?.textContent ?? '', /Renews Dec 2\./);
});

test('a refused cancel says so beside the buttons and leaves the plan as it was', async () => {
  const f: Fake = { calls: [], plans: [LITE], listeners: [], fail: new Error("Error invoking remote method 'tiamat-account:cancel-plan': Error: Your plan was not changed. Try again in a minute, or use Manage plan.") };
  install(f);
  const root = await shown();
  await click(button(root, 'Cancel plan: Lite') as Element);
  await settle();
  assert.match(root.querySelector('[data-plans-problem]')?.textContent ?? '', /^Your plan was not changed\./);
  assert.ok(button(root, 'Cancel plan: Lite'));
});

test('Manage plan opens the account page, and an account change reads the plans again', async () => {
  const f: Fake = { calls: [], plans: [LITE], listeners: [] };
  install(f);
  const root = await shown();
  await click(button(root, 'Manage plan') as Element);
  await settle();
  assert.ok(f.calls.includes('manage'));
  const before = f.calls.filter((c) => c === 'plans').length;
  f.listeners.forEach((l) => l(['entitlements']));
  f.listeners.forEach((l) => l(['devices']));
  await settle();
  assert.equal(f.calls.filter((c) => c === 'plans').length, before + 1, 'only the plan topics read again');
});
