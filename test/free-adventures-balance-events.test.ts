/**
 * The Free adventures card reads its balance again when the account server says credits changed, and leaves the
 * listener and any read behind on unmount. Mounted in jsdom against a recording bridge.
 */
import { dom } from './support/jsdom-globals.js';
import { cleanup, mount, settle } from './support/dom-harness.js';
import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import * as React from 'react';
import { act } from 'react';
import { FreeAdventuresSection } from '../renderer/FreeAdventuresSection.js';
import type { AllowanceStatus } from '../renderer/assistantTypes.js';

const win = dom.window as unknown as { phonuxApp?: unknown };
type Handler = (topics: readonly string[] | null) => void;

const balance = (adventuresLeft: number): AllowanceStatus =>
  ({ configured: true, signedIn: true, guest: false, adventuresLeft, providers: [] }) as unknown as AllowanceStatus;

/** A bridge whose balance steps through `balances`, which records each read and the listeners. */
function install(balances: AllowanceStatus[]) {
  let reads = 0;
  const handlers = new Set<Handler>();
  let unlistened = 0;
  win.phonuxApp = {
    allowance: { status: async () => balances[Math.min(reads++, balances.length - 1)] },
    tiamatAccount: {
      onChanged: (h: Handler) => {
        handlers.add(h);
        return () => {
          unlistened++;
          handlers.delete(h);
        };
      },
    },
  };
  return {
    reads: () => reads,
    unlistened: () => unlistened,
    emit: async (topics: readonly string[] | null) => {
      await act(async () => handlers.forEach((h) => h(topics)));
      await settle();
    },
    listening: () => handlers.size > 0,
  };
}

afterEach(cleanup);

const shown = () => document.querySelector('[data-free-adventures-status]')?.textContent ?? '';

test('a credits change reads the balance again, and the card shows the new number', async () => {
  const bridge = install([balance(4), balance(3)]);
  await mount(React.createElement(FreeAdventuresSection));
  await settle();
  assert.match(shown(), /4 free adventures left/, 'the first read is shown');
  await bridge.emit(['credits']);
  assert.equal(bridge.reads(), 2, 'a credits change reads the balance once more');
  assert.match(shown(), /3 free adventures left/, 'the card shows the balance it read');
});

test('a change of unknown scope (null) reads the balance again too', async () => {
  const bridge = install([balance(4), balance(2)]);
  await mount(React.createElement(FreeAdventuresSection));
  await settle();
  await bridge.emit(null);
  assert.equal(bridge.reads(), 2);
  assert.match(shown(), /2 free adventures left/);
});

test('other topics leave the balance alone', async () => {
  const bridge = install([balance(4), balance(1)]);
  await mount(React.createElement(FreeAdventuresSection));
  await settle();
  await bridge.emit(['sign-ins', 'devices']);
  assert.equal(bridge.reads(), 1, 'no read for topics that cannot move the balance');
  assert.match(shown(), /4 free adventures left/);
});

test('unmounting stops listening, and nothing reads after it', async () => {
  const bridge = install([balance(4), balance(3)]);
  await mount(React.createElement(FreeAdventuresSection));
  await settle();
  assert.equal(bridge.listening(), true, 'mounted, the card listens');
  const before = bridge.reads();
  cleanup();
  assert.equal(bridge.unlistened(), 2, 'unmount hands every listener back: the balance card and the plans');
  assert.equal(bridge.listening(), false);
  assert.equal(bridge.reads(), before, 'no read happens on unmount');
});
