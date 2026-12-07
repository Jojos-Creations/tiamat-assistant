/**
 * When an Assistant task in a space out of view ends, or stops to wait for the person, that space's pill gets a dot and a toast offers
 * Go to space; opening the space clears both. The space in view, and a task the person stopped, get neither. Harness import stays FIRST.
 */
import { cleanup, installFakeBridge, mount, realWait, settle } from './support/dom-harness.js';
import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { act, createElement } from 'react';
import type { ColumnState, ColumnStorage, WorkspaceColumnHandle, WorkspaceState } from 'phonux';
import '../client/src/tiamatbrowser/spaceRow/installSpaceRow.js';
import { AppColumn } from '../client/src/app/AppColumn.js';
import { createAppColumn } from '../client/src/app/workspace/appColumn.js';
import { clearNotices } from '../client/src/app/notices/noticeStore.js';
import { requestGoal, resetActRunsForTests } from '../addons/assistant/renderer/actRuns.js';
import { resetAiKeyForTests } from '../addons/assistant/renderer/aiKey.js';
import type { RunProgress } from '../client/src/bridge.js';
import type { WallEvent } from '../addons/assistant/renderer/assistantTypes.js';
import { resetPageAssistantsForTests } from '../addons/assistant/renderer/assistant/pageAssistants.js';
import { WEB_VIEW } from '../client/src/tiamatbrowser/webPanelModel.js';
import { resetWebPanelPagesForTests } from '../client/src/tiamatbrowser/webPanelPages.js';
import { resetSpaceCuesForTests, spaceCues } from '../addons/assistant/renderer/taskCue/spaceCues.js';
import { ANSWER_CHARS, oneLine } from '../addons/assistant/renderer/taskCue/taskCueMessage.js';

afterEach(async () => {
  await cleanup();
  resetWebPanelPagesForTests();
  resetActRunsForTests();
  resetPageAssistantsForTests();
  resetAiKeyForTests();
  resetSpaceCuesForTests();
  clearNotices();
});

/** The main process, played by the test: what each start was asked, the cancels, and the run's events. */
let starts: unknown[][] = [];
let cancels = 0;
let progressListener: ((p: RunProgress) => void) | null = null;
let wallListener: ((w: WallEvent) => void) | null = null;
let endRun: (result: string) => void = () => undefined;

async function mountColumn(hasKey = true): Promise<WorkspaceColumnHandle> {
  installFakeBridge();
  starts = [];
  cancels = 0;
  const panels = new Map<string, WorkspaceState | null>();
  const storage: ColumnStorage = {
    load: async () => ({ version: 1, workspaces: [{ id: 'main', name: 'Home' }, { id: 'other', name: 'Other' }], current: 'main' }) as ColumnState,
    save: () => undefined,
    workspace: (id) => ({ load: async () => panels.get(id) ?? null, save: async (state) => void panels.set(id, state) }),
  };
  const none = () => () => undefined;
  Object.assign((window as unknown as { phonuxApp: object }).phonuxApp, {
    guest: { preloadPath: () => Promise.resolve('/preload/human-action.cjs') },
    act: { start: (...args: unknown[]) => {
        starts.push(args);
        return new Promise<string>((resolve) => (endRun = resolve));
      },
      cancel: () => {
        cancels += 1;
        return Promise.resolve();
      },
      onProgress: (l: (p: RunProgress) => void) => {
        progressListener = l;
        return () => (progressListener = null);
      },
      onWall: (l: (w: WallEvent) => void) => {
        wallListener = l;
        return () => (wallListener = null);
      },
    },
    webview: { onOpenNewWindow: none },
    reloadGate: { onBlocked: none, markUserNavigation: () => Promise.resolve() },
    byok: { status: () => Promise.resolve({ hasKey, envKey: false }), save: () => Promise.resolve(), clear: () => Promise.resolve() },
    safebrowsing: { status: () => Promise.resolve({ hasKey: false }), save: () => Promise.resolve(), clear: () => Promise.resolve() },
    workspaceLock: { status: async () => ({ hasPin: true, locked: [] }), lock: async () => undefined },
  });
  const column = createAppColumn({ storage });
  await mount(createElement(AppColumn, { column }));
  await settle();
  const started = Date.now();
  while (column.workspaces[0]?.status !== 'ready' && Date.now() - started < 1500) await realWait(10);
  assert.equal(column.workspaces[0]?.status, 'ready', 'the first workspace never drew, so nothing below proves anything');
  return column;
}

/** Waits out the guard's and the corner buttons' 250 ms re-read of the column. */
const poll = async (): Promise<void> => {
  await realWait(320);
  await settle();
};

/** Opens a web page in workspace `index` and plays Electron's `<webview>` reporting its guest `guestId`. */
async function openPage(column: WorkspaceColumnHandle, index: number, id: string, url: string, guestId: number): Promise<void> {
  await act(async () => void column.workspaces[index]!.addPanel(WEB_VIEW, { id, params: { url } }));
  await settle();
  const started = Date.now();
  let webview: Element | undefined;
  while (!(webview = [...document.querySelectorAll('webview')].find((w) => w.getAttribute('src') === url)) && Date.now() - started < 1500) await realWait(10);
  assert.ok(webview, `the page ${url} never drew its webview`);
  Object.assign(webview, { getWebContentsId: () => guestId });
  await act(async () => void webview!.dispatchEvent(new window.Event('dom-ready')));
  await settle();
}

const q = (selector: string): Element | null => document.querySelector(selector);
const toast = (): HTMLElement | null => q('[data-notice^="task-cue-"]') as HTMLElement | null;
const pillOf = (name: string): HTMLElement | undefined =>
  [...document.querySelectorAll<HTMLElement>('[data-space-pill]')].find((p) => p.querySelector('[data-space-pill-name]')?.textContent === name);

/** Where the Other space is in the column. */
const otherAt = (column: WorkspaceColumnHandle): number => column.workspaces.findIndex((w) => w.id === 'other');

/** Starts a task on a page in space `index` (Other, out of view, unless the test scrolls there). */
async function startTask(column: WorkspaceColumnHandle, index: number, goal = 'find the cheapest room'): Promise<void> {
  await openPage(column, index, `page-${index}`, `https://s${index}.example/`, 60 + index);
  await act(async () => requestGoal(`page-${index}`, goal));
  await settle();
  assert.equal(starts.length, 1, 'the task started');
  await poll();
}

const answer = async (text: string): Promise<void> => {
  await act(async () => progressListener?.({ turn: 1, action: { type: 'done', value: text }, digestSummary: { url: 'https://s1.example/', title: 'S', elementCount: 1 } }));
  await act(async () => endRun('done'));
  await poll();
};

test('TC1 a task that ends in a space out of view dots its pill and offers Go to space; going there clears both', async () => {
  const column = await mountColumn();
  await startTask(column, otherAt(column));
  assert.ok(pillOf('Other'), 'the row draws the pill for the other space, so the checks below can see a dot');
  assert.equal(pillOf('Other')!.getAttribute('data-space-cue'), null, 'no dot while the task works');
  assert.equal(toast(), null, 'and no toast');

  await answer('Casa Azul, 84 euros a night');
  assert.equal(pillOf('Other')!.getAttribute('data-space-cue'), 'done');
  assert.ok(pillOf('Other')!.querySelector('[data-space-cue-dot="done"]'), 'the pill draws the dot');
  assert.match(pillOf('Other')!.getAttribute('aria-label') ?? '', /task done/, 'a screen reader hears it too');
  assert.match(toast()?.textContent ?? '', /Task done in Other: Casa Azul, 84 euros a night/);
  assert.equal(document.activeElement?.closest('[data-notices]'), null, 'the toast does not take the keyboard');

  await act(async () => (toast()!.querySelector('[data-notice-action]') as HTMLElement).click());
  await poll();
  assert.equal(column.current, otherAt(column), 'Go to space opens the task\'s space');
  assert.equal(spaceCues().size, 0, 'the mark is cleared');
  assert.equal(toast(), null);
  assert.ok(pillOf('Home'), 'positive control: the row is still drawn');
  assert.equal(pillOf('Home')!.getAttribute('data-space-cue'), null);
});

test('TC2 a task that ends in the space in view gets no dot and no toast', async () => {
  const column = await mountColumn();
  await startTask(column, 0);
  await answer('done here');
  assert.equal(spaceCues().size, 0);
  assert.equal(toast(), null);
});

test('TC3 a task out of view that waits on the person shows an amber mark and a toast that stays, gone once it resumes; a stop says nothing', async () => {
  const column = await mountColumn();
  await startTask(column, otherAt(column));
  await act(async () => wallListener?.({ type: 'wall-detected', kind: 'login', reason: 'password field', url: 'https://s1.example/login' }));
  await poll();
  assert.equal(pillOf('Other')!.getAttribute('data-space-cue'), 'needs');
  assert.match(toast()?.textContent ?? '', /A task in Other needs you to sign in/);
  await realWait(10_200);
  assert.ok(toast(), 'still there past the 10 s a plain toast gets');

  await act(async () => wallListener?.({ type: 'wall-resumed', kind: 'login', url: 'https://s1.example/' }));
  await poll();
  assert.equal(spaceCues().size, 0, 'the mark goes when the task moves on');
  assert.equal(toast(), null);

  await act(async () => endRun('stopped'));
  await poll();
  assert.equal(spaceCues().size, 0, 'a task the person stopped is not announced');
  assert.equal(toast(), null);
});

test('TC4 a task out of view that could not finish says so', async () => {
  const column = await mountColumn();
  await startTask(column, otherAt(column));
  await act(async () => endRun('stuck'));
  await poll();
  assert.equal(spaceCues().get('other'), 'done');
  assert.match(toast()?.textContent ?? '', /Task in Other couldn't finish/);
});

test('TC5 the toast quotes the answer\'s first line, cut to one line', () => {
  assert.equal(oneLine('Soup of the day\nCaesar salad\nFish tacos'), 'Soup of the day');
  assert.equal(oneLine('\n\n  Casa Azul,   84 a night.\n\nIt has a pool'), 'Casa Azul, 84 a night.');
  const long = oneLine('a '.repeat(200));
  assert.equal(long.length, ANSWER_CHARS);
  assert.ok(long.endsWith('…'));
});

test('TC6 the done toast hides after 10 s while the dot stays', async () => {
  const column = await mountColumn();
  await startTask(column, otherAt(column));
  await answer('Casa Azul');
  assert.ok(toast(), 'positive control: the toast shows');
  await realWait(10_300);
  await settle();
  assert.equal(toast(), null, 'gone after 10 s');
  assert.equal(pillOf('Other')!.getAttribute('data-space-cue'), 'done', 'the dot stays until the space is opened');
});

test('TC7 opening the space clears an amber mark and its toast that stays', async () => {
  const column = await mountColumn();
  await startTask(column, otherAt(column));
  await act(async () => wallListener?.({ type: 'wall-detected', kind: 'challenge', reason: 'captcha', url: 'https://s1.example/' }));
  await poll();
  assert.equal(spaceCues().get('other'), 'needs');
  assert.match(toast()?.textContent ?? '', /needs you to finish a check/);
  await act(async () => void column.scrollTo(otherAt(column)));
  await poll();
  assert.equal(spaceCues().size, 0);
  assert.equal(toast(), null);
  await act(async () => endRun('stopped'));
});

test('TC8 a task that ends while it waits turns the amber mark to done; one stopped while it waits clears it', async () => {
  const column = await mountColumn();
  await startTask(column, otherAt(column));
  await act(async () => wallListener?.({ type: 'wall-detected', kind: 'login', reason: 'password field', url: 'https://s1.example/login' }));
  await poll();
  assert.equal(spaceCues().get('other'), 'needs', 'positive control: amber while it waits');
  await act(async () => endRun('stuck'));
  await poll();
  assert.equal(spaceCues().get('other'), 'done');
  assert.match(toast()?.textContent ?? '', /couldn't finish/);
  assert.equal(document.querySelectorAll('[data-notice^="task-cue-"]').length, 1, 'one toast for the task, not two');
});

test('TC9 a stop while the task waits clears the amber mark and its toast', async () => {
  const column = await mountColumn();
  await startTask(column, otherAt(column));
  await act(async () => wallListener?.({ type: 'wall-detected', kind: 'login', reason: 'password field', url: 'https://s1.example/login' }));
  await poll();
  assert.equal(spaceCues().get('other'), 'needs', 'positive control');
  await act(async () => endRun('stopped'));
  await poll();
  assert.equal(spaceCues().size, 0);
  assert.equal(toast(), null);
});

test('TC10 a page moved to another space before its task ends marks the space it is in now', async () => {
  const column = await mountColumn();
  await startTask(column, otherAt(column));
  const third = await act(async () => column.addWorkspace({ name: 'Third' }));
  await poll();
  await act(async () => void column.movePanel(otherAt(column), `page-${otherAt(column)}`, third));
  await settle();
  await act(async () => endRun('stuck'));
  await poll();
  assert.equal(spaceCues().get(third.id), 'done');
  assert.equal(spaceCues().has('other'), false, 'not the space it left');
  assert.match(toast()?.textContent ?? '', /Task in Third couldn't finish/);
});

test('TC11 a space removed while its task runs gets no toast, and its mark cannot linger', async () => {
  const column = await mountColumn();
  await startTask(column, otherAt(column));
  await act(async () => void column.removeWorkspace(otherAt(column)));
  await settle();
  await act(async () => endRun('stuck'));
  await poll();
  assert.equal(toast(), null, 'no toast naming a space that is gone');
  assert.equal(spaceCues().size, 0);
});
