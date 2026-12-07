/**
 * TiamatBrowser on the phonux-app shell: mounts the copied front page (jsdom, React `act`) with a recording fake
 * bridge and drives a web panel the way a person does, from History's "New view" through the new page to a live
 * page and an acting-loop run. The harness import must stay FIRST: it installs the jsdom globals MUI, motion and
 * react-dom/client read at load. createElement, not JSX, keeps this a .ts file the runner picks up.
 */

import { bridgeLog, callsTo, change, cleanup, click, installFakeBridge, mount, realWait, settle } from './support/dom-harness.js';
import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { act, createElement } from 'react';
import { appRow, rowDrawn } from './support/app-row.js';
import { closeSettingsPopup, openSettingsPopup } from '../client/src/app/settings/settingsPopup.js';
import type { WorkspaceHandle } from 'phonux';
import { workspaceStorage } from '../client/src/app/panels/workspaceStorage.js';
import { describeActStatus, lastRunIssue } from '../addons/assistant/renderer/ActStatusBar.js';
import { keyStatusMessage } from '../addons/assistant/renderer/KeyBox.js';
import { adventuresMessage } from '../addons/assistant/renderer/FreeAdventuresSection.js';
import { SIGN_IN_REQUIRED_MESSAGE } from '../addons/assistant/act/allowance-messages.js';
import { safeBrowsingStatusMessage } from '../client/src/tiamatbrowser/SafeBrowsingKeySection.js';
import { shouldShowPlaceholder } from '../client/src/tiamatbrowser/LiveWebview.js';
import type { RunProgress } from '../client/src/bridge.js';
import type { WallEvent } from '../addons/assistant/renderer/assistantTypes.js';
import { paramsOf, WEB_VIEW } from '../client/src/tiamatbrowser/webPanelModel.js';
import { describeWall } from '../addons/assistant/renderer/assistant/describeWall.js';
import LiveWebview from '../client/src/tiamatbrowser/LiveWebview.js';
import { rememberPage, resetWebPanelPagesForTests, withLastPages } from '../client/src/tiamatbrowser/webPanelPages.js';
import { formatReceiptAction } from '../addons/assistant/renderer/ActReceipt.js';
import { resetActRunsForTests } from '../addons/assistant/renderer/actRuns.js';
import { resetFailureReportForTests } from '../addons/assistant/renderer/FailureReport.js';
import { refreshAiKey, resetAiKeyForTests } from '../addons/assistant/renderer/aiKey.js';
import { prefs } from '../client/src/app/prefs/store.js';
import { addressTaskAccepted } from '../client/src/tiamatbrowser/addressTaskPref.js';
import { describeRunOutcome } from '../addons/assistant/renderer/AssistantPanel.js';
import { describeStep, stepCount } from '../addons/assistant/renderer/assistant/describeStep.js';
import { fieldHint } from '../addons/assistant/renderer/assistant/AssistantFooter.js';
import { holdFocus } from '../addons/assistant/renderer/assistant/holdFocus.js';
import { resetPageAssistantsForTests } from '../addons/assistant/renderer/assistant/pageAssistants.js';
import { setSearchEngineChoice } from '../client/src/tiamatbrowser/search/searchEnginePref.js';
import { getReaderByDefault, resetReaderByDefaultForTests } from '../client/src/tiamatbrowser/reader/readerDefault.js';
import { ARTICLE_HTML, ARTICLE_URL, LISTING_HTML } from './fixtures/reader-article.js';
import type { BrowserCommand, BrowserCommandEvent } from '../src/browser-commands.js';
import type { DownloadInfo } from '../src/download-types.js';

afterEach(async () => {
  await cleanup();
  resetWebPanelPagesForTests();
  resetActRunsForTests();
  resetPageAssistantsForTests();
  resetFailureReportForTests();
  resetAiKeyForTests();
  resetReaderByDefaultForTests();
  setSearchEngineChoice(null);
  prefs.set(addressTaskAccepted, null);
});

const q = (selector: string, root: ParentNode = document): HTMLElement | null => root.querySelector<HTMLElement>(selector);
const qa = (selector: string, root: ParentNode = document): HTMLElement[] => [...root.querySelectorAll<HTMLElement>(selector)];

type Listener<T> = (info: T) => void;

/** The members TiamatBrowser's web panel adds to the shell's bridge, recording into the same log, with hooks to fire main-process events. */
function installTiamatBrowserBridge(
  options: {
    runResult?: Promise<'done' | 'stuck' | 'stopped'>;
    hasKey?: boolean;
    disk?: { workspace: unknown };
    allowance?: { configured: boolean; signedIn: boolean; guest?: boolean; shareDomains?: boolean; adventuresLeft: number | null; providers: Array<'apple' | 'google' | 'email'> };
    reportFails?: boolean;
    successRate?: { rate: number; adventures: number; days: number } | null;
  } = {},
) {
  const key = { hasKey: options.hasKey ?? true };
  installFakeBridge();
  const record = (name: string, args: unknown[]) => bridgeLog.push({ name, args } as (typeof bridgeLog)[number]);
  const openWindow = new Set<Listener<{ sourceWebContentsId: number; url: string }>>();
  const blocked = new Set<Listener<{ pageId: number; count: number }>>();
  const progress = new Set<Listener<RunProgress>>();
  const walls = new Set<Listener<WallEvent>>();
  const focuses = new Set<Listener<{ webContentsId: number; label: string | null }>>();
  const runViews = new Set<Listener<{ panelWebContentsId: number; open: boolean; url?: string }>>();
  const commands = new Set<Listener<BrowserCommandEvent>>();
  const downloads = new Set<Listener<DownloadInfo>>();
  const subscribe =
    <T>(set: Set<Listener<T>>) =>
    (l: Listener<T>) => {
      set.add(l);
      return () => set.delete(l);
    };
  Object.assign((window as unknown as { phonuxApp: object }).phonuxApp, {
    addons: { list: async () => ['assistant'], on: (channel: string, l: Listener<never>) => (channel === 'panel-focus' ? subscribe(focuses)(l as Listener<{ webContentsId: number; label: string | null }>) : () => {}) },
    guest: { preloadPath: () => Promise.resolve('/preload/human-action.cjs') },
    act: { start: (...args: unknown[]) => {
        record('act.start', args);
        return options.runResult ?? Promise.resolve('done');
      },
      cancel: (...args: unknown[]) => {
        record('act.cancel', args);
        return Promise.resolve();
      },
      onProgress: subscribe(progress),
      onWall: subscribe(walls),
      onRunView: subscribe(runViews),
    },
    webview: { onOpenNewWindow: subscribe(openWindow), setZoom: (...args: unknown[]) => record('webview.setZoom', args) },
    browser: { onCommand: subscribe(commands) },
    downloads: { onChanged: subscribe(downloads), list: () => Promise.resolve([]) },
    reloadGate: {
      onBlocked: subscribe(blocked),
      markUserNavigation: (...args: unknown[]) => {
        record('reloadGate.markUserNavigation', args);
        return Promise.resolve();
      },
    },
    byok: { status: () => Promise.resolve({ hasKey: key.hasKey, envKey: false }), save: () => Promise.resolve(), clear: () => Promise.resolve() },
    ...(options.allowance
      ? {
          allowance: {
            status: () => Promise.resolve({ ...options.allowance }),
            signIn: (...args: unknown[]) => {
              record('allowance.signIn', args);
              return Promise.resolve({ configured: true, signedIn: true, adventuresLeft: 25, providers: ['apple', 'google', 'email'] as Array<'apple' | 'google' | 'email'> });
            },
            emailStart: (...args: unknown[]) => {
              record('allowance.emailStart', args);
              return Promise.resolve();
            },
            emailFinish: (...args: unknown[]) => {
              record('allowance.emailFinish', args);
              return args[1] === '123456'
                ? Promise.resolve({ configured: true, signedIn: true, adventuresLeft: 25, providers: ['apple', 'google', 'email'] as Array<'apple' | 'google' | 'email'> })
                : Promise.reject(new Error("Error invoking remote method 'allowance:email-finish': Error: That code is not right. Check the email and try again."));
            },
            signOut: () => Promise.resolve({ configured: true, signedIn: false, adventuresLeft: null, providers: ['apple', 'google', 'email'] as Array<'apple' | 'google' | 'email'> }),
            outcome: (...args: unknown[]) => {
              record('allowance.outcome', args);
              return Promise.resolve();
            },
            report: (...args: unknown[]) => {
              record('allowance.report', args);
              return options.reportFails
                ? Promise.reject(new Error("Error invoking remote method 'allowance:report': Error: This computer has sent too many reports today. Try again tomorrow."))
                : Promise.resolve();
            },
            setShareDomains: (...args: unknown[]) => {
              record('allowance.setShareDomains', args);
              return Promise.resolve({ ...options.allowance!, shareDomains: args[0] === true });
            },
            ...('successRate' in options ? { successRate: () => Promise.resolve(options.successRate ?? null) } : {}),
          },
        }
      : {}),
    safebrowsing: {
      status: () => Promise.resolve({ hasKey: false }),
      save: (...args: unknown[]) => {
        record('safebrowsing.save', args);
        return Promise.resolve();
      },
      clear: (...args: unknown[]) => {
        record('safebrowsing.clear', args);
        return Promise.resolve();
      },
    },
  });
  // The saved panel row, which outlives a mount the way the main process's file outlives the window.
  const disk = options.disk;
  if (disk) {
    Object.assign((window as unknown as { phonuxApp: object }).phonuxApp, {
      workspace: {
        load: () => Promise.resolve(disk.workspace ?? null),
        save: (state: unknown) => {
          disk.workspace = state;
          return Promise.resolve();
        },
      },
    });
  }
  const fire = async <T>(set: Set<Listener<T>>, info: T) => {
    await act(async () => {
      for (const l of [...set]) l(info);
    });
  };
  return {
    openNewWindow: (info: { sourceWebContentsId: number; url: string }) => fire(openWindow, info),
    block: (info: { pageId: number; count: number }) => fire(blocked, info),
    progress: (p: RunProgress) => fire(progress, p),
    wall: (w: WallEvent) => fire(walls, w),
    focus: (info: { webContentsId: number; label: string | null }) => fire(focuses, info),
    runView: (info: { panelWebContentsId: number; open: boolean; url?: string }) => fire(runViews, info),
    /** What the application menu or its shortcut sends: `webContentsId` is the page that had keyboard focus, if one did. */
    command: (command: BrowserCommand, webContentsId: number | null = null) => fire(commands, { command, webContentsId }),
    commandListeners: () => commands.size,
    /** A download the main process reports as started by the page `webContentsId`. */
    download: (id: number, webContentsId: number) =>
      fire(downloads, { id, url: 'https://files.example/a.zip', filename: 'a.zip', savePath: '/dl/a.zip', state: 'progressing', receivedBytes: 0, totalBytes: 9, webContentsId, startedAt: 0 }),
    /** What Settings does after a save or a clear: the key store changes, and every gated view hears of it. */
    setKey: async (hasKey: boolean) => {
      key.hasKey = hasKey;
      await act(async () => refreshAiKey());
      await settle();
    },
  };
}

async function mountPage(options: Parameters<typeof installTiamatBrowserBridge>[0] & { noticeAnswered?: boolean } = {}) {
  // The one-time notice before a first task from the new page has its own test; elsewhere the person has already said OK.
  prefs.set(addressTaskAccepted, options.noticeAnswered ?? true);
  const events = installTiamatBrowserBridge(options);
  // A fresh workspace per test, phone fit off because jsdom lays nothing out, as the app column would provide one.
  const { element, workspace } = appRow({ storage: workspaceStorage });
  const container = await mount(element);
  await rowDrawn(container);
  await settle();
  // An open Settings outlives a test: it is kept by workspace id, which is the same in each.
  await act(async () => closeSettingsPopup());
  mounted = workspace;
  await settle();
  assert.ok(q('[data-app-page]', container), 'the front page root never rendered, so nothing below proves anything');
  return { ...events, workspace };
}

let mounted: WorkspaceHandle;
/** Settings opens over the Workspace panel of the row mounted last, as the corner menu's Settings row opens it. */
const openSettings = (): Promise<void> => act(async () => openSettingsPopup(mounted));

/** The whole panel around `frame`: its header, which holds the page's title, address and Stop, sits outside the frame. */
const panelOf = (frame: HTMLElement): HTMLElement => frame.closest<HTMLElement>('[data-panel-root]')!;
/** The address the panel's header carries, shown on hovering its title. */
const headerUrl = (frame: HTMLElement): string | null => q('[data-web-panel-title]', panelOf(frame))?.getAttribute('title') ?? null;

/** Opens the rows the page bar's "..." brings up beneath it, and returns them. */
async function openPageMenu(frame: HTMLElement): Promise<HTMLElement> {
  await click(q('[data-page-bar] [aria-label="More options"]', panelOf(frame))!);
  await settle();
  const menu = q('[data-page-bar] [data-pill-rows]', panelOf(frame));
  assert.ok(menu, 'the "..." button opened the rows');
  return menu;
}

async function closePageMenu(menu: HTMLElement): Promise<void> {
  await act(async () => {
    menu.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  });
  await realWait(50);
}

/** Opens a web panel from History's floating button and returns its frame. */
async function openWebPanel(): Promise<HTMLElement> {
  const before = qa('[data-extra-webview]').length;
  await act(async () => closeSettingsPopup()); // Settings covers the New view button
  await settle();
  await click(q('[aria-label="New view"]')!);
  await realWait(50);
  const frames = qa('[data-extra-webview]');
  assert.equal(frames.length, before + 1, 'New view opened one web panel');
  return frames.at(-1)!;
}

/** Types into the new page's field and takes a reading: with a `goal`, the task ("Do it for me"); else what Enter does with `website`. */
async function submitCompose(frame: HTMLElement, website: string, goal = ''): Promise<void> {
  await change(q('[data-new-page-field]', frame) as HTMLInputElement, goal || website);
  if (goal) await click(q('[data-new-page-choice="task"]', frame)!);
  else {
    await act(async () => {
      (q('form[data-compose-form]', frame) as HTMLFormElement).requestSubmit();
    });
  }
  await settle();
}

/** What Electron's `<webview>` does once its guest is ready: report its WebContents id and fire dom-ready. */
async function webviewReady(frame: HTMLElement, id: number): Promise<HTMLElement> {
  const el = q('webview', frame)!;
  Object.assign(el, { getWebContentsId: () => id });
  await act(async () => {
    el.dispatchEvent(new window.Event('dom-ready'));
  });
  await settle();
  return el;
}


/** What act.start was called with, less the Assistant's recent runs, which test/recent-runs.test.ts covers. */
function startArgs(i: number): unknown[] {
  const args = [...callsTo('act.start')[i]!.args];
  if (args[3] && typeof args[3] === 'object') {
    const { recentRuns: _recent, ...rest } = args[3] as Record<string, unknown>;
    args[3] = rest;
  }
  return args;
}

test('a new web panel opens on the new page, and an address loads it as a live page', async () => {
  await mountPage();
  const frame = await openWebPanel();
  assert.ok(q('[data-new-page]', frame), 'the new page first');
  assert.equal(q('webview', frame), null, 'no page before a website is given');

  await submitCompose(frame, 'example.com');
  assert.equal(q('[data-new-page]', frame), null, 'the new page gives way to the page');
  const webview = q('webview', frame);
  assert.ok(webview, 'a live webview is mounted');
  assert.equal(webview.getAttribute('src'), 'https://example.com');
  assert.equal(webview.getAttribute('partition'), 'persist:simplebrowser', 'the signed-in session partition');
  assert.equal(webview.getAttribute('preload'), '/preload/human-action.cjs');
  assert.equal(headerUrl(frame), 'https://example.com');
  assert.equal(q('[aria-label="Address"]', frame) === null, true, 'the address is in the header, not the frame');
  assert.equal(q('[data-web-panel-footer]', frame), null, 'the frame holds only the page');
  assert.ok(q('[data-web-panel-footer]', panelOf(frame)), 'the footer sits below it, in the panel');
  assert.equal(q('[data-footer-size]', panelOf(frame)), null, 'no width icons under the panel: they are in the menu');
  assert.equal(callsTo('act.start').length, 0, 'no goal, no run');
});

test('a task from the new page starts on the search engine\'s front page, and the task is not in the address', async () => {
  await mountPage();
  const frame = await openWebPanel();
  await submitCompose(frame, '', 'find the cheapest flight to Lisbon');
  assert.equal(q('webview', frame)!.getAttribute('src'), 'https://duckduckgo.com/', 'a task has no site of its own');
  await webviewReady(frame, 44);
  assert.deepEqual(startArgs(0), ['find the cheapest flight to Lisbon', 'https://duckduckgo.com/', 44, { allowSecrets: false, allowAdult: false, mode: 'fast' }]);
});

test('a goal waits for the panel\'s own webview, then runs the acting loop against it', async () => {
  let finish: (result: 'done') => void = () => {};
  const events = await mountPage({ runResult: new Promise((resolve) => (finish = resolve)) });
  const frame = await openWebPanel();
  await submitCompose(frame, 'example.com', 'subscribe to the newsletter');
  assert.equal(callsTo('act.start').length, 0, 'not before the webview reports its id: the run would fall back to a hidden window');

  await webviewReady(frame, 41);
  const starts = callsTo('act.start');
  assert.equal(starts.length, 1);
  assert.deepEqual(starts[0]!.args, ['subscribe to the newsletter', 'https://duckduckgo.com/', 41, { allowSecrets: false, allowAdult: false, mode: 'fast' }]);
  assert.ok(q('[aria-label="Stop run"]', panelOf(frame)), 'a run in flight offers Stop in the header');

  await events.progress({ turn: 1, digestSummary: { url: 'https://example.com/signup', title: 'Sign up', elementCount: 3 } });
  assert.equal(headerUrl(frame), 'https://example.com/signup', 'the address follows the run');
  await click(q('[aria-label="Stop run"]', panelOf(frame))!);
  assert.equal(callsTo('act.cancel').length, 1);

  await act(async () => finish('done'));
  assert.equal(q('[aria-label="Stop run"]', panelOf(frame)) === null, true, 'nothing to stop once the run ends');
  assert.equal(q('[data-act-badge]', frame)?.textContent, 'Done');
});

test('a wall mid-run asks the person to clear it, and the notice goes once it clears', async () => {
  let finish: (result: 'done') => void = () => {};
  const events = await mountPage({ runResult: new Promise((resolve) => (finish = resolve)) });
  const frame = await openWebPanel();
  await submitCompose(frame, 'example.com', 'check my orders');
  await webviewReady(frame, 41);
  await events.progress({ turn: 1, digestSummary: { url: 'https://example.com/login', title: 'Sign in', elementCount: 3 } });

  await events.wall({ type: 'wall-detected', kind: 'login', reason: 'password field', url: 'https://example.com/login' });
  assert.equal(q('[data-act-notice]', frame)?.textContent, 'Sign in on the page to continue');
  assert.equal(headerUrl(frame), 'https://example.com/login', 'the header still carries the address');

  await events.wall({ type: 'wall-resumed', kind: 'login', url: 'https://example.com/orders' });
  assert.equal(q('[data-act-notice]', frame), null);
  await act(async () => finish('done'));
});

test('describeWall words each wall state', () => {
  assert.equal(describeWall(null), null);
  assert.equal(describeWall({ type: 'wall-detected', kind: 'challenge', reason: 'captcha', url: '' }), 'Complete the check on the page to continue');
  assert.equal(describeWall({ type: 'wall-resumed', kind: 'challenge', url: '' }), null);
  assert.equal(describeWall({ type: 'wall-timeout', kind: 'login', url: '' }), 'Gave up waiting for the page to clear');
});

test('a goal for a page already open starts from wherever the page has navigated to', async () => {
  await mountPage();
  const frame = await openWebPanel();
  await submitCompose(frame, 'example.com');
  const webview = await webviewReady(frame, 5);
  await act(async () => {
    webview.dispatchEvent(Object.assign(new window.Event('did-navigate'), { url: 'https://example.com/pricing' }));
  });
  await sendAssistantGoal(await giveTask(frame), 'compare the plans');
  await settle();
  const starts = callsTo('act.start');
  assert.equal(starts.length, 1);
  assert.deepEqual(starts[0]!.args, ['compare the plans', 'https://example.com/pricing', 5, { allowSecrets: false, allowAdult: false, mode: 'fast' }]);
});

test('a panel parked into History and brought back reopens at the page it had navigated to', async () => {
  const { workspace } = await mountPage();
  const frame = await openWebPanel();
  await submitCompose(frame, 'example.com');
  const webview = await webviewReady(frame, 5);
  await act(async () => {
    webview.dispatchEvent(Object.assign(new window.Event('did-navigate'), { url: 'https://example.com/pricing' }));
  });
  await settle();
  const [panel] = workspace.panels.list().filter((h) => h.templateId === 'web');
  assert.ok(panel, 'the web panel is in the workspace');

  await act(async () => {
    panel.hide('person');
  });
  await realWait(800); // the panel animates out of the row
  assert.equal(qa('webview').length, 0, 'parking unmounted the page');

  await act(async () => {
    panel.show('person');
  });
  await realWait(50);
  await settle();
  const back = qa('webview');
  assert.equal(back.length, 1, 'the panel came back with its page');
  assert.equal(back[0]!.getAttribute('src'), 'https://example.com/pricing');
  assert.equal(headerUrl(back[0]!.closest<HTMLElement>('[data-extra-webview]')!), 'https://example.com/pricing');
});

/** Waits for the workspace's save, which follows a change after a pause, to put `pattern` on disk; a loaded machine saves later than any fixed wait. A save that never comes fails the assertion that follows. */
async function waitForSave(disk: { workspace: unknown }, pattern: RegExp): Promise<void> {
  for (const until = Date.now() + 15_000; Date.now() < until && !pattern.test(JSON.stringify(disk.workspace)); ) await realWait(50);
}

test('after a restart a panel reopens at the page it had navigated to', async () => {
  const disk: { workspace: unknown } = { workspace: null };
  await mountPage({ disk });
  const frame = await openWebPanel();
  await submitCompose(frame, 'example.com');
  const webview = await webviewReady(frame, 5);
  await act(async () => {
    webview.dispatchEvent(Object.assign(new window.Event('did-navigate'), { url: 'https://example.com/pricing' }));
    // The new page's title renames the panel, which is a change the workspace saves.
    webview.dispatchEvent(Object.assign(new window.Event('page-title-updated'), { title: 'Pricing' }));
  });
  await waitForSave(disk, /"url":"https:\/\/example\.com\/pricing"/);
  assert.match(JSON.stringify(disk.workspace), /"url":"https:\/\/example\.com\/pricing"/, 'the saved row holds the page the panel got to');

  // A restart: nothing in memory survives, only the saved row.
  await cleanup();
  resetWebPanelPagesForTests();
  await mountPage({ disk });
  await realWait(50);
  await settle();
  const back = qa('webview');
  assert.equal(back.length, 1, 'the restored panel shows its page');
  assert.equal(back[0]!.getAttribute('src'), 'https://example.com/pricing');
});

test('a guest\'s about:blank hop before its first page is neither remembered nor shown as the page', async () => {
  const disk: { workspace: unknown } = { workspace: null };
  await mountPage({ disk });
  const frame = await openWebPanel();
  await submitCompose(frame, 'example.com');
  const webview = await webviewReady(frame, 5);
  const wrapper = webview.parentElement!;
  // The main process attaches the guest without a src and loads the page once its identity is armed, so the guest
  // reports about:blank first.
  Object.assign(webview, { getURL: () => 'about:blank' });
  await act(async () => {
    webview.dispatchEvent(Object.assign(new window.Event('did-navigate'), { url: 'about:blank' }));
    webview.dispatchEvent(new window.Event('did-finish-load'));
  });
  await settle();
  assert.equal(wrapper.getAttribute('data-webview-ready'), null, 'a blank guest is not a ready page');
  assert.equal(headerUrl(frame), 'https://example.com', 'the address keeps the page the panel is for');

  Object.assign(webview, { getURL: () => 'https://example.com/' });
  await act(async () => {
    webview.dispatchEvent(Object.assign(new window.Event('did-navigate'), { url: 'https://example.com/' }));
    webview.dispatchEvent(new window.Event('did-finish-load'));
  });
  await settle();
  assert.equal(wrapper.getAttribute('data-webview-ready'), 'true', 'the real page is ready');

  // Had about:blank been remembered, a save in between would have put it in the row.
  await act(async () => {
    webview.dispatchEvent(Object.assign(new window.Event('page-title-updated'), { title: 'Example' }));
  });
  await waitForSave(disk, /"url":"https:\/\/example\.com\/"/);
  assert.match(JSON.stringify(disk.workspace), /"url":"https:\/\/example\.com\/"/, 'the saved row holds the real page');
  assert.doesNotMatch(JSON.stringify(disk.workspace), /about:blank/, 'about:blank was never a page to come back to');
});

test('a frame inside the page navigating is neither shown nor saved as the panel\'s page; the page\'s own in-page move is', async () => {
  const disk: { workspace: unknown } = { workspace: null };
  await mountPage({ disk });
  const frame = await openWebPanel();
  await submitCompose(frame, 'example.com');
  const webview = await webviewReady(frame, 5);
  const iframeUrl = 'https://news.google.com/swg/ui/v1/serviceiframe?_=1&publicationId=x';
  await act(async () => {
    webview.dispatchEvent(Object.assign(new window.Event('did-navigate'), { url: 'https://example.com/recipes' }));
    // A sign-in or ad iframe changing its own hash fires did-navigate-in-page on the webview too, flagged as a subframe.
    webview.dispatchEvent(Object.assign(new window.Event('did-navigate-in-page'), { url: iframeUrl, isMainFrame: false }));
    webview.dispatchEvent(Object.assign(new window.Event('page-title-updated'), { title: 'Recipes' }));
  });
  await waitForSave(disk, /"url":"https:\/\/example\.com\/recipes"/);
  assert.equal(headerUrl(frame), 'https://example.com/recipes', 'the address stays on the page');
  assert.match(JSON.stringify(disk.workspace), /"url":"https:\/\/example\.com\/recipes"/, 'the saved row holds the page');
  assert.doesNotMatch(JSON.stringify(disk.workspace), /serviceiframe/, 'the frame\'s address never reached the saved row');

  await act(async () => {
    webview.dispatchEvent(Object.assign(new window.Event('did-navigate-in-page'), { url: 'https://example.com/recipes#tacos', isMainFrame: true }));
    webview.dispatchEvent(Object.assign(new window.Event('page-title-updated'), { title: 'Tacos' }));
  });
  await waitForSave(disk, /recipes#tacos/);
  assert.equal(headerUrl(frame), 'https://example.com/recipes#tacos', 'the page\'s own in-page move still counts');
  assert.match(JSON.stringify(disk.workspace), /recipes#tacos/, 'and is saved');
});

test('rememberPage itself keeps only web pages, so a blank hop never reaches a saved row', () => {
  const state = { panels: [{ view: WEB_VIEW, key: 'p1', params: { url: 'https://example.com' } }] } as never;
  rememberPage('p1', 'about:blank');
  assert.deepEqual(withLastPages(state), state, 'about:blank left the row alone');
  rememberPage('p1', 'https://example.com/pricing');
  assert.match(JSON.stringify(withLastPages(state)), /example\.com\/pricing/, 'a web page is kept');
});

test('a link this page opens in a new window becomes a new web panel; one from another page does not', async () => {
  const events = await mountPage();
  const frame = await openWebPanel();
  await submitCompose(frame, 'example.com');
  await webviewReady(frame, 7);

  await events.openNewWindow({ sourceWebContentsId: 99, url: 'https://elsewhere.example/' });
  await realWait(50);
  assert.equal(qa('[data-extra-webview]').length, 1, 'another page\'s window is not this panel\'s to open');

  await events.openNewWindow({ sourceWebContentsId: 7, url: 'https://example.com/popup' });
  await realWait(50);
  const frames = qa('[data-extra-webview]');
  assert.equal(frames.length, 2, 'one new panel');
  const opened = frames.find((f) => f !== frame)!;
  assert.equal(q('webview', opened)?.getAttribute('src'), 'https://example.com/popup', 'it opens straight on the linked page, no new page');
});

test('a saved row whose url is not a web page restores without loading it, and a non-web new-window request opens no panel', async () => {
  // A tampered or corrupted workspace file must not put a file: or data: page in a webview.
  const disk: { workspace: unknown } = { workspace: null };
  await mountPage({ disk });
  const frame = await openWebPanel();
  await submitCompose(frame, 'example.com');
  const webview = await webviewReady(frame, 5);
  await act(async () => {
    webview.dispatchEvent(Object.assign(new window.Event('did-navigate'), { url: 'https://example.com/pricing' }));
    webview.dispatchEvent(Object.assign(new window.Event('page-title-updated'), { title: 'Pricing' }));
  });
  await waitForSave(disk, /"url":"https:\/\/example\.com\/pricing"/);
  const saved = JSON.stringify(disk.workspace);
  assert.match(saved, /"url":"https:\/\/example\.com\/pricing"/, 'positive control: the web url was saved');
  disk.workspace = JSON.parse(saved.replace('https://example.com/pricing', 'file:///etc/passwd'));

  await cleanup();
  resetWebPanelPagesForTests();
  const events = await mountPage({ disk });
  await realWait(50);
  await settle();
  for (const wv of qa('webview')) {
    assert.equal(wv.getAttribute('src'), 'about:blank', 'a non-web saved url never becomes a webview src');
  }
  const frames = qa('[data-extra-webview]');
  assert.equal(frames.length, 1, 'the panel itself is kept');

  const liveFrame = frames[0]!;
  if (!q('webview', liveFrame)) await submitCompose(liveFrame, 'example.com');
  await webviewReady(liveFrame, 5);
  await events.openNewWindow({ sourceWebContentsId: 5, url: 'data:text/html,<h1>fake login</h1>' });
  await events.openNewWindow({ sourceWebContentsId: 5, url: 'file:///etc/hostname' });
  await realWait(50);
  assert.equal(qa('[data-extra-webview]').length, 1, 'no panel for a data: or file: window');
  await events.openNewWindow({ sourceWebContentsId: 5, url: 'https://example.com/popup' });
  await realWait(50);
  assert.equal(qa('[data-extra-webview]').length, 2, 'positive control: an https window still opens a panel');
});

test('each layer filters a non-web url on its own: the saved-row reader and the webview element', async () => {
  // Two independent guards, so each is checked alone; the restore test above only shows that at least one holds.
  const row = (url: unknown) => ({ id: 'p1', view: WEB_VIEW, title: '', params: { url, goal: 'g' } }) as unknown as Parameters<typeof paramsOf>[0];
  assert.deepEqual(paramsOf(row('https://example.com/pricing')), { url: 'https://example.com/pricing', goal: 'g', allowSecrets: false, allowAdult: false }, 'positive control');
  for (const bad of ['file:///etc/passwd', 'data:text/html,<h1>x</h1>', 'javascript:alert(1)', 'about:blank', 42]) {
    assert.equal(paramsOf(row(bad)).url, undefined, `saved url ${String(bad)} is dropped`);
  }
  const ok = await mount(createElement(LiveWebview, { src: 'https://example.com/' }));
  assert.equal(q('webview', ok)?.getAttribute('src'), 'https://example.com/', 'positive control');
  const blocked = await mount(createElement(LiveWebview, { src: 'file:///etc/passwd' }));
  assert.equal(q('webview', blocked)?.getAttribute('src'), 'about:blank', 'the element never gets a non-web src');
});

test('the page title names the panel in History', async () => {
  await mountPage();
  const frame = await openWebPanel();
  await submitCompose(frame, 'example.com');
  const webview = q('webview', frame)!;
  await act(async () => {
    webview.dispatchEvent(Object.assign(new window.Event('page-title-updated'), { title: 'Example Domain', explicitSet: true }));
  });
  await realWait(50);
  assert.ok(
    // History opens on its thumbnail grid, whose tiles carry the name as their label; its list view shows it as row text.
    qa('[data-adventure-row], [data-workspace-tile]').some((row) => (row.textContent ?? '').includes('Example Domain')),
    'History lists the panel under its page title',
  );
});

test('the header shows the page title, and a click on it edits the full address', async () => {
  await mountPage();
  const frame = await openWebPanel();
  await submitCompose(frame, 'example.com');
  const webview = await webviewReady(frame, 9);
  const panel = panelOf(frame);
  await act(async () => {
    webview.dispatchEvent(Object.assign(new window.Event('page-title-updated'), { title: 'Example Domain', explicitSet: true }));
  });
  await realWait(50);
  assert.equal(q('[data-web-panel-title]', panel)?.textContent, 'Example Domain', 'the title, not the address');
  assert.equal(q('[data-web-panel-actions]', panel), null, 'no header buttons without a run');

  await click(q('[data-web-panel-title]', panel)!);
  const address = q('input[aria-label="Address"]', panel) as HTMLInputElement;
  assert.ok(address, 'a click opens the address for editing');
  assert.equal(address.value, 'https://example.com');
  await act(async () => {
    address.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  });
  assert.equal(q('input[aria-label="Address"]', panel) === null, true, 'Escape puts the title back');
  assert.equal(q('webview', frame)?.getAttribute('src'), 'https://example.com', 'and goes nowhere');

  await click(q('[data-web-panel-title]', panel)!);
  const again = q('input[aria-label="Address"]', panel) as HTMLInputElement;
  await change(again, 'example.org/about');
  await act(async () => {
    again.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  });
  await settle();
  assert.equal(q('webview', frame)?.getAttribute('src'), 'https://example.org/about', 'Enter goes to the typed address');
  assert.equal(q('input[aria-label="Address"]', panel) === null, true);
});

test('Find in page in the bar\'s menu opens the find row under the page, which finds and steps through the matches; the bar holds Reload', async () => {
  await mountPage();
  const frame = await openWebPanel();
  await submitCompose(frame, 'example.com');
  const webview = await webviewReady(frame, 10);
  const finds: [string, { forward?: boolean; findNext?: boolean }][] = [];
  let stops = 0;
  let reloads = 0;
  Object.assign(webview, {
    findInPage: (text: string, opts: { forward?: boolean; findNext?: boolean }) => finds.push([text, opts]),
    stopFindInPage: () => stops++,
    reload: () => reloads++,
  });
  assert.equal(q('input[aria-label="Find in page"]', panelOf(frame)), null, 'no find field until one is asked for');
  const findMenu = await openPageMenu(frame);
  await click(q('[aria-label="Find in page"]', findMenu)!);
  await realWait(450); // the menu fades out before the row takes the keyboard
  const footer = q('[data-web-panel-footer]', panelOf(frame))!;
  const field = q('input[aria-label="Find in page"]', footer) as HTMLInputElement;
  assert.ok(field, 'the footer has the find field');
  assert.equal(document.activeElement, field, 'with the keyboard in it');

  await change(field, 'plan');
  assert.deepEqual(finds.at(-1), ['plan', { forward: true, findNext: true }], 'typing starts a search');
  await act(async () => {
    webview.dispatchEvent(Object.assign(new window.Event('found-in-page'), { result: { activeMatchOrdinal: 1, matches: 3 } }));
  });
  assert.equal(q('[data-find-count]', footer)?.textContent, '1 of 3');
  await act(async () => {
    field.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  });
  assert.deepEqual(finds.at(-1), ['plan', { forward: true, findNext: false }], 'Enter steps to the next match');
  await click(q('[aria-label="Previous match"]', footer)!);
  assert.deepEqual(finds.at(-1), ['plan', { forward: false, findNext: false }], 'the up arrow steps back');
  await act(async () => {
    field.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  });
  assert.equal(field.value, '', 'Escape clears the field');
  assert.equal(stops, 1, 'and ends the search');
  assert.equal(q('[data-find-count]', footer), null);

  await change(field, 'plan');
  await click(q('[data-page-bar] [aria-label="Reload page"]', panelOf(frame))!);
  await realWait(400);
  assert.equal(reloads, 1, 'the bar\'s Reload reloads the page');
  await act(async () => {
    field.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  });
  assert.deepEqual(finds.at(-1), ['plan', { forward: true, findNext: true }], 'after a reload, Enter starts a new search');
  await act(async () => {
    field.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  });

  assert.equal(field.value, '', 'control: the first Escape cleared the field');
  await act(async () => {
    field.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  });
  assert.equal(q('input[aria-label="Find in page"]', panelOf(frame)), null, 'Escape on an empty field closes the row');
  assert.ok(q('[data-give-task]', panelOf(frame)), 'and "Give me a task" is back under the page');

  const menu = await openPageMenu(frame);
  assert.ok(q('[aria-label="Find in page"]', menu), 'the menu offers Find');
  assert.ok(q('[aria-label="Copy URL"]', menu), 'and Copy URL');
  assert.equal(q('[aria-label="Reload page"]', menu), null, 'Reload is on the bar, not in the menu');
  assert.equal(q('[aria-label="Reader view"]', menu), null, 'no reader item for a page not read as an article');
  // The panel's widths and fullscreen are the header's size control, not this menu.
  assert.equal(qa('[data-footer-size], [data-footer-fullscreen]', menu).length, 0, 'the menu holds only the page options');
  assert.ok(q('[data-panel-menu]', panelOf(frame)), 'the header holds the toolbar with the panel size control');
  await closePageMenu(menu);
});

test('blocked reloads show on the panel whose page they hit, and clear when that page navigates', async () => {
  const events = await mountPage();
  const frame = await openWebPanel();
  await submitCompose(frame, 'example.com');
  const webview = await webviewReady(frame, 12);

  await events.block({ pageId: 3, count: 2 });
  assert.equal(q('[data-reload-gate-blocked-count]', frame), null, 'another page\'s block');
  await events.block({ pageId: 12, count: 2 });
  assert.match(q('[data-reload-gate-blocked-count]', frame)?.textContent ?? '', /Blocked 2 attempts/);

  await act(async () => {
    webview.dispatchEvent(Object.assign(new window.Event('did-navigate'), { url: 'https://example.com/next' }));
  });
  assert.equal(q('[data-reload-gate-blocked-count]', frame), null, 'a navigation that got through clears it');
  assert.equal(headerUrl(frame), 'https://example.com/next');
});

test('a label the phone layout does not show is noted on the panel it names, dismissable, and cleared by a null label', async () => {
  const events = await mountPage();
  const frame = await openWebPanel();
  await submitCompose(frame, 'example.com');
  await webviewReady(frame, 12);

  await events.focus({ webContentsId: 3, label: 'Menu' });
  assert.equal(q('[data-focus-notice]', frame), null, 'another panel\'s notice');
  await events.focus({ webContentsId: 12, label: 'Pricing' });
  assert.match(q('[data-focus-notice]', frame)?.textContent ?? '', /“Pricing” is in use, which this layout doesn't show\./);

  await click(q('[data-focus-notice]', frame)!);
  assert.equal(q('[data-focus-notice]', frame), null, 'a tap dismisses it');
  await events.focus({ webContentsId: 12, label: 'Contact' });
  assert.ok(q('[data-focus-notice]', frame), 'a different label shows again');
  await events.focus({ webContentsId: 12, label: null });
  assert.equal(q('[data-focus-notice]', frame), null, 'a match or the run ending clears it');
});

test('a signed-out run shows its own view over the panel it names, then goes, and offers the page it ended on', async () => {
  const events = await mountPage();
  const frame = await openWebPanel();
  await submitCompose(frame, 'example.com');
  const own = await webviewReady(frame, 12);

  await events.runView({ panelWebContentsId: 3, open: true });
  assert.equal(q('[data-run-view]', frame), null, 'another panel\'s run');
  await events.runView({ panelWebContentsId: 12, open: true });
  const view = q('[data-run-view] webview', frame);
  assert.equal(view?.getAttribute('partition'), 'assistant-run', 'the view works in the run\'s session');
  assert.equal(own.getAttribute('partition'), 'persist:simplebrowser', 'the person\'s own page keeps its session under it');
  assert.equal(q('webview', frame), own, 'the person\'s page stays the panel\'s first view');
  assert.equal(qa('webview', frame).length, 2);
  const panels = qa('[data-extra-webview]').length;
  await events.openNewWindow({ sourceWebContentsId: 31, url: 'https://example.com/popup-from-the-run-view' });
  await realWait(50);
  assert.equal(qa('[data-extra-webview]').length, panels, 'a window the run\'s view opens is not the panel\'s to open');

  const ownPage = own.getAttribute('src');
  await events.runView({ panelWebContentsId: 12, open: false, url: 'https://example.com/where-it-ended' });
  assert.equal(q('[data-run-view]', frame), null, 'the view goes with the run');
  assert.equal(qa('webview', frame).length, 1);
  assert.equal(own.getAttribute('src'), ownPage, 'the person\'s page is where they left it');
  const button = q('[data-run-view-left] button', frame);
  assert.equal(button?.textContent, 'Open this page here');
  await click(button!);
  assert.equal(q('[data-run-view-left]', frame), null, 'taken up');
  assert.equal(q('webview', frame)?.getAttribute('src'), 'https://example.com/where-it-ended', 'the page loads in the person\'s own view');

  await events.runView({ panelWebContentsId: 12, open: false });
  assert.equal(q('[data-run-view-left]', frame), null, 'a run that ended on no web page offers nothing');
});

test('Settings holds the API key section beside upstream\'s own sections', async () => {
  await mountPage({ hasKey: false });
  await openSettings();
  await settle();
  assert.ok(q('[data-reduce-motion]'), 'one of upstream\'s own sections');
  assert.ok(q('[data-byok-section]'), 'TiamatBrowser\'s API key section');
  assert.equal(q('[data-byok-status]')?.textContent, keyStatusMessage(false));
});

test('Settings offers free adventures only in a build that has the server', async () => {
  await mountPage({ hasKey: false });
  await openSettings();
  await settle();
  assert.ok(q('[data-byok-section]'), 'the key section rendered, so the absence below is real');
  assert.equal(q('[data-free-adventures-section]'), null, 'no server configured: nothing about free adventures');
});

test('signing in for free adventures shows how many are left', async () => {
  const status = { configured: true, signedIn: false, adventuresLeft: null, providers: ['apple', 'google', 'email'] as Array<'apple' | 'google' | 'email'> };
  await mountPage({ hasKey: false, allowance: status });
  await openSettings();
  await settle();
  assert.equal(q('[data-free-adventures-status]')?.textContent, adventuresMessage(status));
  const labels = [...document.querySelectorAll('[data-free-adventures-section] button')].map((b) => b.textContent);
  assert.deepEqual(labels, ['Sign in with Apple', 'Sign in with Google', 'Email me a code']);
  const signIn = [...document.querySelectorAll('[data-free-adventures-section] button')].find((b) => b.textContent === 'Sign in with Apple') as HTMLElement;
  await click(signIn);
  await settle();
  assert.deepEqual(bridgeLog.filter((e) => e.name === 'allowance.signIn').map((e) => e.args), [['apple']]);
  assert.equal(q('[data-free-adventures-status]')?.textContent, 'Signed in. 25 free adventures left.');
});

test('signing in with an emailed code: the address, then the code, and a wrong code says why', async () => {
  await mountPage({ hasKey: false, allowance: { configured: true, signedIn: false, adventuresLeft: null, providers: ['email'] } });
  await openSettings();
  await settle();
  assert.equal(q('[data-free-adventures-section] button')?.textContent, 'Email me a code', 'only email is offered');
  const form = q('[data-free-adventures-email]') as HTMLFormElement;
  await change(q('input[aria-label="Email for sign-in"]') as HTMLInputElement, 'joe@example.com');
  await act(async () => form.requestSubmit());
  await settle();
  assert.deepEqual(bridgeLog.filter((e) => e.name === 'allowance.emailStart').map((e) => e.args), [['joe@example.com']]);
  assert.match(q('[data-free-adventures-message]')?.textContent ?? '', /sent a code to joe@example.com/);

  await change(q('input[aria-label="Sign-in code"]') as HTMLInputElement, '000000');
  await act(async () => form.requestSubmit());
  await settle();
  assert.equal(q('[data-free-adventures-message]')?.textContent, 'That code is not right. Check the email and try again.');
  await change(q('input[aria-label="Sign-in code"]') as HTMLInputElement, '123456');
  await act(async () => form.requestSubmit());
  await settle();
  assert.deepEqual(bridgeLog.filter((e) => e.name === 'allowance.emailFinish').map((e) => e.args).at(-1), ['joe@example.com', '123456']);
  assert.equal(q('[data-free-adventures-status]')?.textContent, 'Signed in. 25 free adventures left.');
});

/** Waits for a closing MUI dialog's exit transition to take it out of the page. */
async function gone(selector: string, ms = 2000): Promise<boolean> {
  for (let waited = 0; waited < ms; waited += 50) {
    if (q(selector) === null) return true;
    await act(async () => realWait(50));
  }
  return false;
}

test('a guest sees how many adventures are left before signing in', async () => {
  const guest = { configured: true, signedIn: false, guest: true, adventuresLeft: 2, providers: ['apple', 'email'] as Array<'apple' | 'google' | 'email'> };
  assert.equal(adventuresMessage(guest), 'Trying adventures as a guest: 2 left. Sign in to get more.');
  assert.equal(adventuresMessage({ ...guest, adventuresLeft: 1 }), 'Trying adventures as a guest: 1 left. Sign in to get more.');
  assert.equal(adventuresMessage({ ...guest, adventuresLeft: 0 }), 'Your guest adventures are used up. Sign in to keep using adventures.');
  await mountPage({ hasKey: false, allowance: guest });
  await openSettings();
  await settle();
  assert.equal(q('[data-free-adventures-status]')?.textContent, adventuresMessage(guest));
  assert.ok(qa('[data-free-adventures-section] button').some((b) => b.textContent === 'Sign in with Apple'), 'a guest is still offered the sign-in');
});

test('an adventure that ends because a guest ran out pops up the sign-in, and signing in closes it', async () => {
  let finish: (result: 'stuck') => void = () => {};
  const guest = { configured: true, signedIn: false, guest: true, adventuresLeft: 0, providers: ['apple', 'email'] as Array<'apple' | 'google' | 'email'> };
  const events = await mountPage({ runResult: new Promise((resolve) => (finish = resolve)), allowance: guest });
  const assistant = await openAssistant();
  await sendAssistantGoal(assistant, 'find the opening hours');
  await webviewReady(qa('[data-extra-webview]')[0]!, 21);
  assert.ok(q('[data-sign-in-prompt]') === null, 'no prompt while the run works');
  await events.progress({ turn: 1, error: SIGN_IN_REQUIRED_MESSAGE, stuckReason: 'error', digestSummary: { url: 'https://example.com/', title: 'Example', elementCount: 3 } });
  await act(async () => finish('stuck'));
  await settle();
  assert.equal(q('[data-assistant-outcome]', assistant)?.textContent, SIGN_IN_REQUIRED_MESSAGE);
  const prompt = q('[data-sign-in-prompt]');
  assert.ok(prompt, 'the sign-in pops up');
  assert.match(prompt!.textContent ?? '', /Sign in to keep using adventures/);
  assert.ok(qa('button', prompt!).some((b) => b.textContent === 'Sign in with Apple'));

  await click(qa('button', prompt!).find((b) => b.textContent === 'Sign in with Apple')!);
  await settle();
  assert.deepEqual(bridgeLog.filter((e) => e.name === 'allowance.signIn').map((e) => e.args), [['apple']]);
  assert.ok(await gone('[data-sign-in-prompt]'), 'signing in closes it');
});

test('Not now closes the sign-in pop-up for that run', async () => {
  let finish: (result: 'stuck') => void = () => {};
  const guest = { configured: true, signedIn: false, guest: true, adventuresLeft: 0, providers: ['email'] as Array<'apple' | 'google' | 'email'> };
  const events = await mountPage({ runResult: new Promise((resolve) => (finish = resolve)), allowance: guest });
  const assistant = await openAssistant();
  await sendAssistantGoal(assistant, 'find the opening hours');
  await webviewReady(qa('[data-extra-webview]')[0]!, 21);
  await events.progress({ turn: 1, error: SIGN_IN_REQUIRED_MESSAGE, stuckReason: 'error', digestSummary: { url: 'https://example.com/', title: 'Example', elementCount: 3 } });
  await act(async () => finish('stuck'));
  await settle();
  const notNow = qa('[data-sign-in-prompt] button').find((b) => b.textContent === 'Not now');
  assert.ok(notNow, 'the pop-up offers Not now');
  await click(notNow!);
  assert.ok(await gone('[data-sign-in-prompt]'), 'Not now closes it');
  await settle();
  assert.ok(q('[data-sign-in-prompt]') === null, 'and it stays closed for that run');
});

test('an adventure that fails for another reason does not ask for a sign-in', async () => {
  let finish: (result: 'stuck') => void = () => {};
  const guest = { configured: true, signedIn: false, guest: true, adventuresLeft: 0, providers: ['email'] as Array<'apple' | 'google' | 'email'> };
  const events = await mountPage({ runResult: new Promise((resolve) => (finish = resolve)), allowance: guest });
  const assistant = await openAssistant();
  await sendAssistantGoal(assistant, 'find the opening hours');
  await webviewReady(qa('[data-extra-webview]')[0]!, 21);
  await events.progress({ turn: 1, error: 'Claude response did not include a propose_action tool call', digestSummary: { url: 'https://example.com/', title: 'Example', elementCount: 3 } });
  await act(async () => finish('stuck'));
  await settle();
  assert.ok(q('[data-assistant-outcome]', assistant), 'the run ended, so the absence below is real');
  assert.ok(q('[data-sign-in-prompt]') === null, 'another failure does not ask for a sign-in');
});

const CONFIGURED = { configured: true, signedIn: true, adventuresLeft: 20, providers: ['email'] as Array<'apple' | 'google' | 'email'> };

/** Starts a goal in the Assistant and ends it stuck after one turn with `last`, returning the Assistant panel. */
async function stuckRun(options: Parameters<typeof mountPage>[0], last: Partial<RunProgress>, wall?: WallEvent) {
  let finish: (result: 'stuck') => void = () => {};
  const events = await mountPage({ ...options, runResult: new Promise((resolve) => (finish = resolve)) });
  const assistant = await openAssistant();
  await sendAssistantGoal(assistant, 'find the opening hours for my dentist');
  await webviewReady(qa('[data-extra-webview]')[0]!, 21);
  if (wall) await events.wall(wall);
  await events.progress({ turn: 1, action: { type: 'click', ref: 'r4' }, digestSummary: { url: 'https://example.com/', title: 'Example', elementCount: 3 }, model: 'claude-haiku-5-5', screenshot: 'data:image/png;base64,AAAA' });
  await events.progress({ turn: 2, digestSummary: { url: 'https://example.com/hours', title: 'Hours', elementCount: 3 }, ...last });
  await act(async () => finish('stuck'));
  await settle();
  return assistant;
}

test('a finished adventure sends its anonymous outcome: kinds and counts, never the goal or the page', async () => {
  await stuckRun(
    { allowance: CONFIGURED },
    { action: { type: 'fill', ref: 'r9' }, rejected: true, reason: 'stale ref: r9 not in current digest', model: 'claude-sonnet-5-5', stuckReason: 'cap' } as Partial<RunProgress>,
    { type: 'wall-detected', kind: 'challenge', reason: 'captcha', url: 'https://example.com/check' },
  );
  const sent = callsTo('allowance.outcome');
  assert.equal(sent.length, 1, 'one outcome per run');
  assert.deepEqual(sent[0]!.args, [
    { v: 1, result: 'stuck', stuck: 'cap', steps: 2, mode: 'fast', fallback: true, lastAction: 'fill', issue: 'missing_target', wall: 'challenge' },
    'https://example.com',
  ]);
  assert.ok(!JSON.stringify(sent[0]!.args[0]).includes('dentist'), 'the goal is not in the outcome');
});

test('a stuck adventure offers a failure report that shows what it sends, and sends screenshots only when ticked', async () => {
  const assistant = await stuckRun({ allowance: CONFIGURED }, { error: 'Allowance server error (500)' });
  const link = q('[data-failure-report-link]', assistant);
  assert.ok(link, 'the run offers a report');
  await click(link!);
  await settle();
  const preview = q('[data-failure-report-preview]')?.textContent ?? '';
  assert.match(preview, /Goal: find the opening hours for my dentist/);
  assert.match(preview, /1\. click #r4 on https:\/\/example\.com\//);
  assert.match(preview, /error: Allowance server error \(500\)/);
  const box = q('input[aria-label="Include screenshots"]') as HTMLInputElement;
  assert.ok(box && !box.checked, 'screenshots are offered, unticked');
  const noteBox = q('textarea[aria-label="What went wrong"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')!.set!.call(noteBox, 'it never found the hours');
    noteBox.dispatchEvent(new window.Event('input', { bubbles: true }));
  });
  await settle();
  const shown = q('[data-failure-report-preview]')?.textContent ?? '';
  await click(qa('[data-failure-report-dialog] button').find((b) => b.textContent === 'Send report')!);
  await settle();
  const first = callsTo('allowance.report')[0]!.args[0] as { goal: string; screenshots: unknown[]; note?: string; steps: unknown[] };
  // Every piece of text the report carries was in the preview the person saw.
  const texts: string[] = [];
  const collect = (v: unknown, key = ''): void => {
    if (typeof v === 'string' && key !== 'png' && key !== 'result' && key !== 'mode' && key !== 'type') texts.push(v);
    else if (Array.isArray(v)) v.forEach((x) => collect(x));
    else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) collect(x, k);
  };
  collect(first);
  assert.ok(texts.length >= 6, 'goal, start page, note and the steps\' pages, titles and error');
  for (const t of texts) assert.ok(shown.includes(t), `the preview shows "${t}"`);
  assert.equal(first.goal, 'find the opening hours for my dentist');
  assert.deepEqual(first.screenshots, [], 'no screenshots unless ticked');
  assert.equal(first.note, 'it never found the hours');
  assert.equal(first.steps.length, 2);
  assert.equal(q('[data-failure-report-sent]', assistant)?.textContent, 'Report sent. Thank you.');
});

test('ticking screenshots adds them to the report, and a refused report says why', async () => {
  const assistant = await stuckRun({ allowance: CONFIGURED, reportFails: true }, { error: 'boom' });
  await click(q('[data-failure-report-link]', assistant)!);
  await settle();
  await click(q('input[aria-label="Include screenshots"]')!);
  await click(qa('[data-failure-report-dialog] button').find((b) => b.textContent === 'Send report')!);
  await settle();
  const report = callsTo('allowance.report')[0]!.args[0] as { screenshots: unknown[] };
  assert.deepEqual(report.screenshots, [{ turn: 1, png: 'data:image/png;base64,AAAA' }]);
  assert.equal(q('[data-failure-report-problem]')?.textContent, 'This computer has sent too many reports today. Try again tomorrow.');
  assert.ok(q('[data-failure-report-sent]') === null);
});

test('with no allowance server there is no failure report to send', async () => {
  const assistant = await stuckRun({}, { error: 'boom' });
  assert.ok(q('[data-assistant-outcome]', assistant), 'the run ended, so the absence below is real');
  assert.ok(q('[data-failure-report-link]', assistant) === null);
});

test("Settings' share-the-site switch starts off and turns on", async () => {
  await mountPage({ hasKey: false, allowance: CONFIGURED });
  await openSettings();
  await settle();
  const box = q('[data-share-domains] input') as HTMLInputElement;
  assert.ok(box, 'the switch is in Free adventures');
  assert.equal(box.checked, false);
  await click(box);
  await settle();
  assert.deepEqual(callsTo('allowance.setShareDomains').map((c) => c.args), [[true]]);
  assert.equal((q('[data-share-domains] input') as HTMLInputElement).checked, true);
});

test("Settings shows the week's success rate once the server has one", async () => {
  await mountPage({ hasKey: false, allowance: CONFIGURED, successRate: { rate: 0.814, adventures: 1240, days: 7 } });
  await openSettings();
  await settle();
  assert.ok(q('[data-share-domains]'), 'Free adventures is showing, so the rate below is checked in the right place');
  assert.equal(
    q('[data-adventure-success-rate]')?.textContent,
    "Adventures finished what they were asked 81% of the time this week (1,240 adventures). Each adventure's anonymous outcome helps raise it.",
  );
});

test('Settings shows no success rate while the server has too few adventures', async () => {
  await mountPage({ hasKey: false, allowance: CONFIGURED, successRate: null });
  await openSettings();
  await settle();
  assert.ok(q('[data-share-domains]'));
  assert.equal(q('[data-adventure-success-rate]'), null, 'too few adventures: no rate');
});

test('without an Anthropic key the browser has no AI: no task fields and no Assistant button', async () => {
  await mountPage({ hasKey: false });
  assert.equal(q('[aria-label="Assistant"]') === null, true, 'no Assistant button in History');
  const frame = await openWebPanel();
  await change(q('[data-new-page-field]', frame) as HTMLInputElement, 'find the cheapest flight to Lisbon');
  assert.equal(q('[data-new-page-choice="task"]', frame), null, 'the new page offers no task');
  assert.ok(q('[data-new-page-choice="search"]', frame), 'control: the same text is offered as a search');
  await submitCompose(frame, 'example.com');
  await webviewReady(frame, 3);
  assert.ok(q('webview', frame), 'the page still opens');
  const menu = await openPageMenu(frame);
  assert.equal(q('[aria-label="Find in page"]', menu) !== null, true, 'control: the page\'s menu is open');
  assert.equal(q('[data-give-task]', panelOf(frame)) === null, true, 'and nothing under the page offers a task');
  await closePageMenu(menu);
});

/** The Assistant panel of the page in `frame`: its body, which holds the tasks, Stop and the run switches. */
const assistantOf = (frame: HTMLElement): HTMLElement | null => {
  const page = frame.getAttribute('data-panel-id') ?? '';
  return q(`[data-assistant-panel][data-assistant-page="${page}"]`);
};
/** The form in an Assistant panel's footer, below the panel. */
const assistantForm = (assistant: HTMLElement): HTMLFormElement => q('form[data-assistant-footer]', panelOf(assistant)) as HTMLFormElement;
const assistantField = (assistant: HTMLElement): HTMLInputElement => q('input[aria-label="Assistant goal"]', assistantForm(assistant)) as HTMLInputElement;

/** Opens a page at `website` (null: none, the page is already there) and its Assistant from History's header; returns the Assistant's body. */
async function openAssistant(website: string | null = 'example.com'): Promise<HTMLElement> {
  if (website !== null) await submitCompose(await openWebPanel(), website);
  await click(q('[aria-label="Assistant"]')!);
  await realWait(50);
  const panel = q('[data-assistant-panel]');
  assert.ok(panel, 'the Assistant panel opened');
  return panel;
}

/** The page's own way to its Assistant: "Give me a task" under the page. Returns the Assistant's body. */
async function giveTask(frame: HTMLElement): Promise<HTMLElement> {
  await click(q('[data-web-panel-footer] [data-give-task]', panelOf(frame))!);
  await realWait(450);
  const assistant = assistantOf(frame);
  assert.equal(assistant !== null, true, 'the page\'s Assistant panel opened');
  return assistant!;
}

async function sendAssistantGoal(assistant: HTMLElement, goal: string): Promise<void> {
  await change(assistantField(assistant), goal);
  await act(async () => {
    assistantForm(assistant).requestSubmit();
  });
  await realWait(50);
}

test('a task typed in the Assistant runs on its page and shows as what was asked, its steps and how it ended', async () => {
  let finish: (result: 'done') => void = () => {};
  const events = await mountPage({ runResult: new Promise((resolve) => (finish = resolve)) });
  const assistant = await openAssistant();
  const frames = qa('[data-extra-webview]');
  assert.equal(frames.length, 1, 'control: one page');

  await sendAssistantGoal(assistant, 'find the opening hours');
  assert.equal(qa('[data-extra-webview]').length, 1, 'the task opened no second page');
  await webviewReady(frames[0]!, 21);
  assert.deepEqual(callsTo('act.start')[0]?.args, ['find the opening hours', 'https://example.com', 21, { allowSecrets: false, allowAdult: false, mode: 'fast' }]);

  assert.equal(q('[data-assistant-goal]', assistant)?.textContent, 'find the opening hours');
  await events.progress({ turn: 1, action: { type: 'click', ref: 'r4' }, digestSummary: { url: 'https://example.com/hours', title: 'Hours', elementCount: 4 } });
  assert.equal(q('[data-assistant-step]', assistant)?.textContent, 'Clicking on Hours');
  assert.equal(q('[data-receipt-turn]', assistant) === null, true, 'the steps stay folded until asked for');
  assert.equal(q('[data-assistant-steps] button', assistant)?.textContent, '1 step so far on example.com');
  await click(q('[data-assistant-steps] button', assistant)!);
  assert.equal(q('[data-receipt-turn]', assistant)?.textContent, 'click #r4');
  await act(async () => finish('done'));
  await settle();
  assert.equal(q('[data-assistant-outcome]', assistant)?.textContent, 'Done');
  assert.equal(q('[data-assistant-steps] button', assistant)?.textContent, '1 step on example.com');
});

test('a follow-up goal in the Assistant runs on the same web panel from wherever its page is', async () => {
  await mountPage();
  const assistant = await openAssistant();
  await sendAssistantGoal(assistant, 'open pricing');
  const frame = qa('[data-extra-webview]')[0]!;
  const webview = await webviewReady(frame, 8);
  await settle();
  await act(async () => {
    webview.dispatchEvent(Object.assign(new window.Event('did-navigate'), { url: 'https://example.com/pricing' }));
  });

  await sendAssistantGoal(assistant, 'compare the plans');
  await settle();
  assert.equal(qa('[data-extra-webview]').length, 1, 'no second web panel');
  const starts = callsTo('act.start');
  assert.equal(starts.length, 2);
  assert.deepEqual(startArgs(1), ['compare the plans', 'https://example.com/pricing', 8, { allowSecrets: false, allowAdult: false, mode: 'fast' }]);
  assert.equal(qa('[data-assistant-run]', assistant).length, 2, 'both goals are in the log');
});

test('a task started on a page opens that page\'s Assistant panel to its right, with the answer when it ends', async () => {
  let finish: (result: 'done') => void = () => {};
  const events = await mountPage({ runResult: new Promise((resolve) => (finish = resolve)) });
  const frame = await openWebPanel();
  await submitCompose(frame, 'example.com', 'find the cheapest room');
  assert.equal(q('[data-assistant-panel]') === null, true, 'control: no Assistant panel before the task starts');
  await webviewReady(frame, 2);
  await realWait(50);

  const assistant = assistantOf(frame);
  assert.equal(assistant !== null, true, 'the page\'s Assistant panel opened without being asked for');
  const roots = qa('[data-panel-root]');
  assert.equal(roots.indexOf(panelOf(assistant!)) - roots.indexOf(panelOf(frame)), 1, 'it is the panel right after its page');
  assert.equal(q('[data-assistant-goal]', assistant!)?.textContent, 'find the cheapest room');
  assert.equal(q('[data-assistant-step]', assistant!)?.textContent, 'Reading the page', 'before the first step it says it is reading');
  assert.equal(q('[data-assistant-stop]', assistant!) !== null, true, 'Stop is in the panel while the task works');
  assert.equal(q('input[aria-label="Allow passwords and cards"]', assistant!) === null, true, 'the switches for the next task wait until this one ends');

  await events.progress({ turn: 1, action: { type: 'done', value: 'Largo das Portas, 62 a night' }, digestSummary: { url: 'https://example.com/rooms', title: 'Rooms', elementCount: 9 } });
  await act(async () => finish('done'));
  await settle();
  assert.equal(q('[data-assistant-answer]', assistant!)?.textContent, 'Largo das Portas, 62 a night');
  assert.equal(q('[data-assistant-stop]', assistant!) === null, true, 'nothing to stop once it ended');
  assert.equal(q('[data-assistant-working]', assistant!) === null, true);
});

test('Stop in the Assistant panel stops the run, and Escape does not', async () => {
  await mountPage({ runResult: new Promise(() => {}) });
  const frame = await openWebPanel();
  await submitCompose(frame, 'example.com', 'subscribe');
  await webviewReady(frame, 2);
  await realWait(50);
  const assistant = assistantOf(frame)!;
  const stop = q('[data-assistant-stop]', assistant)!;
  assert.equal(stop.textContent, 'Stop', 'the button carries its word');

  for (const target of [stop, assistant, assistantField(assistant), document.body]) {
    await act(async () => {
      target.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      target.dispatchEvent(new window.KeyboardEvent('keyup', { key: 'Escape', bubbles: true, cancelable: true }));
    });
  }
  assert.equal(callsTo('act.cancel').length, 0, 'Escape leaves the run working');
  assert.equal(q('[data-assistant-stop]', assistant) !== null, true, 'and Stop is still offered');

  await click(stop);
  assert.equal(callsTo('act.cancel').length, 1, 'control: Stop does stop it');
});

test('each page has its own Assistant panel, which shows only that page\'s tasks and is used again for the next one', async () => {
  await mountPage();
  const first = await openWebPanel();
  await submitCompose(first, 'example.com', 'first task');
  await webviewReady(first, 2);
  await realWait(50);
  const second = await openWebPanel();
  await submitCompose(second, 'example.org', 'second task');
  await webviewReady(second, 3);
  await realWait(50);

  assert.equal(qa('[data-assistant-panel]').length, 2, 'one Assistant panel per page');
  const a = assistantOf(first)!;
  const b = assistantOf(second)!;
  assert.deepEqual(qa('[data-assistant-goal]', a).map((g) => g.textContent), ['first task']);
  assert.deepEqual(qa('[data-assistant-goal]', b).map((g) => g.textContent), ['second task']);

  await sendAssistantGoal(a, 'first again');
  await settle();
  assert.equal(qa('[data-assistant-panel]').length, 2, 'a second task on a page opens no second Assistant');
  assert.deepEqual(qa('[data-assistant-goal]', assistantOf(first)!).map((g) => g.textContent), ['first task', 'first again']);
  assert.deepEqual(startArgs(2).slice(0, 3), ['first again', 'https://duckduckgo.com/', 2], 'it ran on the first page');
});

test('holdFocus gives the keyboard back only for as long as it was asked to', async () => {
  await mountPage();
  const field = document.body.appendChild(document.createElement('input'));
  const button = document.body.appendChild(document.createElement('button'));
  button.focus();
  assert.equal(document.activeElement === button, true, 'control: the keyboard starts on a button');
  const cancel = holdFocus(field, 300);
  assert.equal(document.activeElement === field, true, 'it takes the keyboard at once, wherever it was');
  field.blur();
  await realWait(120);
  assert.equal(document.activeElement === field, true, 'control: inside the time it gives the keyboard back');
  await realWait(350);
  field.blur();
  await realWait(200);
  assert.equal(document.activeElement === field, false, 'after it, a field that drops the keyboard stays without it');
  cancel();
  field.remove();
  button.remove();
});

test('holdFocus takes the keyboard back from nothing, from around the field and from where it was, and from nowhere the person put it', async () => {
  await mountPage();
  const slot = document.body.appendChild(document.createElement('div'));
  slot.tabIndex = -1;
  const field = slot.appendChild(document.createElement('input'));
  const menuButton = document.body.appendChild(document.createElement('button'));
  const page = document.body.appendChild(document.createElement('webview'));
  page.tabIndex = 0;
  const other = document.body.appendChild(document.createElement('button'));
  const start = (from: HTMLElement): (() => void) => {
    from.focus();
    assert.equal(document.activeElement === from, true, 'control: the keyboard starts where the test put it');
    return holdFocus(field, 2000);
  };
  const after = async (act: () => void): Promise<Element | null> => {
    act();
    await realWait(150);
    return document.activeElement;
  };
  let cancel = start(menuButton);
  assert.equal((await after(() => slot.focus())) === field, true, 'the slot around the field took it: given back');
  assert.equal((await after(() => menuButton.focus())) === field, true, 'handed back to where it was, with no key or press: given back');
  assert.equal((await after(() => page.focus())) === page, true, 'a press inside a web page reaches the app as nothing but the page taking the keyboard: it stays there');
  assert.equal((await after(() => field.blur())) === field, false, 'and the hold is over: nothing is given back any more');
  cancel();

  cancel = start(menuButton);
  assert.equal((await after(() => other.focus())) === other, true, 'any other thing the keyboard goes to keeps it');
  cancel();

  cancel = start(menuButton);
  field.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true }));
  assert.equal((await after(() => menuButton.focus())) === menuButton, true, 'gone back to where it was by a key of the person\'s: it stays');
  cancel();

  cancel = start(page);
  assert.equal(document.activeElement === field, true, 'asked for from a web page it still takes the keyboard once');
  assert.equal((await after(() => page.focus())) === page, true, 'but a web page is never where it is taken back from');
  cancel();
  for (const el of [slot, menuButton, page, other]) el.remove();
});

test('the field for the next task is the Assistant panel\'s footer, and it is held while a task works', async () => {
  let finish: (result: 'done') => void = () => {};
  await mountPage({ runResult: new Promise((resolve) => (finish = resolve)) });
  const assistant = await openAssistant();
  assert.equal(q('input[aria-label="Assistant goal"]', assistant) === null, true, 'the field is not inside the panel');
  const field = assistantField(assistant);
  assert.equal(field !== null, true, 'it is in the footer under it');
  assert.equal(document.activeElement === field, true, 'opening the Assistant from History puts the keyboard in it');
  field.blur();
  await realWait(150);
  assert.equal(document.activeElement === field, true, 'a field that drops the keyboard while its panel arrives gets it back');
  const elsewhere = document.body.appendChild(document.createElement('button'));
  elsewhere.focus();
  await realWait(150);
  assert.equal(document.activeElement === elsewhere, true, 'but it is never taken from where the person put it');
  elsewhere.remove();
  await openAssistant(null);
  assert.equal(document.activeElement === field, true, 'control: asking again gives the field the keyboard again');
  document.body.dispatchEvent(new window.MouseEvent('pointerdown', { bubbles: true }));
  field.blur();
  await realWait(150);
  assert.equal(document.activeElement === field, false, 'nor after the person has pressed somewhere');
  assert.equal(field.placeholder, 'Give me a task');

  await sendAssistantGoal(assistant, 'find the opening hours');
  await webviewReady(qa('[data-extra-webview]')[0]!, 21);
  assert.equal(assistantField(assistant).disabled, true, 'one task at a time');
  assert.equal(assistantField(assistant).placeholder, 'Working on it…');
  await act(async () => finish('done'));
  await settle();
  assert.equal(assistantField(assistant).disabled, false);
  assert.equal(assistantField(assistant).placeholder, 'What next?');
});

test('History\'s Assistant button opens a new page when no page shows a site, and no Assistant panel', async () => {
  await mountPage();
  assert.equal(qa('[data-extra-webview]').length, 0, 'control: no page yet');
  await click(q('[aria-label="Assistant"]')!);
  await realWait(50);
  assert.equal(qa('[data-extra-webview]').length, 1, 'a new page, whose field takes a task');
  assert.equal(q('[data-new-page-field]') !== null, true);
  assert.equal(q('[data-assistant-panel]') === null, true, 'no Assistant panel without a page to work on');
  await click(q('[aria-label="Assistant"]')!);
  await realWait(50);
  assert.equal(q('[data-assistant-panel]') === null, true, 'a page still on the new page is not one to work on');
});

test('describeStep, stepCount and fieldHint word the Assistant panel', () => {
  const at = { url: 'https://shop.example/cart', title: 'Your cart', elementCount: 5 };
  assert.equal(describeStep(undefined), 'Reading the page');
  assert.equal(describeStep({ turn: 1, digestSummary: at }), 'Reading the page');
  assert.equal(describeStep({ turn: 1, action: { type: 'click', ref: 'r1' }, digestSummary: at }), 'Clicking on Your cart');
  assert.equal(describeStep({ turn: 1, action: { type: 'fill', ref: 'r1', value: 'hunter2' }, digestSummary: at }), 'Typing on Your cart', 'what was typed is never shown');
  assert.equal(describeStep({ turn: 1, action: { type: 'navigate', value: 'https://other.example/a?b=c' }, digestSummary: at }), 'Going to other.example');
  assert.equal(describeStep({ turn: 1, action: { type: 'scroll', value: 'down' }, digestSummary: { ...at, title: '' } }), 'Scrolling shop.example');
  assert.equal(stepCount([{ turn: 1, digestSummary: at }], true, 'https://start.example'), '1 step so far on shop.example');
  assert.equal(stepCount([{ turn: 1, digestSummary: at }, { turn: 2, digestSummary: at }], false, 'https://start.example'), '2 steps on shop.example');
  assert.equal(fieldHint({ pageOpen: false, working: null, asked: true }), 'This page is closed');
  assert.equal(fieldHint({ pageOpen: true, working: 'elsewhere', asked: false }), 'Working on another page…');
  assert.equal(fieldHint({ pageOpen: true, working: null, asked: false }), 'Give me a task');
});

test('the new page has no run switches: a task from it starts with adult sites and passwords off, after saying once where page content goes', async () => {
  await mountPage({ noticeAnswered: false });
  const frame = await openWebPanel();
  assert.equal(q('[data-run-disclosure]', frame), null, 'nothing about the Assistant before a task is chosen');
  await change(q('[data-new-page-field]', frame) as HTMLInputElement, 'log in to my account and read the news');
  assert.equal(q('input[aria-label="Allow adult sites"]', frame), null);
  assert.equal(q('input[aria-label="Allow passwords and cards"]', frame), null);
  await click(q('[data-new-page-choice="task"]', frame)!);
  await settle();
  assert.match(q('[data-run-disclosure]', frame)?.textContent ?? '', /sent to Anthropic/, 'the choice to hand it to the Assistant says where page content goes');
  assert.equal(callsTo('act.start').length, 0, 'and nothing started before OK');
  await click(q('[data-run-disclosure-ok]', frame)!);
  await webviewReady(frame, 51);
  assert.deepEqual(startArgs(0)[3], { allowSecrets: false, allowAdult: false, mode: 'fast' });
});

test('Fast or Accurate starts on Fast, travels to act.start, and is remembered for the next goal', async () => {
  await mountPage();
  const first = await openWebPanel();
  await submitCompose(first, 'example.com');
  await webviewReady(first, 71);
  const assistant = await giveTask(first);
  const fast = q('button[value="fast"]', assistant) as HTMLButtonElement;
  assert.ok(fast, 'the Assistant panel offers the choice');
  assert.equal(fast.getAttribute('aria-pressed'), 'true', 'Fast by default');
  await click(q('button[value="accurate"]', assistant)!);
  await sendAssistantGoal(assistant, 'long goal');
  await settle();
  assert.deepEqual(startArgs(0)[3], { allowSecrets: false, allowAdult: false, mode: 'accurate' });

  const second = await openWebPanel();
  await submitCompose(second, 'example.org');
  await webviewReady(second, 72);
  assert.equal(q('button[value="accurate"]', await giveTask(second))?.getAttribute('aria-pressed'), 'true', 'kept for the next goal');
});

test('the Assistant\'s adult-sites switch travels with its goal, for a new web panel and for a follow-up on the same one', async () => {
  await mountPage();
  const assistant = await openAssistant();
  const box = q('input[aria-label="Allow adult sites"]', assistant) as HTMLInputElement;
  assert.equal(box.checked, false, 'off by default');
  await click(box);
  await sendAssistantGoal(assistant, 'first goal');
  const webview = await webviewReady(qa('[data-extra-webview]')[0]!, 61);
  assert.deepEqual(startArgs(0), ['first goal', 'https://example.com', 61, { allowSecrets: false, allowAdult: true, mode: 'fast' }]);

  await act(async () => {
    webview.dispatchEvent(Object.assign(new window.Event('did-navigate'), { url: 'https://example.com/next' }));
  });
  assert.equal((q('input[aria-label="Allow adult sites"]', assistant) as HTMLInputElement).checked, false, 'a new adventure starts with the switch off');
  await sendAssistantGoal(assistant, 'second goal');
  await settle();
  assert.deepEqual(startArgs(1), ['second goal', 'https://example.com/next', 61, { allowSecrets: false, allowAdult: false, mode: 'fast' }], 'the follow-up did not inherit the switch');
  await click(q('input[aria-label="Allow adult sites"]', assistant)!);
  await sendAssistantGoal(assistant, 'third goal');
  await settle();
  assert.deepEqual(startArgs(2)[3], { allowSecrets: false, allowAdult: true, mode: 'fast' }, 'switching it on for a follow-up reaches the panel it drives');
});

test('the Safe Browsing key field saves through its own bridge channel, separate from the Anthropic key', async () => {
  await mountPage();
  await openSettings();
  await settle();
  assert.ok(q('[data-safebrowsing-section]'), 'Settings has the Safe Browsing key section');
  await change(q('input[aria-label="Safe Browsing API key"]') as HTMLInputElement, 'AIza-test-key');
  const save = qa('[data-safebrowsing-section] button').find((b) => b.textContent === 'Save')!;
  await click(save);
  await settle();
  assert.deepEqual(callsTo('safebrowsing.save')[0]?.args, ['AIza-test-key']);
  assert.equal(q('[data-safebrowsing-status]')?.textContent, safeBrowsingStatusMessage(true));
});

test('clearing the key closes the Assistant and hides its button and the page\'s "Give me a task"', async () => {
  const events = await mountPage();
  const frame = await openWebPanel();
  await submitCompose(frame, 'example.com');
  await webviewReady(frame, 4);
  assert.equal(q('[data-give-task]', panelOf(frame)) !== null, true, 'with a key, the page offers a task');
  await openAssistant(null);

  await events.setKey(false);
  await realWait(800); // the panel animates out of the row
  // Booleans: a failing equal on a jsdom element spends minutes printing it.
  assert.equal(q('[data-assistant-panel]') === null, true, 'the Assistant closed itself');
  assert.equal(q('[data-assistant-button]') === null, true, 'no Assistant button');
  assert.equal(q('[data-web-panel-footer]', panelOf(frame)) !== null, true, 'control: the page\'s footer is there');
  assert.equal(q('[data-give-task]', panelOf(frame)) === null, true, 'with no "Give me a task" in it');

  await events.setKey(true);
  assert.ok(q('[data-assistant-button]'), 'saving a key brings the button back');
});

test('formatReceiptAction and describeRunOutcome word a run', () => {
  const digestSummary = { url: 'u', title: 't', elementCount: 0 };
  assert.equal(formatReceiptAction({ turn: 2, digestSummary }), 'Turn 2');
  assert.equal(formatReceiptAction({ turn: 1, digestSummary, action: { type: 'fill', ref: 'r1', value: 'joe' } }), 'fill #r1 "joe"');
  assert.equal(formatReceiptAction({ turn: 1, digestSummary, action: { type: 'click', ref: 'r2', actor: 'human' } }), 'You: click #r2');
  assert.equal(formatReceiptAction({ turn: 3, digestSummary, action: { type: 'done', value: '9 to 5' } }), 'Done: 9 to 5');
  const run = { id: 1, panelId: 'p', goal: 'g', startUrl: 'https://example.com', receipt: [], wall: null };
  assert.equal(describeRunOutcome({ ...run, phase: 'browsing' }), null);
  assert.equal(describeRunOutcome({ ...run, phase: 'stuck', receipt: [{ turn: 1, digestSummary, rejected: true, reason: 'no such ref' }] }), 'Stuck — no such ref');
  assert.equal(describeRunOutcome({ ...run, phase: 'browsing', wall: { type: 'wall-detected', kind: 'login', reason: '', url: '' } }), 'Sign in on the page to continue');
  const capped = [{ turn: 10, digestSummary, stuckReason: 'cap' }];
  assert.match(describeRunOutcome({ ...run, mode: 'fast', phase: 'stuck', receipt: capped })!, /out of steps\. Accurate has more, for lists and comparisons/);
  assert.equal(describeRunOutcome({ ...run, mode: 'accurate', phase: 'stuck', receipt: capped }), 'Stuck — out of steps');
  assert.match(describeRunOutcome({ ...run, mode: 'fast', phase: 'stuck', receipt: [{ turn: 3, digestSummary, stuckReason: 'timeout' }] })!, /Accurate/);
});

test('describeRunOutcome: a stuck run whose last step was on a sign-in or bot-check page says which wall; one with no label keeps the generic words', () => {
  const digestSummary = { url: 'u', title: 't', elementCount: 0 };
  const run = { id: 1, panelId: 'p', goal: 'g', startUrl: 'https://example.com', wall: null, phase: 'stuck' as const };
  const outcome = (wallKind?: 'login' | 'challenge') => describeRunOutcome({ ...run, receipt: [{ turn: 4, digestSummary, ...(wallKind ? { wallKind } : {}) }] });
  assert.equal(outcome('login'), 'Stuck — the page wants a sign-in');
  assert.equal(outcome('challenge'), 'Stuck — the page is checking for a bot');
  const none = outcome();
  assert.ok(none && !/sign-in|bot/.test(none), `negative control: an unlabelled stuck run is not called a wall (got ${none})`);
});

test('keyStatusMessage names each state of the key store', () => {
  assert.equal(keyStatusMessage(null), 'Checking…');
  assert.match(keyStatusMessage(true), /is saved/);
  assert.match(keyStatusMessage(false), /No key saved/);
});

test('describeActStatus and lastRunIssue word a run\'s outcome', () => {
  assert.equal(describeActStatus('browsing'), 'Browsing…');
  assert.equal(describeActStatus('done'), 'Done');
  assert.equal(describeActStatus('stopped'), 'Stopped');
  assert.equal(describeActStatus('stuck'), 'Stuck');
  assert.equal(describeActStatus('stuck', 'no such element'), 'Stuck — no such element');
  const turn = (extra: Partial<RunProgress>): RunProgress => ({ turn: 1, digestSummary: { url: 'u', title: 't', elementCount: 0 }, ...extra });
  assert.equal(lastRunIssue([]), undefined);
  assert.equal(lastRunIssue([turn({ rejected: true, reason: 'bad target' })]), 'bad target');
  assert.equal(lastRunIssue([turn({ error: 'timeout' })]), 'timeout');
});

test('shouldShowPlaceholder covers the page only until it is ready, and only with a picture', () => {
  assert.equal(shouldShowPlaceholder({ ready: false, screenshot: 'data:image/png;base64,x' }), true);
  assert.equal(shouldShowPlaceholder({ ready: true, screenshot: 'data:image/png;base64,x' }), false);
  assert.equal(shouldShowPlaceholder({ ready: false }), false);
});

/** What a finished load looks like to reader view: the page answers its DOM read, then did-finish-load fires. */
async function pageLoaded(webview: HTMLElement, html: string, url: string): Promise<void> {
  Object.assign(webview, { executeJavaScript: () => Promise.resolve([html, url]) });
  await act(async () => {
    webview.dispatchEvent(new window.Event('did-finish-load'));
  });
  await settle();
}

/** The reader item in the page's "..." menu, which this opens; null, with the menu closed again, when there is none. */
async function readerButton(frame: HTMLElement): Promise<HTMLElement | null> {
  const menu = await openPageMenu(frame);
  const item = q('[aria-label="Reader view"]', menu);
  if (!item) await closePageMenu(menu);
  return item;
}

test('a page with an article gets a reader button that swaps the live page for the article, and back', async () => {
  await mountPage();
  const frame = await openWebPanel();
  await submitCompose(frame, 'news.example.com');
  const webview = await webviewReady(frame, 31);
  assert.equal(await readerButton(frame), null, 'no button before the page is read');
  await pageLoaded(webview, ARTICLE_HTML, ARTICLE_URL);
  const button = await readerButton(frame);
  assert.ok(button, 'the article page offers reader view');
  assert.equal(button.getAttribute('aria-checked'), 'false');
  assert.equal(q('[data-reader-view]', frame), null, 'reader view is off by default');

  let stops = 0;
  Object.assign(webview, { findInPage: () => 1, stopFindInPage: () => stops++ });
  // jsdom gives the menu no layout, so the item is clicked directly: it closes the menu as a real click does.
  await click(button);
  const reader = q('[data-reader-view]', frame) as HTMLIFrameElement | null;
  assert.equal(stops, 1, 'opening reader view ends the search on the hidden live page');
  assert.ok(reader, 'reader view shows');
  assert.equal(reader.getAttribute('sandbox'), 'allow-same-origin', 'no allow-scripts: the article cannot run code');
  assert.match(reader.getAttribute('srcdoc') ?? '', /Paragraph 6 of the story/);
  assert.ok(q('webview', frame), 'the live page stays mounted underneath, so switching back keeps its state');
  const again = await readerButton(frame);
  assert.equal(again?.getAttribute('aria-checked'), 'true');
  await click(again!);
  assert.equal(q('[data-reader-view]', frame), null, 'the button switches back to the live page');
});

test('a link clicked in reader view opens in the same panel; a ctrl-click or middle-click opens a new panel beside it', async () => {
  window.localStorage.setItem('simplebrowser.readerByDefault', 'true');
  await mountPage();
  const frame = await openWebPanel();
  await submitCompose(frame, 'news.example.com');
  await pageLoaded(await webviewReady(frame, 34), ARTICLE_HTML, ARTICLE_URL);
  const reader = q('[data-reader-view]', frame) as HTMLIFrameElement;
  // jsdom does not load srcdoc, so the click lands on a link written into the frame's document directly.
  const doc = reader.contentDocument!;
  doc.body.innerHTML = '<a href="https://news.example.com/next"><b>next</b></a><a href="https://news.example.com/side"><i>side</i></a><a href="https://news.example.com/mid"><u>mid</u></a><a href="#notes">notes</a>';
  const before = qa('[data-extra-webview]').length;
  await click(doc.querySelector('a[href="#notes"]')!);
  assert.equal(qa('[data-extra-webview]').length, before, 'a link within the article opens nothing');
  const press = async (sel: string, type: 'click' | 'auxclick', init: MouseEventInit) => {
    const ev = new window.MouseEvent(type, { bubbles: true, cancelable: true, ...init });
    await act(async () => { doc.querySelector(sel)!.dispatchEvent(ev); });
    assert.equal(ev.defaultPrevented, true, `the reader frame itself never leaves the article (${sel})`);
    await realWait(50);
  };
  await press('i', 'click', { ctrlKey: true, metaKey: true });
  let frames = qa('[data-extra-webview]');
  assert.equal(frames.length, before + 1, 'a ctrl/cmd-click opened one panel');
  assert.equal(q('webview', frames.at(-1)!)?.getAttribute('src'), 'https://news.example.com/side');
  await press('u', 'auxclick', { button: 1 });
  frames = qa('[data-extra-webview]');
  assert.equal(frames.length, before + 2, 'a middle-click opened one more panel');
  assert.equal(q('webview', frames.at(-1)!)?.getAttribute('src'), 'https://news.example.com/mid');
  await press('b', 'click', {});
  assert.equal(qa('[data-extra-webview]').length, before + 2, 'a plain click opens no panel');
  assert.equal(q('webview', frame)?.getAttribute('src'), 'https://news.example.com/next', 'it goes to the link in the same panel');
});

test('a page with no article gets no reader button, even with reader view on by default', async () => {
  window.localStorage.setItem('simplebrowser.readerByDefault', 'true');
  await mountPage();
  const frame = await openWebPanel();
  await submitCompose(frame, 'example.com/search');
  const webview = await webviewReady(frame, 32);
  await pageLoaded(webview, LISTING_HTML, 'https://example.com/search');
  assert.equal(await readerButton(frame), null);
  assert.equal(q('[data-reader-view]', frame), null, 'the live page shows');
});

test('the Settings default opens articles in reader view, and a panel can still switch itself back', async () => {
  await mountPage();
  await openSettings();
  await settle();
  const box = q('input[data-reader-default]') as HTMLInputElement;
  assert.ok(box, 'Settings has the reader view section');
  assert.equal(box.checked, false, 'off until chosen');
  await click(box);
  assert.equal(box.checked, true);
  assert.equal(getReaderByDefault(), true, 'the choice is kept in the prefs document for the next launch');
  assert.equal(window.localStorage.getItem('simplebrowser.readerByDefault'), null, 'the page no longer keeps it in its own storage');

  const frame = await openWebPanel();
  await submitCompose(frame, 'news.example.com');
  const webview = await webviewReady(frame, 33);
  await pageLoaded(webview, ARTICLE_HTML, ARTICLE_URL);
  assert.ok(q('[data-reader-view]', frame), 'the article opens in reader view by default');

  await click((await readerButton(frame))!);
  assert.equal(q('[data-reader-view]', frame), null, 'this panel switched back to the live page');
  await pageLoaded(webview, ARTICLE_HTML.replace('harbour town wakes', 'harbour town sleeps'), `${ARTICLE_URL}-2`);
  assert.equal(q('[data-reader-view]', frame), null, 'and stays on the live page as it navigates');
});

const allowPasswords = (root: ParentNode): HTMLInputElement | null => q('input[aria-label="Allow passwords and cards"]', root) as HTMLInputElement | null;

test('a task from the new page starts with passwords withheld', async () => {
  await mountPage();
  const frame = await openWebPanel();
  await submitCompose(frame, 'example.com', 'read the headlines');
  await webviewReady(frame, 31);
  assert.deepEqual(startArgs(0)[3], { allowSecrets: false, allowAdult: false, mode: 'fast' });
});

test('a page carries no task field of its own: "Give me a task" under it opens its Assistant panel with the keyboard in the field', async () => {
  await mountPage();
  const frame = await openWebPanel();
  await submitCompose(frame, 'example.com');
  await webviewReady(frame, 32);
  const taskFields = () => qa('input[placeholder="Give me a task"]').length;
  assert.equal(taskFields(), 0, 'nothing under the page asks for a task');
  assert.equal(qa('input[aria-label="Allow passwords and cards"]').length, 0, 'and the run switches are not under it either');

  const assistant = await giveTask(frame);
  assert.equal(taskFields(), 1, 'control: the field is the Assistant panel\'s');
  assert.equal(document.activeElement === assistantField(assistant), true, 'the keyboard is in it');
  assert.equal(allowPasswords(assistant)!.checked, false, 'Allow passwords is in the panel, off');
  assert.equal(q('input[aria-label="Allow adult sites"]', assistant) !== null, true, 'with Allow adult sites');
  assert.equal(q('button[value="fast"]', assistant)?.getAttribute('aria-pressed'), 'true', 'and Fast or Accurate, on Fast');

  assistantField(assistant).blur();
  document.body.dispatchEvent(new window.MouseEvent('pointerdown', { bubbles: true }));
  await giveTask(frame);
  assert.equal(qa('[data-assistant-panel]').length, 1, 'asking again opens no second Assistant for the page');
  assert.equal(document.activeElement === assistantField(assistant), true, 'and puts the keyboard back in the field');

  await click(allowPasswords(assistant)!);
  await sendAssistantGoal(assistant, 'sign in');
  await settle();
  assert.deepEqual(startArgs(0)[3], { allowSecrets: true, allowAdult: false, mode: 'fast' });
});

test('the Assistant carries Allow passwords into the web panel it opens and resets it for the next goal', async () => {
  await mountPage();
  const assistant = await openAssistant();
  assert.equal(allowPasswords(assistant)!.checked, false, 'off by default');
  assert.match(q('[data-run-disclosure]', assistant)?.textContent ?? '', /sent to Anthropic/);
  await click(allowPasswords(assistant)!);
  await sendAssistantGoal(assistant, 'pay the gas bill');
  assert.equal(allowPasswords(assistant)!.checked, false, 'cleared once the goal is sent');
  const frame = qa('[data-extra-webview]')[0]!;
  await webviewReady(frame, 33);
  assert.deepEqual(startArgs(0)[3], { allowSecrets: true, allowAdult: false, mode: 'fast' });

  await sendAssistantGoal(assistant, 'and the water bill');
  await settle();
  assert.deepEqual(startArgs(1)[3], { allowSecrets: false, allowAdult: false, mode: 'fast' }, 'the follow-up did not inherit the switch');
});

test('the Assistant\'s follow-up goal carries the switch to the panel it already drives', async () => {
  await mountPage();
  const assistant = await openAssistant();
  await sendAssistantGoal(assistant, 'open pricing');
  await webviewReady(qa('[data-extra-webview]')[0]!, 34);
  await settle();
  await click(allowPasswords(assistant)!);
  await sendAssistantGoal(assistant, 'sign in');
  await settle();
  assert.deepEqual(startArgs(1)[3], { allowSecrets: true, allowAdult: false, mode: 'fast' });
});

test('Settings offers the model choice (Haiku by default), saves a change, and the key section says page content goes to Anthropic', async () => {
  await mountPage({ hasKey: true });
  const saved: string[] = [];
  Object.assign((window as unknown as { phonuxApp: object }).phonuxApp, {
    model: { get: () => Promise.resolve(null), set: (m: string) => (saved.push(m), Promise.resolve()) },
  });
  await openSettings();
  await settle();
  const select = q('select[aria-label="Model"]') as HTMLSelectElement;
  assert.ok(select, 'the model choice is in Settings');
  assert.equal(select.value, 'claude-haiku-5-5', 'Haiku is the default');
  assert.deepEqual(
    [...select.options].map((o) => o.textContent?.replace(/about \d+¢/, 'about N¢')),
    ['Haiku 5.5 · under 1¢ a run', 'Sonnet 5.5 · about N¢ a run', 'Opus 5.5 · about N¢ a run'],
    'each model says about what a run costs',
  );
  assert.match(q('[data-model-section]')?.textContent ?? '', /tries Sonnet 5\.5 when it gets stuck/);
  await change(select, 'claude-opus-5-5');
  assert.deepEqual(saved, ['claude-opus-5-5'], 'on their own key the switch saves at once, with no question');
  assert.match(q('[data-byok-section]')?.textContent ?? '', /text and screenshots of the pages it works on are sent to the company whose key it uses/);
});

const efforts: string[] = [];
const models: string[] = [];
/** Settings for a signed-in free-adventures user without a key, where the main process says whether they may choose. */
async function openModelSettings(can: boolean) {
  efforts.length = 0;
  models.length = 0;
  await mountPage({ hasKey: false, allowance: { configured: true, signedIn: true, adventuresLeft: 5, providers: ['google'] } });
  Object.assign((window as unknown as { phonuxApp: object }).phonuxApp, {
    model: {
      get: () => Promise.resolve(null),
      set: (m: string) => (models.push(m), Promise.resolve()),
      canChoose: () => Promise.resolve(can),
      getEffort: () => Promise.resolve(null),
      setEffort: (e: string) => (efforts.push(e), Promise.resolve()),
    },
  });
  await openSettings();
  await settle();
}

test('a free user sees which model free adventures use, and no choice', async () => {
  await openModelSettings(false);
  assert.ok(q('[data-model-section]'), 'the section rendered');
  assert.equal(q('select[aria-label="Model"]'), null, 'a free user gets no model choice');
  assert.equal(q('select[aria-label="Speed or smarts"]'), null);
  assert.match(q('[data-model-locked]')?.textContent ?? '', /Free adventures run on Haiku 5\.5/);
});

test('someone who may choose gets the model and speed-or-smarts choices, and a change is saved', async () => {
  await openModelSettings(true);
  const speed = q('select[aria-label="Speed or smarts"]') as HTMLSelectElement;
  assert.ok(speed && q('select[aria-label="Model"]'), 'bought tokens or a key: both choices show');
  assert.equal(q('[data-model-locked]'), null);
  assert.deepEqual([...speed.options].map((o) => o.textContent), ['Fastest', 'Balanced', 'Smartest']);
  assert.equal(speed.value, 'low');
  await change(speed, 'high');
  assert.deepEqual(efforts, ['high']);
});

test('on credits, the first switch to a dearer model says what it costs and saves nothing until confirmed', async () => {
  await openModelSettings(true);
  const select = q('select[aria-label="Model"]') as HTMLSelectElement;
  const button = (start: string) => qa('[data-model-confirm] button').find((b) => b.textContent?.startsWith(start));
  await change(select, 'claude-sonnet-5-5');
  assert.match(q('[data-model-confirm]')?.textContent ?? '', /Sonnet 5\.5 costs about \d+¢ a run, .* one long run can cost up to \$3\. A \$25 pack is about/);
  assert.deepEqual(models, [], 'nothing saved while it asks');
  await click(button('Keep')!);
  assert.equal(q('[data-model-confirm]'), null);
  assert.deepEqual(models, []);
  await change(select, 'claude-sonnet-5-5');
  await click(button('Use Sonnet 5.5')!);
  assert.deepEqual(models, ['claude-sonnet-5-5']);
  await change(select, 'claude-haiku-5-5');
  await change(select, 'claude-sonnet-5-5');
  assert.equal(q('[data-model-confirm]'), null, 'a model confirmed once asks no more');
  assert.deepEqual(models, ['claude-sonnet-5-5', 'claude-haiku-5-5', 'claude-sonnet-5-5']);
});


test('pages pinned during a run, by the Assistant and by the Pin button, open as a digest when the run ends', async () => {
  let finish: (result: 'done') => void = () => {};
  const events = await mountPage({ runResult: new Promise((resolve) => (finish = resolve)) });
  const frame = await openWebPanel();
  await submitCompose(frame, 'shop.example', 'find a cheap lamp');
  await webviewReady(frame, 41);
  await events.progress({ turn: 1, action: { type: 'pin', value: 'cheapest: $12' }, digestSummary: { url: 'https://shop.example/a', title: 'Lamp A', elementCount: 3 } });
  await events.progress({ turn: 2, action: { type: 'navigate', value: 'https://shop.example/b' }, digestSummary: { url: 'https://shop.example/b', title: 'Lamp B', elementCount: 3 } });
  const pin = q('[aria-label="Pin page"]', panelOf(frame));
  assert.ok(pin, 'a run in flight offers Pin in the header');
  await click(pin);
  assert.ok(q('[aria-label="Unpin page"]', panelOf(frame)), 'the button shows the page is pinned');
  assert.equal(q('[data-digest-panel]'), null, 'no digest while the run is going');

  await events.progress({ turn: 3, action: { type: 'done', value: 'Lamp A, $12' }, digestSummary: { url: 'https://shop.example/b', title: 'Lamp B', elementCount: 3 } });
  await act(async () => finish('done'));
  await settle();
  const digest = q('[data-digest-panel]');
  assert.ok(digest, 'the digest opened once the run ended');
  assert.equal(q('[aria-label="Pin page"]', panelOf(frame)), null, 'no Pin once the run is over');
  assert.equal(q('[data-digest-goal]', digest)?.textContent, 'find a cheap lamp');
  assert.equal(q('[data-digest-outcome]', digest)?.textContent, 'Lamp A, $12');
  const cards = qa('[data-digest-pin]', digest);
  assert.deepEqual(cards.map((c) => c.getAttribute('data-digest-pin-by')), ['assistant', 'you']);
  assert.equal(q('[data-digest-note]', cards[0])?.textContent, 'cheapest: $12');
  assert.match(cards[1]!.textContent ?? '', /pinned by you/);

  const before = qa('[data-extra-webview]').length;
  await click(cards[0]!);
  await realWait(50);
  const frames = qa('[data-extra-webview]');
  assert.equal(frames.length, before + 1, 'a card opens its page in a new web panel');
  assert.equal(q('webview', frames.find((f) => f !== frame))?.getAttribute('src'), 'https://shop.example/a');
});

test('a run that pins nothing opens no digest', async () => {
  let finish: (result: 'done') => void = () => {};
  const events = await mountPage({ runResult: new Promise((resolve) => (finish = resolve)) });
  const frame = await openWebPanel();
  await submitCompose(frame, 'example.com', 'subscribe');
  await webviewReady(frame, 41);
  await events.progress({ turn: 1, action: { type: 'done' }, digestSummary: { url: 'https://example.com/', title: 'Home', elementCount: 3 } });
  await act(async () => finish('done'));
  await settle();
  assert.equal(q('[data-digest-panel]'), null);
});


/** Gives a fake `<webview>` a history it reports and records being moved through. */
function withHistory(webview: HTMLElement, state: { canGoBack: boolean; canGoForward: boolean }) {
  const calls: string[] = [];
  Object.assign(webview, {
    canGoBack: () => state.canGoBack,
    canGoForward: () => state.canGoForward,
    goBack: () => calls.push('goBack'),
    goForward: () => calls.push('goForward'),
    reload: () => calls.push('reload'),
  });
  return calls;
}

const navigated = (webview: HTMLElement, url: string) =>
  act(async () => {
    webview.dispatchEvent(Object.assign(new window.Event('did-navigate'), { url }));
  });

test('Back and Forward are on the page bar, off when the page cannot go that way, and move its history when it can', async () => {
  await mountPage();
  const frame = await openWebPanel();
  await submitCompose(frame, 'example.com');
  const webview = await webviewReady(frame, 21);
  const history = { canGoBack: false, canGoForward: false };
  const calls = withHistory(webview, history);
  await navigated(webview, 'https://example.com/');

  const bar = () => q('[data-page-bar]', panelOf(frame))!;
  const back = () => q('[aria-label="Back"]', bar()) as HTMLButtonElement;
  const forward = () => q('[aria-label="Forward"]', bar()) as HTMLButtonElement;
  assert.ok(back() && forward(), 'both buttons are there');
  assert.equal(back().disabled, true, 'nowhere to go back to on a first page');
  assert.equal(forward().disabled, true);
  const menu = await openPageMenu(frame);
  assert.equal(q('[aria-label="Back"]', menu) === null && q('[aria-label="Forward"]', menu) === null, true, 'and not in the menu as well');
  await closePageMenu(menu);

  history.canGoBack = true;
  await navigated(webview, 'https://example.com/pricing');
  assert.equal(back().disabled, false, 'a second page can go back');
  assert.equal(forward().disabled, true);
  const marksBefore = callsTo('reloadGate.markUserNavigation').length;
  await click(back());
  assert.deepEqual(calls, ['goBack']);
  assert.equal(callsTo('reloadGate.markUserNavigation').length, marksBefore + 1, 'the reload gate is told this was the person');

  history.canGoBack = false;
  history.canGoForward = true;
  await act(async () => {
    webview.dispatchEvent(Object.assign(new window.Event('did-navigate-in-page'), { url: 'https://example.com/', isMainFrame: true }));
  });
  assert.equal(back().disabled, true);
  assert.equal(forward().disabled, false);
  await click(forward());
  assert.deepEqual(calls, ['goBack', 'goForward']);
});

test('the page bar shows the host with a lock for https, a press on it edits the address, Open Location does the same, and Reload reloads', async () => {
  const events = await mountPage();
  const frame = await openWebPanel();
  await submitCompose(frame, 'example.com');
  const webview = await webviewReady(frame, 22);
  const calls = withHistory(webview, { canGoBack: false, canGoForward: false });
  await navigated(webview, 'https://example.com/a/page?q=1');
  const bar = q('[data-page-bar]', panelOf(frame))!;
  const address = () => q('[data-page-bar-address]', bar);
  assert.equal(address()?.textContent, 'New page', 'the page\'s title, not its address');
  assert.ok(q('[data-page-bar-lock]', bar), 'with a lock for https');
  await navigated(webview, 'http://example.org/');
  assert.equal(address()?.textContent, 'New page');
  assert.equal(q('[data-page-bar-lock]', bar), null, 'and none for plain http');

  await click(address()!);
  const input = q('input[aria-label="Address"]', bar) as HTMLInputElement;
  assert.equal(input?.value, 'http://example.org/', 'a press opens the whole address for editing');
  assert.equal(document.activeElement, input, 'with the keyboard in it');
  assert.equal(bar.hasAttribute('data-page-bar-shown'), true, 'the bar stays while it holds the keyboard');
  await change(input, 'example.net/x');
  await act(async () => {
    input.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  });
  await settle();
  assert.equal(q('webview', frame)?.getAttribute('src'), 'https://example.net/x', 'Enter goes to the typed address');
  assert.equal(q('input[aria-label="Address"]', bar), null, 'and the title is back');
  assert.equal(bar.hasAttribute('data-page-bar-shown'), true, 'and the bar stays, the title back in it');

  await events.command('open-location', 22);
  const located = q('input[aria-label="Address"]', bar);
  assert.equal(located !== null && document.activeElement === located, true, 'Open Location opens the address with the keyboard in it');
  await act(async () => {
    located!.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  });
  assert.equal(q('input[aria-label="Address"]', bar), null, 'Escape puts the title back');
  assert.equal(bar.hasAttribute('data-page-bar-shown'), true, 'and the bar stays');

  await click(q('[aria-label="Reload page"]', bar)!);
  assert.deepEqual(calls, ['reload']);
});

test('the page bar is always on a page that loaded, with no hover to bring it, and takes presses at once', async () => {
  await mountPage();
  const frame = await openWebPanel();
  await submitCompose(frame, 'example.com');
  const webview = await webviewReady(frame, 23);
  await navigated(webview, 'https://example.com/');
  const bar = q('[data-page-bar]', panelOf(frame))!;
  assert.equal(bar.hasAttribute('data-page-bar-shown'), true, 'shown with no hand near it');
  await act(async () => {
    webview.dispatchEvent(Object.assign(new window.Event('ipc-message'), { channel: 'sb:pointer-over', args: [false] }));
  });
  assert.equal(bar.hasAttribute('data-page-bar-shown'), true, 'and the hand leaving the window does not hide it');
  assert.equal(window.getComputedStyle(bar).pointerEvents === 'none', false, 'it takes presses');
  assert.equal(q('[data-page-bar-address]', bar)?.textContent, 'New page', 'the title is always in it');
  assert.equal(q('input[aria-label="Address"]', bar), null, 'and the address only after a press on the title');
});

test('menu commands act on the panel whose page had focus, else the active panel, and each panel keeps its own zoom', async () => {
  const events = await mountPage();
  const first = await openWebPanel();
  await submitCompose(first, 'example.com');
  const firstView = await webviewReady(first, 31);
  const second = await openWebPanel();
  await submitCompose(second, 'example.org');
  const secondView = await webviewReady(second, 32);
  const firstCalls = withHistory(firstView, { canGoBack: true, canGoForward: true });
  const secondCalls = withHistory(secondView, { canGoBack: true, canGoForward: true });
  assert.equal(events.commandListeners(), 1, 'one listener for the window, however many panels');
  const zooms = () => callsTo('webview.setZoom').map((c) => c.args);
  assert.deepEqual(zooms(), [[31, 1], [32, 1]], 'each page is told its zoom once it has an id');

  await events.command('reload', 31);
  await events.command('back', 32);
  await events.command('forward', 32);
  assert.deepEqual(firstCalls, ['reload']);
  assert.deepEqual(secondCalls, ['goBack', 'goForward']);

  await events.command('zoom-in', 31);
  await events.command('zoom-in', 31);
  await events.command('zoom-out', 32);
  assert.deepEqual(zooms().slice(2), [[31, 1.1], [31, 1.25], [32, 0.9]], 'one panel zooming leaves the other where it was');
  // Two presses with no render between them, as a held key sends them, are still two steps.
  await act(async () => {
    const item = (label: string) => q(`[aria-label="${label}"]`, q('[data-pill-rows]', panelOf(second))!)!;
    await click(q('[data-page-bar] [aria-label="More options"]', panelOf(second))!);
    item('Zoom in').dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    item('Zoom in').dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  });
  assert.deepEqual(zooms().at(-1), [32, 1.1], 'from 90%, two steps up');
  await closePageMenu(q('[data-pill-rows]', panelOf(second))!);
  let menu = await openPageMenu(first);
  assert.match(q('[aria-label="Zoom in"]', menu)!.textContent ?? '', /125%/, 'the menu shows the zoom');
  await click(q('[aria-label="Zoom out"]', menu)!);
  assert.deepEqual(zooms().at(-1), [31, 1.1], 'the menu\'s own zoom items do the same');
  await click(q('[aria-label="Actual size"]', menu)!);
  assert.deepEqual(zooms().at(-1), [31, 1]);
  assert.equal(q('[data-pill-rows] [aria-label="Actual size"]', panelOf(first)), null, 'no reset to offer at normal size, and the rows closed on the pick');
  await events.command('zoom-reset', 32);
  assert.deepEqual(zooms().at(-1), [32, 1]);

  // No page had focus: the command goes to the panel the person last pressed in.
  const before = [firstCalls.length, secondCalls.length];
  await act(async () => {
    const button = q('[data-page-bar] [aria-label="Reload page"]', panelOf(second))!;
    button.dispatchEvent(new window.MouseEvent('pointerdown', { bubbles: true }));
    button.focus();
  });
  await events.command('reload');
  assert.deepEqual([firstCalls.length, secondCalls.length], [before[0], before[1]! + 1], 'the active panel took it');
  // A page this window does not know (an ad's, say) is no reason to act on a different panel than the active one.
  await events.command('reload', 999);
  assert.equal(secondCalls.length, before[1]! + 2);
  menu = await openPageMenu(first);
  await closePageMenu(menu);
});

test('the Find command puts the keyboard in the panel\'s find field, and Find Next steps the search that is running', async () => {
  const events = await mountPage();
  const frame = await openWebPanel();
  await submitCompose(frame, 'example.com');
  const webview = await webviewReady(frame, 41);
  const finds: [string, { forward?: boolean; findNext?: boolean }][] = [];
  Object.assign(webview, { findInPage: (text: string, opts: { forward?: boolean; findNext?: boolean }) => finds.push([text, opts]), stopFindInPage: () => {} });
  const findField = () => q('[data-web-panel-footer] input[aria-label="Find in page"]', panelOf(frame)) as HTMLInputElement | null;
  assert.equal(findField(), null, 'control: no find field before one is asked for');

  await events.command('find-next', 41);
  const field = findField()!;
  assert.equal(document.activeElement === field && field !== null, true, 'with nothing searched, Find Next opens the find row and asks what to find');
  assert.equal(finds.length, 0);
  field.blur();

  await events.command('find', 41);
  assert.equal(document.activeElement, field);
  await change(field, 'plan');
  assert.deepEqual(finds.at(-1), ['plan', { forward: true, findNext: true }]);
  await events.command('find-next', 41);
  assert.deepEqual(finds.at(-1), ['plan', { forward: true, findNext: false }], 'Find Next steps forward');
  await events.command('find-previous', 41);
  assert.deepEqual(finds.at(-1), ['plan', { forward: false, findNext: false }], 'Find Previous steps back');
});

test('a page that cannot be loaded shows "Can\'t reach this site"; Try again reloads it and Search looks the site up', async () => {
  await mountPage();
  const frame = await openWebPanel();
  await submitCompose(frame, 'wanderfile.example');
  const webview = await webviewReady(frame, 51);
  const calls = withHistory(webview, { canGoBack: false, canGoForward: false });
  const fail = (over: Record<string, unknown> = {}) =>
    act(async () => {
      webview.dispatchEvent(Object.assign(new window.Event('did-fail-load'), { errorCode: -118, errorDescription: 'ERR_CONNECTION_TIMED_OUT', validatedURL: 'https://wanderfile.example/', isMainFrame: true, ...over }));
    });
  const page = () => q('[data-cant-reach]', frame);
  const button = (label: string) => qa('button', page()!).find((b) => b.textContent === label)!;

  await fail({ isMainFrame: false });
  assert.ok(!page(), 'a frame inside the page failing is not the page failing');
  await fail({ errorCode: -3 });
  assert.ok(!page(), 'a load dropped on purpose (replaced, or turned into a download) is no failure');

  await fail();
  assert.ok(page(), 'control: a real failure shows the page');
  assert.match(page()!.textContent ?? '', /Can't reach this site/);
  assert.equal(q('[data-cant-reach-detail]', frame)!.textContent, 'wanderfile.example took too long to answer. Check the address, or your connection.');
  assert.ok(q('webview', frame), 'the webview stays mounted under it, with its history');

  await click(button('Try again'));
  assert.deepEqual(calls, ['reload']);
  assert.ok(!page(), 'the page gives way while it tries');
  await fail({ errorCode: -105, errorDescription: 'ERR_NAME_NOT_RESOLVED' });
  assert.match(q('[data-cant-reach-detail]', frame)!.textContent ?? '', /could not be found/, 'a second failure says what went wrong this time');

  // Chromium's own error page is part of the failed load; any other page starting to load takes the notice down.
  const start = (url: string, more: Record<string, unknown> = {}) =>
    act(async () => {
      webview.dispatchEvent(Object.assign(new window.Event('did-start-navigation'), { url, isInPlace: false, isMainFrame: true, ...more }));
    });
  await start('chrome-error://chromewebdata/');
  assert.ok(page(), 'still showing');
  await start('https://wanderfile.example/#x', { isInPlace: true });
  await start('https://ads.example/frame', { isMainFrame: false });
  assert.ok(page(), 'a hash change or a frame is not a new page');
  await start('https://example.com/');
  assert.ok(!page());

  await fail();
  await click(button('Search for it instead'));
  await settle();
  assert.equal(q('webview', frame)!.getAttribute('src'), 'https://duckduckgo.com/?q=wanderfile.example', 'a search for the site, not the address again');
});

/** A web panel with a loaded page whose history can go back, for the tests of the failed-load page, find and zoom. */
async function openLoadedPage(id: number) {
  const events = await mountPage({ hasKey: true });
  const frame = await openWebPanel();
  await submitCompose(frame, 'https://wanderfile.example');
  const webview = await webviewReady(frame, id);
  const calls = withHistory(webview, { canGoBack: true, canGoForward: false });
  await navigated(webview, 'https://wanderfile.example/');
  const panel = panelOf(frame);
  const failLoad = () =>
    act(async () => {
      webview.dispatchEvent(Object.assign(new window.Event('did-fail-load'), { errorCode: -118, errorDescription: 'ERR_CONNECTION_TIMED_OUT', validatedURL: 'https://wanderfile.example/', isMainFrame: true }));
    });
  const pill = () => q('[data-web-panel-address]', panel);
  return { frame, webview, calls, panel, failLoad, pill, events };
}

const headerAddress = (panel: Element) => q('[data-panel-header] input[aria-label="Address"], input[aria-label="Address"]', panel) as HTMLInputElement | null;

test('Open Location still opens the address while the page bar is away: on a page that did not load, and while finding', async () => {
  const { webview, panel, failLoad, events } = await openLoadedPage(73);
  Object.assign(webview, { findInPage: () => {}, stopFindInPage: () => {} });
  assert.equal(headerAddress(panel), null, 'control: no address field is open');
  await events.command('open-location', 73);
  assert.ok(headerAddress(panel), 'control: with the page bar up, Open Location opens the address');
  assert.equal(q('[data-page-bar] input[aria-label="Address"]', panel) !== null, true, 'in the bar');
  await act(async () => void headerAddress(panel)!.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
  assert.equal(headerAddress(panel), null);

  await events.command('find', 73);
  assert.ok(q('[data-web-panel-footer] input[aria-label="Find in page"]', panel), 'control: the find row is open, so the page bar is away');
  await events.command('open-location', 73);
  const found = headerAddress(panel);
  assert.ok(found, 'while finding, Open Location opens the address in the header');
  assert.equal(document.activeElement, found, 'with the keyboard in it');
  assert.equal(q('[data-page-bar] input[aria-label="Address"]', panel), null, 'and not in the hidden page bar');
  await act(async () => void found!.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
  assert.equal(headerAddress(panel), null);

  await failLoad();
  await events.command('open-location', 73);
  const failed = headerAddress(panel);
  assert.ok(failed, 'on a page that did not load, Open Location opens the address in the header');
  assert.equal(document.activeElement, failed);
});

test('a page that did not load: the header shows its address, and back, forward, Give me a task and "..." are under the frame', async () => {
  const { frame, calls, panel, failLoad, pill } = await openLoadedPage(72);
  assert.equal(pill(), null, 'control: a page that loaded keeps its title in the header');
  assert.equal(q('[data-failed-footer]', panel), null, 'control: and its normal footer');
  const bar = q('[data-page-bar]', panel)!;
  const rect = { left: 0, top: 0, right: 300, bottom: 600, width: 300, height: 600, x: 0, y: 0, toJSON: () => ({}) };
  bar.parentElement!.getBoundingClientRect = () => rect as DOMRect;
  await act(async () => void document.body.dispatchEvent(new window.MouseEvent('pointermove', { clientX: 100, clientY: 580, bubbles: true })));
  assert.equal(bar.hasAttribute('data-page-bar-shown'), true, 'control: with the hand near the bottom the bar shows on a page that loaded');

  await failLoad();
  assert.ok(q('[data-cant-reach]', frame), 'control: the page did not load');
  assert.equal(pill()?.textContent, 'wanderfile.example', 'the header shows the host as a pill');
  assert.ok(q('[data-address-lock]', pill()!), 'with a lock for https');
  assert.equal(pill()!.getAttribute('title'), 'https://wanderfile.example/', 'and the whole address on hover');
  assert.equal(pill()!.textContent === 'New page', false);

  const footer = q('[data-failed-footer]', panel)!;
  assert.ok(footer, 'the footer holds the page\'s tools');
  const labels = qa('button', footer).map((b) => b.getAttribute('aria-label'));
  assert.deepEqual(labels, ['Back', 'Forward', 'Give me a task', 'More options']);
  assert.equal((q('[aria-label="Forward"]', footer) as HTMLButtonElement).disabled, true, 'nowhere to go forward to');
  await click(q('[aria-label="Back"]', footer)!);
  assert.deepEqual(calls, ['goBack'], 'Back goes back');
  assert.equal(bar.hasAttribute('data-page-bar-shown'), false, 'the hand is still near, and the page bar does not also float under the cover');

  await click(q('[data-address-reload]', pill()!)!);
  assert.deepEqual(calls, ['goBack', 'reload'], 'the glyph in the pill reloads');
  assert.ok(q('input[aria-label="Address"]', panel) === null, 'and does not open the address');

  await click(q('[aria-label="More options"]', footer)!);
  await settle();
  const menu = qa('[role="menu"]').at(-1)!;
  assert.deepEqual(qa('[role="menuitem"]', menu).map((i) => i.getAttribute('aria-label')), ['Copy URL'], 'the menu offers what a page that did not load can do: copy its address, with no find, reader view or zoom');
  await closePageMenu(menu);

  await click(qa('button', q('[data-cant-reach]', frame)!).find((b) => b.textContent === 'Try again')!);
  assert.equal(pill(), null, 'once it loads again the title is back');
  assert.equal(q('[data-failed-footer]', panel), null);
});

test('the error page\'s icon is 35 px with room before the heading', async () => {
  const { frame, failLoad } = await openLoadedPage(73);
  await failLoad();
  const icon = q('[data-cant-reach-icon]', frame)!;
  assert.equal(window.getComputedStyle(icon).fontSize, '35px');
  assert.equal(window.getComputedStyle(icon).marginBottom, '20px', 'its spacing to the heading');
});

test('a page that is not at 100% shows the zoom pill at its top right, which steps and resets, and the address replaces the title', async () => {
  const { frame, panel, pill } = await openLoadedPage(74);
  const zooms = () => callsTo('webview.setZoom').map((c) => c.args);
  const zoomPill = () => q('[data-zoom-pill]', frame)!;
  assert.equal(zoomPill().hasAttribute('data-zoom-pill-shown'), false, 'control: at 100% it is not shown');
  assert.equal(pill(), null);

  const menu = await openPageMenu(frame);
  await click(q('[aria-label="Zoom in"]', menu)!);
  await closePageMenu(menu);
  assert.equal(zoomPill().hasAttribute('data-zoom-pill-shown'), true, 'zoomed, it is shown');
  assert.equal(q('[data-zoom-percent]', zoomPill())!.textContent, '110%');
  assert.equal(pill()?.textContent, 'wanderfile.example', 'and the header says which address is zoomed');

  await click(q('[aria-label="Zoom in"]', zoomPill())!);
  assert.equal(q('[data-zoom-percent]', zoomPill())!.textContent, '125%', 'plus steps to the next stop');
  assert.deepEqual(zooms().at(-1), [74, 1.25], 'and the page is told');
  await click(q('[aria-label="Zoom out"]', zoomPill())!);
  await click(q('[aria-label="Zoom out"]', zoomPill())!);
  assert.equal(q('[data-zoom-percent]', zoomPill())!.textContent, '100%', 'minus steps back');
  assert.equal(zoomPill().hasAttribute('data-zoom-pill-shown'), false, 'at 100% it goes again');
  await act(async () => void zoomPill().dispatchEvent(new window.MouseEvent('pointerover', { bubbles: true })));
  assert.equal(zoomPill().hasAttribute('data-zoom-pill-shown'), true, 'while the pointer is on it, it stays at 100%');
  await click(q('[aria-label="Zoom out"]', zoomPill())!);
  assert.equal(q('[data-zoom-percent]', zoomPill())!.textContent, '90%', 'and steps on past 100% from under the hand');
  await click(q('[aria-label="Zoom in"]', zoomPill())!);
  await act(async () => void zoomPill().dispatchEvent(new window.MouseEvent('pointerout', { bubbles: true })));
  assert.equal(zoomPill().hasAttribute('data-zoom-pill-shown'), false, 'once the pointer leaves, it goes');
  await click(q('[aria-label="Zoom out"]', zoomPill())!);
  assert.equal(q('[data-zoom-percent]', zoomPill())!.textContent, '90%');
  await click(q('[aria-label="Reset zoom"]', zoomPill())!);
  assert.deepEqual(zooms().at(-1), [74, 1], 'Reset puts the page at normal size');
  assert.equal(zoomPill().hasAttribute('data-zoom-pill-shown'), false);
  assert.equal(panel.contains(zoomPill()), true);
});

test('the zoom pill is not drawn over a page that did not load', async () => {
  const { frame, failLoad } = await openLoadedPage(75);
  const menu = await openPageMenu(frame);
  await click(q('[aria-label="Zoom in"]', menu)!);
  await closePageMenu(menu);
  assert.ok(q('[data-zoom-pill]', frame), 'control: zoomed, the pill is there');
  await failLoad();
  assert.equal(q('[data-zoom-pill]', frame), null);
});

test('while the find row is open the page bar stays off the page, and the header shows the address; the count reads "1 of 7"', async () => {
  const { frame, webview, panel, pill } = await openLoadedPage(76);
  Object.assign(webview, { findInPage: () => {}, stopFindInPage: () => {} });
  const bar = () => q('[data-page-bar]', panel)!;
  // jsdom lays nothing out: the page is 300 by 600 at the window's corner, and the hand is near its bottom edge.
  const rect = { left: 0, top: 0, right: 300, bottom: 600, width: 300, height: 600, x: 0, y: 0, toJSON: () => ({}) };
  bar().parentElement!.getBoundingClientRect = () => rect as DOMRect;
  const nearBottom = () =>
    act(async () => {
      document.body.dispatchEvent(new window.MouseEvent('pointermove', { clientX: 100, clientY: 580, bubbles: true }));
    });
  await nearBottom();
  await realWait(200);
  assert.equal(bar().hasAttribute('data-page-bar-shown'), true, 'control: with the hand near the bottom the bar shows');
  assert.equal(pill(), null);

  const menu = await openPageMenu(frame);
  await click(q('[aria-label="Find in page"]', menu)!);
  await realWait(450);
  const footer = q('[data-web-panel-footer]', panel)!;
  await change(q('input[aria-label="Find in page"]', footer) as HTMLInputElement, 'plan');
  await act(async () => {
    webview.dispatchEvent(Object.assign(new window.Event('found-in-page'), { result: { activeMatchOrdinal: 1, matches: 7 } }));
  });
  assert.equal(q('[data-find-count]', footer)!.textContent, '1 of 7');
  await nearBottom();
  assert.equal(bar().hasAttribute('data-page-bar-shown'), false, 'the hand is still near, and the bar stays off the page');
  assert.equal(pill()?.textContent, 'wanderfile.example', 'the header shows the address');

  await click(q('[aria-label="Done finding"]', footer)!);
  await nearBottom();
  await realWait(200);
  assert.equal(bar().hasAttribute('data-page-bar-shown'), true, 'Done gives the bar back');
  assert.equal(pill(), null, 'and the title');
});

test('the engine chosen in Settings is where the address bar\'s search and "Search for it instead" go', async () => {
  await mountPage({ hasKey: false });
  await openSettings();
  await settle();
  const pick = q('input[data-search-engine="bing"]') as HTMLInputElement;
  assert.ok(pick, 'Settings holds the search engine choice');
  assert.equal((q('input[data-search-engine="auto"]') as HTMLInputElement).checked, true, 'today\'s rule until the person chooses');
  await click(pick);
  const frame = await openWebPanel();
  await submitCompose(frame, 'wanderfile.example');
  const webview = await webviewReady(frame, 61);
  withHistory(webview, { canGoBack: false, canGoForward: false });

  await click(q('[data-web-panel-title]', panelOf(frame))!);
  const address = q('input[aria-label="Address"]', panelOf(frame)) as HTMLInputElement;
  await change(address, 'two words');
  await act(async () => {
    address.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  });
  await settle();
  assert.equal(q('webview', frame)!.getAttribute('src'), 'https://www.bing.com/search?q=two%20words');

  await act(async () => {
    webview.dispatchEvent(Object.assign(new window.Event('did-fail-load'), { errorCode: -105, errorDescription: 'ERR_NAME_NOT_RESOLVED', validatedURL: 'https://wanderfile.example/', isMainFrame: true }));
  });
  await click(qa('button', q('[data-cant-reach]', frame)!).find((b) => b.textContent === 'Search for it instead')!);
  await settle();
  assert.equal(q('webview', frame)!.getAttribute('src'), 'https://www.bing.com/search?q=wanderfile.example');
});

test('a run drives its page at normal size, and the panel\'s zoom comes back when the run ends', async () => {
  let finish: (result: 'done') => void = () => {};
  const events = await mountPage({ runResult: new Promise((resolve) => (finish = resolve)) });
  const frame = await openWebPanel();
  await submitCompose(frame, 'example.com');
  await webviewReady(frame, 61);
  const zooms = () => callsTo('webview.setZoom').map((c) => c.args);
  await events.command('zoom-in', 61);
  assert.deepEqual(zooms().at(-1), [61, 1.1]);

  await sendAssistantGoal(await giveTask(frame), 'read the page');
  await settle();
  assert.equal(callsTo('act.start').length, 1, 'control: the run started');
  assert.deepEqual(zooms().at(-1), [61, 1], 'the run sees the page at normal size');
  await act(async () => finish('done'));
  await settle();
  assert.deepEqual(zooms().at(-1), [61, 1.1], 'the person\'s zoom is back');
});

test('a panel opened only to download a file closes; a panel with a page stays on it and says so', async () => {
  const events = await mountPage();
  const withPage = await openWebPanel();
  await submitCompose(withPage, 'example.com');
  const pageView = await webviewReady(withPage, 71);
  Object.assign(pageView, { getURL: () => 'https://example.com/docs' });
  const forFile = await openWebPanel();
  await submitCompose(forFile, 'files.example/a.zip');
  // The link was a download from its first byte: this guest attached, but never loaded a page to report its id with.
  Object.assign(q('webview', forFile)!, { getWebContentsId: () => 72, getURL: () => '' });
  assert.equal(qa('webview').length, 2, 'control: both panels are showing');

  await events.download(1, 999);
  assert.equal(qa('webview').length, 2, 'a download from some other page changes neither');

  await events.download(2, 72);
  await realWait(800);
  await settle();
  assert.deepEqual(qa('webview').map((w) => w.getAttribute('src')), ['https://example.com'], 'the panel that was only ever the download is gone');

  await events.download(3, 71);
  await realWait(800);
  await settle();
  assert.equal(qa('webview').length, 1, 'the panel with a page stays');
  assert.equal(headerUrl(withPage), 'https://example.com/docs', 'and its header says where its page is');
});

test('a panel closed because its link was only a download is not put in History; a page the person closes is', async () => {
  const events = await mountPage();
  const withPage = await openWebPanel();
  await submitCompose(withPage, 'example.com');
  await webviewReady(withPage, 71);
  const forFile = await openWebPanel();
  await submitCompose(forFile, 'files.example/a.zip');
  Object.assign(q('webview', forFile)!, { getWebContentsId: () => 72, getURL: () => '' });
  const logged = () => callsTo('closedPages.record').length;
  const before = logged();

  await events.download(2, 72);
  await realWait(800);
  await settle();
  assert.equal(qa('webview').length, 1, 'control: the download-only panel closed');
  assert.equal(logged(), before, 'and History was not told');

  await click(q('[aria-label="Close panel"]', panelOf(withPage))!);
  await realWait(800);
  await settle();
  assert.equal(qa('webview').length, 0, 'control: a page the person closes goes');
  assert.equal(logged(), before + 1, 'and that one is in History');
});

test('menu commands leave the pages alone while the Assistant\'s cover is over the workspace', async () => {
  const events = await mountPage();
  const frame = await openWebPanel();
  await submitCompose(frame, 'example.com');
  const webview = await webviewReady(frame, 81);
  const calls = withHistory(webview, { canGoBack: true, canGoForward: false });
  await events.command('reload', 81);
  assert.deepEqual(calls, ['reload'], 'control: the command reaches the page');

  const cover = document.createElement('div');
  cover.setAttribute('data-agent-workspace-cover', '');
  document.body.append(cover);
  try {
    await events.command('reload', 81);
    await events.command('back', 81);
    await events.command('zoom-in', 81);
    assert.deepEqual(calls, ['reload'], 'nothing more happened under the cover');
    assert.deepEqual(callsTo('webview.setZoom').at(-1)?.args, [81, 1]);
  } finally {
    cover.remove();
  }
  await events.command('back', 81);
  assert.deepEqual(calls, ['reload', 'goBack'], 'and commands work again once it lifts');
});
