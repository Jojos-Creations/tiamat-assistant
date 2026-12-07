/**
 * The Free adventures card when the Tiamat sign-in opens free adventures, mounted in jsdom against a recording bridge:
 * no sign-in of the card's own, one way to the Tiamat menu, and the words the link ask uses. With the account server not
 * saying who signed in, the card keeps its own sign-in.
 */
import { dom } from './support/jsdom-globals.js';
import { click, cleanup, mount, settle } from './support/dom-harness.js';
import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import * as React from 'react';
import { act } from 'react';
import { FreeAdventuresSection } from '../renderer/FreeAdventuresSection.js';
import { linkAskWhat } from '../renderer/assistant/linkAskWords.js';
import type { TiamatAccountStatus } from 'tiamat-renderer-host';
import type { AllowanceStatus } from '../renderer/assistantTypes.js';

const win = dom.window as unknown as { phonuxApp?: unknown };
let calls: string[] = [];

const guest: AllowanceStatus = { configured: true, signedIn: false, guest: true, adventuresLeft: 2, providers: ['apple', 'google', 'email'] } as AllowanceStatus;
const account = (over: Partial<TiamatAccountStatus> = {}): TiamatAccountStatus =>
  ({ configured: true, signedIn: false, syncing: false, lastSynced: null, waiting: 0, error: null, identity: true, ...over }) as TiamatAccountStatus;

function install(allowance: AllowanceStatus, tiamat: TiamatAccountStatus, answer?: (value: string) => AllowanceStatus) {
  calls = [];
  let tiamatNow = tiamat;
  win.phonuxApp = {
    allowance: {
      status: async () => (calls.push('allowance.status'), allowance),
      signIn: async (value: string) => {
        calls.push(`allowance.signIn:${value}`);
        tiamatNow = { ...tiamatNow, linkAsk: undefined };
        return answer?.(value) ?? allowance;
      },
      signOut: async () => (calls.push('allowance.signOut'), allowance),
    },
    tiamatAccount: {
      status: async () => tiamatNow,
      signIn: async () => (calls.push('tiamatAccount.signIn'), tiamatNow),
    },
  };
}

afterEach(cleanup);

/** Whether `selector` leaves the page within `ms`: a closing dialog stays mounted while it fades. */
async function gone(selector: string, ms = 2000): Promise<boolean> {
  for (let waited = 0; waited < ms; waited += 50) {
    if (document.querySelector(selector) === null) return true;
    await act(() => new Promise((r) => setTimeout(r, 50)));
  }
  return false;
}

const buttons = (root: ParentNode = document.body) => Array.from(root.querySelectorAll('button')) as HTMLButtonElement[];
const labels = (root: ParentNode) => buttons(root).map((b) => b.textContent);
const card = async (props: React.ComponentProps<typeof FreeAdventuresSection> = {}) => {
  const root = await mount(React.createElement(FreeAdventuresSection, props));
  await settle();
  await settle();
  return root;
};

test('with the account server saying who signed in, a guest sees no sign-in of the card\'s own, only Sign in to Tiamat', async () => {
  install(guest, account());
  const root = await card();
  const section = root.querySelector('[data-free-adventures-section]')!;
  assert.ok(section, 'the card is shown');
  assert.match(root.querySelector('[data-free-adventures-status]')?.textContent ?? '', /guest: 2 left/, 'the status line stays');
  assert.deepEqual(labels(section), ['Sign in to Tiamat']);
  assert.equal(root.querySelector('[data-free-adventures-email]'), null, 'no email sign-in');
  assert.match(section.textContent ?? '', /Sign in to Tiamat in the Tiamat menu/);
});

test('Sign in to Tiamat opens the Tiamat menu, and starts its sign-in when the menu button is hidden', async () => {
  install(guest, account());
  const menu = document.createElement('button');
  menu.setAttribute('data-tiamat-account', '');
  menu.addEventListener('click', () => calls.push('menu.open'));
  document.body.appendChild(menu);
  let opened = 0;
  const root = await card({ prompt: true, onOpenMenu: () => opened++ });
  await click(root.querySelector('[data-free-adventures-tiamat-sign-in]')!);
  await settle();
  assert.equal(opened, 1, 'the run-out pop-up is told, so it closes before the menu opens');
  assert.deepEqual(calls.filter((c) => c !== 'allowance.status'), ['menu.open']);

  menu.remove();
  await click(root.querySelector('[data-free-adventures-tiamat-sign-in]')!);
  await settle();
  assert.deepEqual(calls.filter((c) => c !== 'allowance.status'), ['menu.open', 'tiamatAccount.signIn']);
});

test('free adventures opened by the Tiamat sign-in show their status and no sign-in or sign-out button', async () => {
  install({ ...guest, guest: false, signedIn: true, viaTiamat: true, adventuresLeft: 25 } as AllowanceStatus, account({ signedIn: true }));
  const root = await card();
  assert.equal(root.querySelector('[data-free-adventures-status]')?.textContent, 'Signed in. 25 free adventures left.');
  assert.deepEqual(labels(root.querySelector('[data-free-adventures-section]')!).filter((l) => /Sign/.test(l ?? '')), []);
});

test('free adventures from the older sign-in point to the Tiamat sign-in that brings them along', async () => {
  const older = { ...guest, guest: false, signedIn: true, adventuresLeft: 9 } as AllowanceStatus;
  install(older, account());
  let root = await card();
  assert.match(root.querySelector('[data-free-adventures-bring]')?.textContent ?? '', /Sign in to Tiamat to keep these/);
  assert.deepEqual(labels(root.querySelector('[data-free-adventures-section]')!), ['Sign in to Tiamat']);
  await cleanup();

  install(older, account({ signedIn: true }));
  root = await card();
  await click(root.querySelector('[data-free-adventures-tiamat-again]')!);
  await settle();
  assert.deepEqual(calls.slice(1), ['tiamatAccount.signIn', 'allowance.status'], 'signs in to Tiamat again, then reads the result');
});

test('without the account server saying who signed in, the card keeps its own sign-in', async () => {
  for (const identity of [false, null, undefined]) {
    install(guest, account({ identity }));
    const root = await card();
    assert.deepEqual(labels(root.querySelector('[data-free-adventures-section]')!), ['Sign in with Apple', 'Sign in with Google', 'Email me a code'], String(identity));
    assert.equal(root.querySelector('[data-free-adventures-tiamat-sign-in]'), null);
    await cleanup();
  }
});

test('the link ask words name only what the account holds', () => {
  assert.equal(linkAskWhat({ freeUsesLeft: null, credits: 0 }), 'its free adventures');
  assert.equal(linkAskWhat({ freeUsesLeft: 1, credits: 0, adsOffUntil: '2000-01-01T00:00:00Z' }), '1 free adventure', 'an ad-free time already over is left out');
});
