/** The act:start guard: no run starts before the launch terms are accepted, and passwords and cards stay hidden until the money warning is read. */
import './hostFixture.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { IpcMain, WebContents } from 'electron';
import { registerActRunHandlers } from '../main/ipc/act-adblock-handlers.js';
import type { HostIpc, TermsGuard } from '../host-types.js';

type Listener = (event: unknown, ...args: unknown[]) => unknown;

function fakeIpc() {
  const handlers = new Map<string, Listener>();
  const ipc = { handle: (channel: string, fn: Listener) => void handlers.set(channel, fn), on: () => ipc };
  return { ipc: ipc as unknown as IpcMain, host: ipc as unknown as HostIpc, handlers };
}

/** A guard that follows what `TermsGuard` promises: the warning counts only on top of accepted terms. */
function guard(state: { accepted: boolean; moneyWarned: boolean }): TermsGuard {
  return { accepted: () => state.accepted, moneyWarned: () => state.accepted && state.moneyWarned };
}

test('act:start refuses before the terms are accepted, and hides passwords and cards until the money warning is read', async () => {
  const state = { accepted: false, moneyWarned: false };
  const { ipc, host, handlers } = fakeIpc();
  const started: { allowSecrets?: boolean }[] = [];
  registerActRunHandlers(ipc, {
    getMainWindow: () => null,
    playbackStore: {} as never,
    hostIpc: host,
    fromId: () => undefined as unknown as WebContents,
    terms: guard(state),
    startRun: (async (_g: string, _u: string, _p: unknown, _d: unknown, _l: unknown, options: { allowSecrets?: boolean }) => (started.push(options), 'done')) as never,
  });
  const start = handlers.get('act:start')!;
  await assert.rejects(async () => start({}, 'buy it', 'https://shop.example/', undefined, { allowSecrets: true }), /terms have not been accepted/);
  assert.equal(started.length, 0, 'nothing started');

  state.accepted = true;
  assert.equal(await start({}, 'buy it', 'https://shop.example/', undefined, { allowSecrets: true }), 'done');
  assert.equal(started.at(-1)?.allowSecrets, false, 'asked for, but the money warning was never read');

  state.moneyWarned = true;
  await start({}, 'buy it', 'https://shop.example/', undefined, { allowSecrets: true });
  assert.equal(started.at(-1)?.allowSecrets, true, 'control: after the warning, the choice goes through');
});
