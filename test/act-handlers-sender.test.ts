/**
 * The act handler that takes a WebContents id from the renderer: act:start (the panel to drive) must accept only a
 * webview the calling window hosts, and tell the window which panel the run focuses.
 */
import './hostFixture.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { IpcMain, WebContents } from 'electron';
import { registerActRunHandlers } from '../main/ipc/act-adblock-handlers.js';

type Listener = (event: unknown, ...args: unknown[]) => unknown;

function fakeIpc() {
  const handlers = new Map<string, Listener>();
  const ipc = {
    handle: (channel: string, fn: Listener) => void handlers.set(channel, fn),
    on: (channel: string, fn: Listener) => {
      handlers.set(channel, fn);
      return ipc;
    },
  };
  return { ipc: ipc as unknown as IpcMain, handlers };
}

const host = { id: 1 } as unknown as WebContents;
const otherHost = { id: 2 } as unknown as WebContents;
const fakeContents = (id: number, type: string, hostWebContents: WebContents | null) =>
  ({ id, getType: () => type, isDestroyed: () => false, hostWebContents }) as unknown as WebContents;
const registry = new Map<number, WebContents>([
  [10, fakeContents(10, 'webview', host)],
  [20, fakeContents(20, 'webview', otherHost)],
  [1, fakeContents(1, 'window', null)],
]);
const fromId = (id: number) => registry.get(id);

test('act:start drives only a webview hosted by the calling window, and only toward a web page', async () => {
  const { ipc, handlers } = fakeIpc();
  const started: unknown[] = [];
  registerActRunHandlers(ipc, {
    getMainWindow: () => null,
    terms: { accepted: () => true, moneyWarned: () => true },
    playbackStore: {} as never,
    hostIpc: ipc,
    fromId,
    startRun: (async (goal, url, _p, _d, live, options) => {
      started.push({ goal, url, target: live?.sharedTarget?.id, options });
      return 'done';
    }) as never,
  });
  const start = handlers.get('act:start')!;
  const from = (sender: WebContents) => ({ sender });

  assert.equal(await start(from(host), 'find it', 'https://example.com/', 10, { allowSecrets: true, allowAdult: true }), 'done', 'positive control');
  assert.deepEqual(started, [{ goal: 'find it', url: 'https://example.com/', target: 10, options: { allowSecrets: true, allowAdult: true } }]);
  await start(from(host), 'find it', 'https://example.com/', 10, { allowAdult: 'yes' });
  assert.deepEqual(started.at(-1)?.options, { allowSecrets: false, allowAdult: false }, 'only a literal true opts in');
  await start(from(host), 'find it', 'https://example.com/', 10, { mode: 'accurate' });
  assert.deepEqual(started.at(-1)?.options, { allowSecrets: false, allowAdult: false, mode: 'accurate' }, 'a known mode passes through');
  await start(from(host), 'find it', 'https://example.com/', 10, { mode: 'forever' });
  assert.deepEqual(started.at(-1)?.options, { allowSecrets: false, allowAdult: false }, 'an unknown mode is dropped, so the run gets Fast');
  await start(from(host), 'find it', 'https://example.com/', 10, { rescue: true });
  assert.deepEqual(started.at(-1)?.options, { allowSecrets: false, allowAdult: false, rescue: true }, 'a rescue passes through');
  await start(from(host), 'find it', 'https://example.com/', 10, { rescue: 'yes' });
  assert.deepEqual(started.at(-1)?.options, { allowSecrets: false, allowAdult: false }, 'only a true rescue counts');

  await assert.rejects(async () => start(from(host), 'find it', 'https://example.com/', 20), /not a web panel of this window/);
  await assert.rejects(async () => start(from(host), 'find it', 'https://example.com/', 1), /not a web panel of this window/);
  await assert.rejects(async () => start(from(host), 'find it', 'https://example.com/', 999), /not a web panel of this window/);
  for (const bad of [null, '10', Number.NaN, -1]) {
    await assert.rejects(async () => start(from(host), 'find it', 'https://example.com/', bad), /not a web panel of this window/, String(bad));
  }
  await assert.rejects(async () => start(from(host), 'find it', 'file:///etc/passwd', 10), /web url/);
  await assert.rejects(async () => start(from(host), 42, 'https://example.com/', 10), /web url/);
  assert.equal(started.length, 6, 'only the six accepted calls started a run');
});

test('act:start sends focus notices to the app window and marks the panel\'s own navigations', async () => {
  const { ipc, handlers } = fakeIpc();
  const sent: unknown[] = [];
  const marked: number[] = [];
  let live: Parameters<typeof import('../main/electron/act-service.js').startRun>[4];
  registerActRunHandlers(ipc, {
    terms: { accepted: () => true, moneyWarned: () => true },
    getMainWindow: () => ({ webContents: { send: (...a: unknown[]) => sent.push(a) } }) as never,
    playbackStore: {} as never,
    hostIpc: ipc,
    fromId,
    markPanelNavigation: (id) => marked.push(id),
    startRun: (async (_g, _u, _p, _d, l) => {
      live = l;
      return 'done';
    }) as never,
  });
  await handlers.get('act:start')!({ sender: host }, 'find it', 'https://example.com/', 10);
  live!.onFocus!({ webContentsId: 10, label: 'Menu' });
  live!.beforePhoneLoad!(registry.get(10)!);
  assert.deepEqual(sent, [['addons:event', 'panel-focus', { webContentsId: 10, label: 'Menu' }]]);
  assert.deepEqual(marked, [10]);
});
