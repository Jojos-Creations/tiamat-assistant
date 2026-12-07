/**
 * The Assistant's spread: once a run that asked for it ends, each pinned page opens in a new workspace of its own, pinned there.
 * Harness import stays FIRST.
 */
import { cleanup, installFakeBridge, mount, realWait, settle } from './support/dom-harness.js';
import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { act, createElement } from 'react';
import type { ColumnState, ColumnStorage, WorkspaceState } from 'phonux';
import { AppColumn } from '../client/src/app/AppColumn.js';
import { createAppColumn } from '../client/src/app/workspace/appColumn.js';
import { pinnedIdsOf } from '../client/src/app/workspace/workspaceTabs.js';
import type { ActRun } from '../addons/assistant/renderer/actRuns.js';
import { resetActRunsForTests, startRun } from '../addons/assistant/renderer/actRuns.js';
import type { RunProgress } from '../client/src/bridge.js';
import { WEB_VIEW } from '../client/src/tiamatbrowser/webPanelModel.js';
import { resetWebPanelPagesForTests } from '../client/src/tiamatbrowser/webPanelPages.js';
import { spreadPinsWhenDone } from '../addons/assistant/renderer/assistant/spreadPins.js';

afterEach(async () => {
  await cleanup();
  resetWebPanelPagesForTests();
  resetActRunsForTests();
});

/** The main process's run, played by the test: it sends the progress events and says when the run ends. */
let progressListener: ((p: RunProgress) => void) | null = null;
let endRun: (result: string) => void = () => undefined;

async function mountColumn() {
  installFakeBridge();
  const panels = new Map<string, WorkspaceState | null>();
  const storage: ColumnStorage = {
    load: async () => ({ version: 1, workspaces: [{ id: 'main', name: 'Home' }], current: 'main' }) as ColumnState,
    save: () => undefined,
    workspace: (id) => ({ load: async () => panels.get(id) ?? null, save: async (state) => void panels.set(id, state) }),
  };
  const none = () => () => undefined;
  Object.assign((window as unknown as { phonuxApp: object }).phonuxApp, {
    guest: { preloadPath: () => Promise.resolve('/preload/human-action.cjs') },
    act: { start: () => new Promise<string>((resolve) => (endRun = resolve)),
      cancel: () => Promise.resolve(),
      onProgress: (l: (p: RunProgress) => void) => {
        progressListener = l;
        return () => (progressListener = null);
      },
      onWall: none,
    },
    webview: { onOpenNewWindow: none },
    reloadGate: { onBlocked: none, markUserNavigation: () => Promise.resolve() },
    byok: { status: () => Promise.resolve({ hasKey: true, envKey: false }), save: () => Promise.resolve(), clear: () => Promise.resolve() },
    safebrowsing: { status: () => Promise.resolve({ hasKey: false }), save: () => Promise.resolve(), clear: () => Promise.resolve() },
    workspaceLock: { status: async () => ({ hasPin: false, locked: [] }) },
  });
  const column = createAppColumn({ storage });
  await mount(createElement(AppColumn, { column }));
  await settle();
  const started = Date.now();
  while (column.workspaces[0]?.status !== 'ready' && Date.now() - started < 1500) await realWait(10);
  assert.equal(column.workspaces[0]?.status, 'ready', 'the first workspace never drew, so nothing below proves anything');
  return column;
}

/** The column's spaces. */
const spaces = (column: Awaited<ReturnType<typeof mountColumn>>) => [...column.workspaces];

const run = (overrides: Partial<ActRun> = {}): ActRun => ({
  id: 1,
  uid: `run-${Math.random()}`,
  panelId: 'no-such-panel',
  goal: 'compare three sources, each in its own pinned workspace',
  startUrl: 'https://a.example/',
  receipt: [],
  phase: 'done',
  wall: null,
  lastWall: null,
  mode: 'fast',
  pins: [
    { url: 'https://a.example/one', title: 'Source one', by: 'assistant', note: 'first' },
    { url: 'https://b.example/two', title: '', by: 'assistant', note: 'second' },
  ],
  spread: true,
  ...overrides,
});

test('a spread run opens each pinned page in its own new workspace below, pinned there, and only once', async () => {
  const column = await mountColumn();
  const done = run();
  await act(async () => spreadPinsWhenDone(column, done));
  await settle();
  assert.equal(spaces(column).length, 3, 'one new workspace per pin');
  assert.equal(column.current, 0, 'the column stays where it was');
  for (const [i, url] of ['https://a.example/one', 'https://b.example/two'].entries()) {
    const workspace = spaces(column)[i + 1]!;
    const pages = workspace.panels.getSnapshot().panels.filter((p) => p.templateId === 'web');
    assert.deepEqual(pages.map((p) => (p.params as { url?: string }).url), [url], `workspace ${i + 1} holds its page`);
    assert.deepEqual(pinnedIdsOf(workspace), [pages[0]!.id], `and the page is pinned there`);
  }
  assert.deepEqual(spaces(column).slice(1).map((w) => w.name), ['Source one', 'b.example'], 'named after the page');
  await act(async () => spreadPinsWhenDone(column, done));
  assert.equal(spaces(column).length, 3, 'a second call opens nothing more');
});

test('a run that did not ask to spread, or is still going, opens nothing', async () => {
  const column = await mountColumn();
  await act(async () => spreadPinsWhenDone(column, run({ spread: undefined })));
  await act(async () => spreadPinsWhenDone(column, run({ phase: 'browsing' })));
  await settle();
  assert.equal(spaces(column).length, 1);
});

/** Runs a goal in a web page of the first workspace, the model taking `actions` in turn, then ends the run as done. */
async function playRun(column: Awaited<ReturnType<typeof mountColumn>>, actions: RunProgress['action'][]): Promise<void> {
  const id = 'spread-test-page';
  await act(async () => void column.workspaces[0]!.addPanel(WEB_VIEW, { id, params: { url: 'https://a.example/one' } }));
  await settle();
  await act(async () => startRun(id, 'each source in its own pinned workspace', 'https://a.example/one', 1));
  for (const [turn, action] of actions.entries()) {
    const url = action?.type === 'pin' ? (action.value ?? '') : 'https://a.example/one';
    await act(async () => progressListener?.({ turn: turn + 1, action, digestSummary: { url, title: url.split('/').at(-1) ?? '', elementCount: 1 } }));
  }
  await act(async () => endRun('done'));
  await settle();
}

test('a real run that pins two pages and spreads opens them in two pinned workspaces once it ends', async () => {
  const column = await mountColumn();
  await playRun(column, [
    { type: 'pin', value: 'https://a.example/one' },
    { type: 'pin', value: 'https://b.example/two' },
    { type: 'spread' },
    { type: 'done', value: 'ok' },
  ]);
  const started = Date.now();
  while (spaces(column).length < 3 && Date.now() - started < 3000) await realWait(20);
  assert.equal(spaces(column).length, 3, 'one workspace per pinned page');
  assert.deepEqual(spaces(column).slice(1).map((w) => w.name), ['one', 'two']);
});

test('the same run without a spread leaves the column alone', async () => {
  const column = await mountColumn();
  await playRun(column, [
    { type: 'pin', value: 'https://a.example/one' },
    { type: 'pin', value: 'https://b.example/two' },
    { type: 'done', value: 'ok' },
  ]);
  await realWait(300);
  assert.equal(spaces(column).length, 1);
});
