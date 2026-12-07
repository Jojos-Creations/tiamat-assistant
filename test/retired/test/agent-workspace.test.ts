/**
 * The workspace the Assistant is using: marked with a banner and a Cancel button, covered so the person cannot use its pages until
 * the run ends or is cancelled, and read by the run for the other pages already open in it. Harness import stays FIRST.
 */
import { cleanup, installFakeBridge, mount, realWait, settle } from './support/dom-harness.js';
import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { act, createElement } from 'react';
import type { ColumnState, ColumnStorage, WorkspaceColumnHandle, WorkspaceState } from 'phonux';
import { reportMaximized } from 'phonux/testing';
import { AppColumn } from '../client/src/app/AppColumn.js';
import { createAppColumn } from '../client/src/app/workspace/appColumn.js';
import { requestGoal, resetActRunsForTests } from '../addons/assistant/renderer/actRuns.js';
import { resetAiKeyForTests } from '../addons/assistant/renderer/aiKey.js';
import type { RunProgress } from '../client/src/bridge.js';
import type { WallEvent } from '../addons/assistant/renderer/assistantTypes.js';
import type { PayPause } from '../addons/assistant/renderer/assistant/payPause.js';
import { ARM_MS } from '../addons/assistant/act/site-step.js';
import { resetPayPauseForTests } from '../addons/assistant/renderer/assistant/payPause.js';
import { PAUSE_NOTICES } from '../addons/assistant/act/pay-step.js';
import { inReach } from '../addons/assistant/renderer/agentWorkspace/AgentWorkspaceBanner.js';
import { clipAround, coverFoot, staysUsable } from '../addons/assistant/renderer/agentWorkspace/coverHole.js';
import { movesRow, wheelsSideways } from '../addons/assistant/renderer/agentWorkspace/holdRow.js';
import { dragsSideways } from '../addons/assistant/renderer/agentWorkspace/holdStill.js';
import { resetPageAssistantsForTests } from '../addons/assistant/renderer/assistant/pageAssistants.js';
import { WEB_VIEW } from '../client/src/tiamatbrowser/webPanelModel.js';
import { deleteOffered } from './support/title-menu.js';
import { resetWebPanelPagesForTests } from '../client/src/tiamatbrowser/webPanelPages.js';

afterEach(async () => {
  await cleanup();
  resetWebPanelPagesForTests();
  resetActRunsForTests();
  resetPageAssistantsForTests();
  resetPayPauseForTests();
  resetAiKeyForTests(); // the key's status is cached, and one test here runs without a key
});

/** The main process, played by the test: what each start was asked, the cancels, and the run's events. */
let starts: unknown[][] = [];
let cancels = 0;
let progressListener: ((p: RunProgress) => void) | null = null;
let wallListener: ((w: WallEvent) => void) | null = null;
let pauseListener: ((p: PayPause | null) => void) | null = null;
let answers: unknown[][] = [];
let endRun: (result: string) => void = () => undefined;

async function mountColumn(hasKey = true): Promise<WorkspaceColumnHandle> {
  installFakeBridge();
  starts = [];
  cancels = 0;
  answers = [];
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
      onPause: (l: (p: PayPause | null) => void) => {
        pauseListener = l;
        return () => (pauseListener = null);
      },
      answerPause: (...args: unknown[]) => {
        answers.push(args);
        return Promise.resolve(true);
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
const banner = () => q('[data-agent-workspace-banner]');
const cover = () => q('[data-agent-workspace-cover]');
const title = (): HTMLElement => q('[data-space-row] [data-workspace-name-input]') as HTMLElement;

test('a run marks and covers its workspace, keeps focus out of its pages, and Cancel stops it', async () => {
  const column = await mountColumn();
  await openPage(column, 0, 'page-a', 'https://a.example/', 41);
  await openPage(column, 0, 'page-b', 'https://b.example/list', 42);
  await poll();
  assert.equal(banner(), null, 'nothing is marked before a run');
  assert.ok(q('[data-lock-workspace-fab]'), 'positive control: the PIN lock button shows on an idle workspace');
  assert.equal(await deleteOffered(column, 'main'), true, 'positive control: and its title menu offers Delete');

  const inRow = q('[data-workspace-id="main"] [data-page-bar] button') ?? q('[data-workspace-id="main"] [data-panel-frame] button');
  assert.ok(inRow, 'a control inside the row to try to focus');
  await act(async () => (inRow as HTMLElement).focus());
  assert.ok(document.activeElement === inRow, 'positive control: the control takes focus before a run');

  await act(async () => requestGoal('page-a', 'compare the pages I have open'));
  await settle();
  assert.equal(starts.length, 1, 'the run started');
  assert.deepEqual((starts[0]![3] as { openPages?: number[] }).openPages, [42], 'the run is handed the other page in the workspace, not its own');
  await poll();
  assert.equal(banner()?.getAttribute('data-agent-workspace-banner'), 'working');
  assert.match(banner()!.textContent ?? '', /The Assistant is using this space/);
  assert.ok(cover(), 'the row is covered');
  assert.equal(q('[data-lock-workspace-fab]'), null, 'no PIN lock: it would take the run\'s page away');
  assert.equal(await deleteOffered(column, 'main'), false, 'no Delete: it would close the run\'s page');

  assert.ok(document.activeElement === cover(), 'focus already inside the row when the run starts moves to the cover');
  const key = (k: string): boolean => cover()!.dispatchEvent(new window.KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));
  assert.equal(key('a'), false, 'the cover swallows a key meant for the page');
  assert.equal(key('Tab'), true, 'but lets Tab through, to reach Cancel');
  await act(async () => title().focus());
  await act(async () => (inRow as HTMLElement).focus());
  assert.ok(document.activeElement === cover(), 'focus moved into the row goes to the cover');
  await act(async () => title().focus());
  assert.ok(document.activeElement === title(), 'the bands around the row stay usable');

  await act(async () => (q('[data-agent-workspace-cancel]') as HTMLElement).click());
  assert.equal(cancels, 1, 'Cancel stops the run');
  await act(async () => endRun('stopped'));
  await poll();
  assert.equal(banner(), null, 'the mark goes once the run has stopped');
  assert.equal(cover(), null);
  assert.equal(await deleteOffered(column, 'main'), true, 'and Delete is back');
});

test('the cover lifts while the run waits for the person to sign in, and comes back when it resumes', async () => {
  const column = await mountColumn();
  await openPage(column, 0, 'page-a', 'https://a.example/', 41);
  await act(async () => requestGoal('page-a', 'check my orders'));
  await settle();
  await poll();
  assert.ok(cover(), 'positive control: covered while the Assistant works');
  await act(async () => wallListener?.({ type: 'wall-detected', kind: 'login', reason: 'password field', url: 'https://a.example/login' }));
  await settle();
  assert.equal(cover(), null, 'the person can sign in on the page');
  assert.equal(banner()?.getAttribute('data-agent-workspace-banner'), 'waiting');
  assert.ok(q('[data-agent-workspace-cancel]'), 'Cancel is still offered');
  await act(async () => wallListener?.({ type: 'wall-resumed', kind: 'login', url: 'https://a.example/orders' }));
  await settle();
  assert.ok(cover(), 'covered again once the run resumes');
  await act(async () => progressListener?.({ turn: 1, action: { type: 'done', value: 'ok' }, digestSummary: { url: 'https://a.example/orders', title: 'Orders', elementCount: 1 } }));
  await act(async () => endRun('done'));
  await poll();
  assert.equal(banner(), null, 'nothing is marked once the run is done');
});

test('only the workspace the run uses is marked: another workspace in view is left alone', async () => {
  const column = await mountColumn();
  await openPage(column, 1, 'page-far', 'https://far.example/', 51);
  await act(async () => requestGoal('page-far', 'read it'));
  await settle();
  assert.equal(starts.length, 1, 'the run started in the workspace out of view');
  assert.equal((starts[0]![3] as { openPages?: number[] }).openPages, undefined, 'a workspace with no other pages hands none');
  await poll();
  assert.equal(banner(), null, 'the workspace in view is not the Assistant\'s');
  await act(async () => void column.scrollTo(1));
  await poll();
  assert.ok(banner() && cover(), 'moving to the Assistant\'s workspace shows the mark and the cover');
  await act(async () => endRun('done'));
});

test('the run\'s Assistant panel stays usable under the cover: the keyboard may rest on Stop, and the cover is cut out over the panel', async () => {
  const column = await mountColumn();
  await openPage(column, 0, 'page-a', 'https://a.example/', 41);
  await act(async () => requestGoal('page-a', 'read it'));
  await settle();
  await poll();
  assert.equal(cover() !== null, true, 'positive control: the row is covered');
  const panel = q('[data-assistant-panel][data-assistant-page="page-a"]') as HTMLElement | null;
  assert.equal(panel !== null, true, 'the run opened its Assistant panel');
  const stop = q('[data-assistant-panel] [data-assistant-stop]') as HTMLElement;

  await act(async () => stop.focus());
  assert.equal(document.activeElement === stop, true, 'Stop keeps the keyboard');
  const inPage = q('[data-workspace-id="main"] [data-page-bar] button') as HTMLElement;
  await act(async () => inPage.focus());
  assert.equal(document.activeElement === cover(), true, 'control: a control of the page under the run still loses it to the cover');
  assert.equal(staysUsable(stop, 'page-b'), false, 'another page\'s run would not leave this panel usable');

  (cover() as HTMLElement).getBoundingClientRect = box(0, 100, 1000, 700);
  panel!.getBoundingClientRect = box(400, 150, 700, 650);
  await realWait(250);
  const clip = (cover() as HTMLElement).style.getPropertyValue('clip-path');
  assert.equal(clip, clipAround(1000, 600, { left: 400, top: 50, right: 700, bottom: 550 }), 'the hole follows the panel, in the cover\'s own coordinates');
  assert.match(clip, /^polygon\(evenodd, .*400px 50px, 400px 550px, 700px 550px, 700px 50px, 400px 50px\)$/);
  await act(async () => endRun('done'));
});

const box = (left: number, top: number, right: number, bottom: number) => () => ({ left, top, right, bottom, width: right - left, height: bottom - top, x: left, y: top, toJSON: () => ({}) }) as DOMRect;

test('the banner with Cancel goes while the run\'s own Stop can be pressed, and is back when the panel is scrolled away', async (t) => {
  const column = await mountColumn();
  await openPage(column, 0, 'page-a', 'https://a.example/', 41);
  await act(async () => requestGoal('page-a', 'read it'));
  await settle();
  await poll();
  const stop = q('[data-assistant-panel][data-assistant-page="page-a"] [data-assistant-stop]') as HTMLElement;
  assert.equal(stop !== null && cover() !== null, true, 'positive control: the run shows Stop in its panel and covers the row');
  assert.equal(banner() !== null, true, 'a Stop that is drawn nowhere leaves the banner up');

  // jsdom lays nothing out, so what a press at a point would land on is said here.
  let under: Element | null = null;
  const doc = document as unknown as { elementFromPoint?: (x: number, y: number) => Element | null };
  t.after(() => void delete doc.elementFromPoint);
  stop.getBoundingClientRect = box(500, 300, 560, 330);
  await act(async () => realWait(250));
  assert.equal(banner() !== null, true, 'a Stop whose place cannot be asked about is not taken as pressable');
  const asked: [number, number][] = [];
  doc.elementFromPoint = (x, y) => (asked.push([x, y]), under);
  under = stop;
  await act(async () => realWait(250));
  assert.equal(banner() === null, true, 'Stop on screen: no second way to stop over the panel');
  assert.deepEqual(asked.at(-1), [530, 315], 'it is the middle of Stop that is asked about');
  assert.equal(cover() !== null, true, 'the pages stay covered all the same');

  under = document.body;
  await act(async () => realWait(250));
  assert.equal(banner() !== null, true, 'something lying over Stop, a page that fills the window say: the banner is back');
  under = stop.firstElementChild ?? stop;
  await act(async () => realWait(250));
  assert.equal(banner() === null, true, 'control: uncovered again, gone again');
  under = stop;

  stop.getBoundingClientRect = box(window.innerWidth + 200, 300, window.innerWidth + 260, 330);
  await act(async () => realWait(250));
  assert.equal(banner()?.getAttribute('data-agent-workspace-banner'), 'working', 'the panel scrolled out of the window: the banner is back');
  assert.equal(q('[data-agent-workspace-cancel]') !== null, true, 'with its Cancel');

  stop.getBoundingClientRect = box(500, 300, 560, 330);
  await act(async () => realWait(250));
  assert.equal(banner() === null, true, 'control: in reach again, gone again');
  await act(async () => wallListener?.({ type: 'wall-detected', kind: 'login', reason: 'sign in', url: 'https://a.example/login' } as WallEvent));
  await poll();
  assert.equal(banner()?.getAttribute('data-agent-workspace-banner'), 'waiting', 'a run that waits for the person always says so');
  await act(async () => endRun('done'));
});

test('a Stop taken out of the page brings the banner back at once, not at the next look', async (t) => {
  const column = await mountColumn();
  await openPage(column, 0, 'page-a', 'https://a.example/', 41);
  await act(async () => requestGoal('page-a', 'read it'));
  await settle();
  await poll();
  const stop = q('[data-assistant-panel][data-assistant-page="page-a"] [data-assistant-stop]') as HTMLElement;
  const doc = document as unknown as { elementFromPoint?: (x: number, y: number) => Element | null };
  t.after(() => void delete doc.elementFromPoint);
  doc.elementFromPoint = () => stop;
  stop.getBoundingClientRect = box(500, 300, 560, 330);
  await act(async () => realWait(250));
  assert.equal(banner() === null && stop.isConnected, true, 'positive control: Stop can be pressed and no banner is drawn');
  let sentBack = 0;
  let home = (): void => {};
  await act(async () => void (home = reportMaximized({ root: () => q('[data-assistant-panel]'), toggle: () => (sentBack++, true) }, 'maximized')));
  await act(async () => realWait(150));
  assert.equal(sentBack, 0, 'a panel that fills the window with Stop still pressable is left as it is');
  await act(async () => home());
  const parent = stop.parentElement!;
  parent.removeChild(stop);
  // One turn of the event loop, far inside the 100 ms between two looks.
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(banner() !== null, true, 'the banner is drawn before the next look');
  await act(async () => endRun('done'));
});

test('over a page that fills the window the banner joins the top layer after it, and leaves it when the page is back in its slot', async (t) => {
  const proto = window.HTMLElement.prototype as unknown as { showPopover?: () => void; hidePopover?: () => void };
  const shown: Element[] = [];
  const matches = window.Element.prototype.matches;
  proto.showPopover = function (this: Element) { shown.push(this); };
  proto.hidePopover = function (this: Element) { shown.splice(shown.indexOf(this), 1); };
  window.Element.prototype.matches = function (this: Element, selector: string) { return selector === ':popover-open' ? shown.includes(this) : matches.call(this, selector); };
  t.after(() => {
    delete proto.showPopover;
    delete proto.hidePopover;
    window.Element.prototype.matches = matches;
  });
  const column = await mountColumn();
  await openPage(column, 0, 'page-a', 'https://a.example/', 41);
  await act(async () => requestGoal('page-a', 'read it'));
  await settle();
  await poll();
  const drawn = banner() as HTMLElement;
  assert.equal(drawn !== null, true, 'positive control: with Stop pressable nowhere the banner is drawn');
  assert.equal(drawn.hasAttribute('popover') || shown.includes(drawn), false, 'control: with no page filling the window it keeps its place under the app\'s dialogs');

  let home = (): void => {};
  let sentBack = 0;
  await act(async () => void (home = reportMaximized({ root: () => q('[data-extra-webview]'), toggle: () => (sentBack++, true) }, 'maximized')));
  await settle();
  assert.equal(sentBack, 1, 'a page fills the window over a Stop that cannot be pressed: it is sent back to its slot, once');
  assert.equal(drawn.getAttribute('popover'), 'manual', 'and for as long as it still fills the window the banner is lifted');
  assert.equal(shown.at(-1) === drawn, true, 'and shown in the top layer, after the page');
  await act(async () => home());
  await settle();
  assert.equal(drawn.hasAttribute('popover') || shown.includes(drawn), false, 'the page back in its slot: the banner is back in its place');
  await act(async () => endRun('done'));
});

test('inReach wants the middle of a drawn Stop inside the window', () => {
  assert.equal(inReach({ left: 10, top: 10, right: 60, bottom: 40 }, 1000, 700), true);
  assert.equal(inReach({ left: 0, top: 0, right: 0, bottom: 0 }, 1000, 700), false, 'not drawn');
  assert.equal(inReach({ left: 980, top: 10, right: 1060, bottom: 40 }, 1000, 700), false, 'more than half past the right edge');
  assert.equal(inReach({ left: -70, top: 10, right: -10, bottom: 40 }, 1000, 700), false, 'off to the left');
  assert.equal(inReach({ left: 10, top: 690, right: 60, bottom: 740 }, 1000, 700), false, 'under the bottom edge');
});

/** Option+A as a browser sends it: the physical key, with Alt held. Returns whether the app took the key. */
const pressAssistantChord = async (target: EventTarget, more: KeyboardEventInit = {}): Promise<boolean> => {
  const event = new window.KeyboardEvent('keydown', { code: 'KeyA', key: 'å', altKey: true, bubbles: true, cancelable: true, ...more });
  await act(async () => void target.dispatchEvent(event));
  await realWait(50);
  return event.defaultPrevented;
};
const assistants = (): number => document.querySelectorAll('[data-assistant-panel]').length;
const assistantField = (): HTMLElement | null => q('[data-assistant-footer] input') as HTMLElement | null;

test('Option+A opens the Assistant for the page in use with the keyboard in its field, and leaves the key to a text field', async () => {
  const column = await mountColumn();
  await openPage(column, 0, 'page-a', 'https://a.example/', 41);
  await act(async () => (q('[data-workspace-id="main"] [data-page-bar-address]') as HTMLElement | null)?.click());
  const typing = q('[data-workspace-id="main"] [data-page-bar] input') as HTMLElement | null;
  assert.equal(typing !== null, true, 'control: the page\'s address is open as a text field of its own');

  assert.equal(await pressAssistantChord(typing!), false, 'a text field keeps Option+A, which types a letter there');
  assert.equal(await pressAssistantChord(document.body, { shiftKey: true }), false, 'Option+Shift+A is not the chord');
  assert.equal(await pressAssistantChord(document.body, { altKey: false }), false, 'nor is a plain A');
  assert.equal(assistants(), 0, 'none of those opened the Assistant');

  assert.equal(await pressAssistantChord(document.body), true, 'the chord is taken');
  await settle();
  assert.equal(q('[data-assistant-panel][data-assistant-page="page-a"]') !== null, true, 'the page\'s Assistant panel opened');
  assert.equal(assistantField() !== null && document.activeElement === assistantField(), true, 'with the keyboard in its field');

  assistantField()!.blur();
  document.body.dispatchEvent(new window.MouseEvent('pointerdown', { bubbles: true }));
  await realWait(120);
  assert.equal(document.activeElement === assistantField(), false, 'control: the keyboard left the field');
  await pressAssistantChord(document.body);
  assert.equal(assistants(), 1, 'pressing it again opens no second one');
  assert.equal(document.activeElement === assistantField(), true, 'and puts the keyboard back in the field');
});

test('Option+A does nothing while the Assistant cannot run', async () => {
  const column = await mountColumn(false);
  await openPage(column, 0, 'page-a', 'https://a.example/', 41);
  assert.equal(await pressAssistantChord(document.body), false, 'the key is left alone');
  assert.equal(assistants(), 0, 'and no Assistant opens');
});

test('Option+A still reaches the Assistant while a run covers the row', async () => {
  const column = await mountColumn();
  await openPage(column, 0, 'page-a', 'https://a.example/', 41);
  await act(async () => requestGoal('page-a', 'read it'));
  await settle();
  await poll();
  assert.equal(cover() !== null && assistants() === 1, true, 'positive control: the row is covered and the run has its panel');
  const plain = new window.KeyboardEvent('keydown', { key: 'a', code: 'KeyA', bubbles: true, cancelable: true });
  cover()!.dispatchEvent(plain);
  assert.equal(plain.defaultPrevented, true, 'control: the cover swallows a plain key');
  await pressAssistantChord(cover()!);
  assert.equal(assistants(), 1, 'the chord shows the run\'s panel, not a second one');
  const panels = column.workspaces[0]!.panels;
  const open = panels.getSnapshot().panels.find((p) => p.templateId === 'assistant' && p.status === 'live');
  await act(async () => panels.get(open!.id)!.close());
  await realWait(900); // the panel animates out of the row
  assert.equal(assistants(), 0, 'control: the person closed the run\'s panel');
  await pressAssistantChord(cover()!);
  await settle();
  assert.equal(assistants(), 1, 'the chord brings it back through the cover, which refuses every other key');
  assert.equal(cancels, 0, 'without stopping the run');
  await act(async () => endRun('done'));
});

test('input that starts in the run\'s Assistant panel cannot move the row: sideways wheel and the row\'s keys are refused, up and down still scrolls', async () => {
  const column = await mountColumn();
  await openPage(column, 0, 'page-a', 'https://a.example/', 41);
  await act(async () => requestGoal('page-a', 'read it'));
  await settle();
  await poll();
  const panel = q('[data-assistant-panel][data-assistant-page="page-a"]') as HTMLElement;
  const stop = q('[data-assistant-panel] [data-assistant-stop]') as HTMLElement;
  assert.equal(cover() !== null && panel !== null && stop !== null, true, 'positive control: the row is covered and the run has its panel');

  /**
   * Sends the event from `from`; answers whether it was refused and whether it got past the document on its way down. One that
   * did not was heard by nothing below the document: not the row, wherever its listeners hang. (Further down a panel that is
   * not in use takes a wheel for itself, so the body is the last place every event here passes.)
   */
  const send = (from: Element, event: Event): { refused: boolean; reached: boolean } => {
    let reached = false;
    const hear = (): void => void (reached = true);
    document.body.addEventListener(event.type, hear, true);
    from.dispatchEvent(event);
    document.body.removeEventListener(event.type, hear, true);
    return { refused: event.defaultPrevented, reached };
  };
  const wheel = (init: WheelEventInit) => new window.WheelEvent('wheel', { bubbles: true, cancelable: true, ...init });
  const key = (k: string, init: KeyboardEventInit = {}) => new window.KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...init });
  const stopped = { refused: true, reached: false };
  const through = { refused: false, reached: true };

  {
    assert.deepEqual(send(stop, wheel({ deltaX: 300 })), stopped, 'a sideways wheel over the panel');
    assert.deepEqual(send(stop, wheel({ deltaX: -40 })), stopped, 'the other way');
    assert.deepEqual(send(stop, wheel({ deltaY: 120, shiftKey: true })), stopped, 'Shift turns the wheel sideways');
    assert.deepEqual(send(stop, wheel({ deltaY: 120 })), through, 'up and down is the panel\'s own');
    assert.equal(send(document.body, wheel({ deltaX: 300 })).reached, true, 'control: outside the panel this stops nothing, the cover is what stops it there');

    // A diagonal swipe: the sideways part is refused, and the steps still scroll by the up-and-down part.
    panel.style.overflowY = 'auto';
    Object.defineProperty(panel, 'scrollHeight', { configurable: true, value: 900 });
    Object.defineProperty(panel, 'clientHeight', { configurable: true, value: 300 });
    panel.scrollTop = 0;
    assert.deepEqual(send(stop, wheel({ deltaX: 30, deltaY: 50 })), stopped, 'a diagonal swipe does not reach the row');
    assert.equal(panel.scrollTop, 50, 'and its up-and-down part scrolls the panel\'s content');
    assert.deepEqual(send(stop, wheel({ deltaX: 30, deltaY: 2, deltaMode: 1 })), stopped);
    assert.equal(panel.scrollTop, 82, 'a wheel that counts in lines moves by lines');

    for (const k of ['ArrowLeft', 'ArrowRight', 'Home', 'End']) assert.deepEqual(send(stop, key(k)), stopped, `${k} with the keyboard on Stop`);
    assert.deepEqual(send(stop, key('ArrowLeft', { altKey: true })), stopped, 'Alt+Left, the app\'s own chord for the row');
    assert.deepEqual(send(stop, key('ArrowLeft', { ctrlKey: true })), stopped, 'Ctrl+Left');
    for (const k of ['ArrowDown', 'ArrowUp', 'Enter', ' ', 'Tab', 'Escape']) assert.deepEqual(send(stop, key(k)), through, `${k} is left alone`);

    await act(async () => wallListener?.({ type: 'wall-detected', kind: 'login', reason: 'sign in', url: 'https://a.example/login' } as WallEvent));
    await poll();
    assert.equal(cover() === null, true, 'control: the run waits for the person, and the cover has lifted');
    assert.equal(send(panel, wheel({ deltaX: 300 })).reached, true, 'the row is theirs to move while it waits');
    assert.equal(send(panel, key('ArrowLeft')).reached, true, 'by key too');

    await act(async () => endRun('done'));
    await poll();
    const still = q('[data-assistant-panel][data-assistant-page="page-a"]') as HTMLElement;
    assert.equal(send(still, wheel({ deltaX: 300 })).reached, true, 'so a sideways wheel over the panel goes to the row again');
    assert.equal(send(still, key('ArrowLeft')).reached, true, 'and so do its keys');
  }
});

test('while a run holds the row the document cannot scroll out from under the cover, and a finger dragged sideways in the Assistant panel does not reach the row', async () => {
  const column = await mountColumn();
  await openPage(column, 0, 'page-a', 'https://a.example/', 41);
  let at = { x: 0, y: 27 };
  const view = window as unknown as { scrollTo: (x: number, y: number) => void };
  const scrollTo = view.scrollTo;
  view.scrollTo = (x, y) => void (at = { x, y });
  const was = { scrollX: Object.getOwnPropertyDescriptor(window, 'scrollX')!, scrollY: Object.getOwnPropertyDescriptor(window, 'scrollY')! };
  Object.defineProperty(window, 'scrollX', { configurable: true, get: () => at.x });
  Object.defineProperty(window, 'scrollY', { configurable: true, get: () => at.y });
  const scroll = (x: number, y: number): void => {
    at = { x, y };
    window.dispatchEvent(new window.Event('scroll'));
  };
  /** A touch event from `from` with one finger per point; answers whether it was refused and whether it got past the document. */
  const touch = (from: Element, type: string, ...fingers: [x: number, y: number][]): { refused: boolean; reached: boolean } => {
    const event = new window.Event(type, { bubbles: true, cancelable: true });
    Object.defineProperty(event, 'touches', { value: fingers.map(([clientX, clientY]) => ({ clientX, clientY })) });
    let reached = false;
    const hear = (): void => void (reached = true);
    document.body.addEventListener(type, hear, true);
    from.dispatchEvent(event);
    document.body.removeEventListener(type, hear, true);
    return { refused: event.defaultPrevented, reached };
  };
  const stopped = { refused: true, reached: false };
  const through = { refused: false, reached: true };
  try {
    scroll(0, 27);
    assert.deepEqual(at, { x: 0, y: 27 }, 'control: with no task working the document scrolls');

    await act(async () => requestGoal('page-a', 'read it'));
    await settle();
    await poll();
    const panel = q('[data-assistant-panel][data-assistant-page="page-a"]') as HTMLElement;
    const stop = q('[data-assistant-panel] [data-assistant-stop]') as HTMLElement;
    assert.equal(cover() !== null && panel !== null && stop !== null, true, 'positive control: the row is covered and the run has its panel');
    assert.deepEqual(at, { x: 0, y: 0 }, 'a document already scrolled is put back at its top, where the cover is placed for');
    scroll(0, 27);
    assert.deepEqual(at, { x: 0, y: 0 }, 'and one scrolled under the cover goes straight back');
    scroll(12, 0);
    assert.deepEqual(at, { x: 0, y: 0 }, 'sideways too');

    assert.equal(panel.style.touchAction, 'pan-y', 'a finger on the panel pans up and down only');
    assert.deepEqual(touch(stop, 'touchstart', [200, 300]), through, 'a finger may land on the panel');
    assert.deepEqual(touch(stop, 'touchmove', [160, 304]), stopped, 'dragged sideways it is refused before the row hears it');
    assert.deepEqual(touch(stop, 'touchmove', [240, 290]), stopped, 'the other way too');
    assert.deepEqual(touch(stop, 'touchmove', [203, 220]), through, 'dragged up and down it scrolls the panel\'s own steps');
    touch(stop, 'touchstart', [200, 300], [260, 300]);
    assert.deepEqual(touch(stop, 'touchmove', [160, 300], [300, 300]), through, 'two fingers are not a drag of the row');
    touch(document.body, 'touchstart', [200, 300]);
    assert.equal(touch(document.body, 'touchmove', [160, 300]).reached, true, 'control: outside the panel this stops nothing, the cover is what stops it there');

    await act(async () => endRun('done'));
    await poll();
    const still = q('[data-assistant-panel][data-assistant-page="page-a"]') as HTMLElement;
    assert.equal(still.style.touchAction === 'pan-y', false, 'with the task over the panel is as it was');
    touch(still, 'touchstart', [200, 300]);
    assert.deepEqual(touch(still, 'touchmove', [160, 300]), through, 'and a sideways drag goes to the row again');
    scroll(0, 27);
    assert.deepEqual(at, { x: 0, y: 27 }, 'and the document scrolls again');
  } finally {
    view.scrollTo = scrollTo;
    Object.defineProperty(window, 'scrollX', was.scrollX);
    Object.defineProperty(window, 'scrollY', was.scrollY);
  }
});

test('dragsSideways is a drag that goes further across than up or down', () => {
  assert.equal(dragsSideways(-40, 4), true);
  assert.equal(dragsSideways(30, -29), true);
  assert.equal(dragsSideways(3, -80), false);
  assert.equal(dragsSideways(0, 0), false);
});

const PAY: PayPause = { id: 'ask-1', kind: 'pay', control: 'Pay now', host: 'casaequarto.example', by: 'name' };
const card = () => q('[data-assistant-panel][data-assistant-page="page-a"] [data-assistant-pause]');
const allow = () => q('[data-assistant-pause-allow]') as HTMLButtonElement;
const click = (selector: string) => act(async () => (q(selector) as HTMLElement).click());

/** A run on page-a that has stopped before the Pay button and asks. */
async function pausedRun(): Promise<void> {
  const column = await mountColumn();
  await openPage(column, 0, 'page-a', 'https://casaequarto.example/', 41);
  await act(async () => requestGoal('page-a', 'book the room'));
  await settle();
  await poll();
  assert.equal(card() === null && q('[data-assistant-working]') !== null && q('[data-assistant-panel] button[data-assistant-stop]') !== null, true, 'control: a run at work shows what it does and its Stop, and no card');
  assert.equal(pauseListener !== null, true, 'the panel listens for the run asking');
  await act(async () => pauseListener!(PAY));
  await settle();
}

test('a run that stops before paying shows the board\'s card in its Assistant panel, with the row still covered', async (t) => {
  await pausedRun();
  assert.equal(card() !== null, true, 'the card is in the Assistant panel of the task\'s page');
  assert.equal(q('[data-assistant-pause-title]')!.textContent, 'I stopped before paying');
  assert.equal(q('[data-assistant-pause-body]')!.textContent, 'The next step is the “Pay now” button at casaequarto.example. Nothing has been charged.');
  assert.deepEqual([...card()!.querySelectorAll('button')].map((b) => b.textContent), ['Let it pay', 'I\'ll finish it myself', 'Stop the adventure']);
  assert.equal(q('[data-assistant-working]') === null, true, 'the working line and its moving bar are gone while it waits');
  assert.equal(q('[data-assistant-panel] [data-assistant-stop]') === null && q('[data-assistant-pause-stop]') !== null, true, 'one way to stop in the panel: the card\'s');
  assert.equal((q('[data-assistant-footer] input') as HTMLInputElement).placeholder, 'Waiting for you');
  assert.equal(cover() !== null, true, 'the pages stay covered while it waits');
  assert.equal(card()!.contains(document.activeElement), false, 'the card does not take the keyboard');
  assert.deepEqual(answers, [], 'nothing is answered by its appearing');
  assert.equal(banner()?.getAttribute('data-agent-workspace-banner'), 'asking', 'the banner says a question waits');
  assert.match(banner()!.textContent ?? '', /has a question for you in its tab/);
  // jsdom lays nothing out, so every press is said to land on what it aims at, the card's Stop in reach included.
  const doc = document as unknown as { elementFromPoint?: (x: number, y: number) => Element | null };
  t.after(() => void delete doc.elementFromPoint);
  let aimedAt: Element | null = null;
  doc.elementFromPoint = () => aimedAt;
  for (const stop of document.querySelectorAll<HTMLElement>('[data-assistant-pause-stop], [data-assistant-stop]')) stop.getBoundingClientRect = box(500, 300, 560, 330);
  const seen = new Set<string | null>();
  for (let look = 0; look < 6; look += 1) {
    aimedAt = look % 2 === 0 ? q('[data-assistant-pause-stop]') : document.body;
    await act(async () => realWait(150));
    seen.add(banner()?.getAttribute('data-agent-workspace-banner') ?? null);
  }
  assert.deepEqual([...seen], ['asking'], 'the banner stays, saying the same, while the card\'s Stop comes in and out of reach'); 
  const panel = q('[data-assistant-panel][data-assistant-page="page-a"]') as HTMLElement;
  const leftOf = () => window.getComputedStyle(banner()!).left;
  assert.equal(leftOf(), '50%', 'control: a panel drawn nowhere leaves the banner in the middle');
  panel.getBoundingClientRect = box(700, 0, 1000, 600);
  await act(async () => realWait(300));
  assert.equal(leftOf(), '350px', 'the banner moves to the middle of the room beside the Assistant panel, off the card');
  panel.getBoundingClientRect = box(20, 0, 1000, 600);
  await act(async () => realWait(300));
  assert.equal(leftOf(), '50%', 'with no room beside the panel it stays in the middle');
  const inRow = () => q('[data-workspace-id="main"] [data-page-bar] button') as HTMLElement;
  await act(async () => inRow().focus());
  assert.equal(document.activeElement === card(), true, 'focus moved into the row goes to the card, so the next Tab reaches its answers');
  await act(async () => void card()!.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })));
  assert.deepEqual(answers, [], 'and a key on the card itself answers nothing');

  await act(async () => pauseListener!(null));
  await settle();
  assert.equal(card() === null && q('[data-assistant-working]') !== null, true, 'when the ask is over the run shows its work again');
  await act(async () => inRow().focus());
  assert.equal(document.activeElement === cover(), true, 'control: with no ask, focus moved into the row goes to the cover');
  assert.equal(banner()?.getAttribute('data-agent-workspace-banner'), 'working', 'control: and the banner says the run is working');
  const runStop = q('[data-assistant-panel] [data-assistant-stop]') as HTMLElement;
  runStop.getBoundingClientRect = box(500, 300, 560, 330);
  aimedAt = runStop;
  await act(async () => realWait(250));
  assert.equal(banner(), null, 'control: with no ask, the run\'s own Stop in reach still sends the banner away');
  assert.equal((q('[data-assistant-footer] input') as HTMLInputElement).placeholder, 'Working on it…');
  await act(async () => endRun('done'));
});

test('an ask keeps the banner up even when a Stop of the panel\'s own is in reach', async (t) => {
  await pausedRun();
  // The card hides the run's own Stop, so one is put in the panel, in reach, to see what holds the banner.
  const doc = document as unknown as { elementFromPoint?: (x: number, y: number) => Element | null };
  t.after(() => void delete doc.elementFromPoint);
  doc.elementFromPoint = () => q('[data-assistant-panel] [data-assistant-stop]');
  const stop = document.createElement('button');
  stop.setAttribute('data-assistant-stop', '');
  stop.getBoundingClientRect = box(500, 300, 560, 330);
  q('[data-assistant-panel][data-assistant-page="page-a"]')!.append(stop);
  await act(async () => realWait(350));
  assert.equal(banner()?.getAttribute('data-agent-workspace-banner'), 'asking', 'the ask holds the banner, whatever Stop is in reach');
  await act(async () => pauseListener!(null));
  await settle();
  for (const own of document.querySelectorAll<HTMLElement>('[data-assistant-stop]')) own.getBoundingClientRect = box(500, 300, 560, 330);
  await act(async () => realWait(350));
  assert.equal(banner(), null, 'control: with no ask, the same Stop in reach sends the banner away');
  await act(async () => endRun('done'));
});

test('only a press on Let it pay allows the step, and not in the card\'s first moment', async () => {
  await pausedRun();
  assert.equal(allow().disabled, true, 'not yet: a click already on its way must not land on it');
  await click('[data-assistant-pause-allow]');
  for (const key of ['Enter', 'Escape', ' ', 'y']) {
    const event = new window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
    await act(async () => void card()!.dispatchEvent(event));
    await act(async () => void card()!.dispatchEvent(new window.KeyboardEvent('keyup', { key, bubbles: true })));
  }
  assert.deepEqual(answers, [], 'neither that click nor any key on the card answers');
  assert.equal(card() !== null, true);
  await realWait(ARM_MS + 100);
  await settle();
  assert.equal(allow().disabled, false, 'control: after a moment it can be pressed');
  await click('[data-assistant-pause-allow]');
  assert.deepEqual(answers, [['ask-1', 'continue']], 'the answer names the ask it is for');
  assert.equal(card() === null, true, 'the card goes at once, so it cannot answer twice');
  await act(async () => endRun('done'));
});

test('the card\'s other two answers, and a second ask is a card of its own', async () => {
  await pausedRun();
  await realWait(ARM_MS + 100);
  await settle();
  assert.equal(allow().disabled, false, 'control: the first card\'s yes can be pressed by now');
  await act(async () => pauseListener!({ ...PAY, id: 'ask-2', kind: 'delete', control: 'Delete booking' }));
  await settle();
  assert.equal(q('[data-assistant-pause-title]')!.textContent, 'I stopped before deleting');
  assert.equal(allow().disabled, true, 'a new ask starts unarmed, however long the last one was on screen');
  assert.equal(allow().textContent, 'Let it delete');
  await click('[data-assistant-pause-stop]');
  assert.deepEqual(answers, [['ask-2', 'stop']]);
  await act(async () => pauseListener!({ ...PAY, id: 'ask-3' }));
  await settle();
  await click('[data-assistant-pause-mine]');
  assert.deepEqual(answers.at(-1), ['ask-3', 'mine']);
  assert.equal(cancels, 0, 'control: stopping from the card is an answer to the ask, which ends the run in the main process');
  await act(async () => endRun('stopped'));
});

test('a run that ended at the pause says so, and its card is gone', async () => {
  await pausedRun();
  await act(async () => progressListener!({ turn: 1, action: { type: 'click', ref: 'e1' }, digestSummary: { url: 'https://casaequarto.example/', title: 'Review and pay', elementCount: 3 }, rejected: true, reason: PAUSE_NOTICES.mine, notice: PAUSE_NOTICES.mine }));
  await act(async () => endRun('stopped'));
  await settle();
  await poll();
  assert.equal(card() === null, true, 'no card on a run that is over, even with the ask never taken back');
  assert.equal([...document.querySelectorAll('[data-assistant-outcome]')].at(-1)!.textContent, PAUSE_NOTICES.mine);
  assert.equal(cover() === null, true, 'and the page is the person\'s again');
});

test('movesRow and wheelsSideways name what the row moves on', () => {
  assert.deepEqual(['ArrowLeft', 'ArrowRight', 'Home', 'End', 'ArrowUp', 'ArrowDown', 'PageDown', 'a'].map(movesRow), [true, true, true, true, false, false, false, false]);
  assert.equal(wheelsSideways({ deltaX: 0, shiftKey: false }), false);
  assert.equal(wheelsSideways({ deltaX: 1, shiftKey: false }), true);
  assert.equal(wheelsSideways({ deltaX: 0, shiftKey: true }), true);
});

test('the cover runs down to the band under the row, over the panels\' footers, and the hole is still cut where the panel is', async () => {
  const column = await mountColumn();
  await openPage(column, 0, 'page-a', 'https://a.example/', 41);
  await act(async () => requestGoal('page-a', 'read it'));
  await settle();
  await poll();
  const over = cover() as HTMLElement;
  assert.equal(over !== null, true, 'positive control: the row is covered');
  assert.equal(over.style.bottom, '', 'with no band drawn the cover keeps its own foot');

  const bands = [...document.querySelectorAll('[data-column-band]')] as HTMLElement[];
  assert.equal(bands.length >= 2, true, 'positive control: the column draws a band above the row and one below');
  const rect = (left: number, top: number, right: number, bottom: number) => () => ({ left, top, right, bottom, width: right - left, height: bottom - top, x: left, y: top, toJSON: () => ({}) }) as DOMRect;
  const foot = window.innerHeight - 74;
  // A band is measured by its parts where it has them, so they are placed with it.
  bands.forEach((band, i) => [band, ...band.querySelectorAll<HTMLElement>(':scope > [data-column-slot]')].forEach((el) => (el.getBoundingClientRect = i === 0 ? rect(0, 24, 1000, 128) : rect(0, foot, 1000, window.innerHeight))));
  // The cover's own box, as the layout would give it once its foot is where this puts it.
  over.getBoundingClientRect = () => rect(0, 180, 1000, over.style.bottom === '74px' ? foot : foot - 67)();
  const panel = q('[data-assistant-panel][data-assistant-page="page-a"]') as HTMLElement;
  panel.getBoundingClientRect = rect(400, 180, 700, foot - 40);
  await realWait(250);
  assert.equal(over.style.bottom, '74px', 'the cover ends where the band under the row begins');
  assert.equal(over.style.getPropertyValue('clip-path'), clipAround(1000, foot - 180, { left: 400, top: 0, right: 700, bottom: foot - 40 - 180 }), 'and the hole is measured in the taller cover');
  await act(async () => endRun('done'));
});

test('coverFoot ends the cover at the nearest band under it', () => {
  const above = { top: 24, bottom: 128 };
  assert.equal(coverFoot(180, 880, [above, { top: 794, bottom: 880 }]), 86);
  assert.equal(coverFoot(180, 880, [above]), null, 'a band above the cover is not its foot');
  assert.equal(coverFoot(180, 880, [above, { top: 794, bottom: 794 }]), null, 'nor is one that is not drawn');
  assert.equal(coverFoot(180, 880, [{ top: 820, bottom: 880 }, { top: 794, bottom: 880 }]), 86, 'the nearest one counts');
  assert.equal(coverFoot(180, 700, [{ top: 794, bottom: 880 }]), 0, 'never past the window\'s foot');
});

test('clipAround cuts nothing when the panel is outside the cover, and trims a hole that runs past its edge', () => {
  assert.equal(clipAround(1000, 600, { left: 1200, top: 0, right: 1500, bottom: 600 }), 'none');
  assert.match(clipAround(1000, 600, { left: 800, top: -40, right: 1100, bottom: 500 }), /800px 0px, 800px 500px, 1000px 500px, 1000px 0px, 800px 0px\)$/);
});

test('an Assistant panel saved without a page closes itself, and one with a page stays', async () => {
  const column = await mountColumn();
  await openPage(column, 0, 'page-a', 'https://a.example/', 41);
  await act(async () => void column.workspaces[0]!.addPanel('assistant', { id: 'assistant-kept', params: { page: 'page-a' } }));
  await act(async () => void column.workspaces[0]!.addPanel('assistant', { id: 'assistant-old' }));
  await realWait(900); // the panel animates out of the row
  await settle();
  const pages = [...document.querySelectorAll('[data-assistant-panel]')].map((p) => p.getAttribute('data-assistant-page'));
  assert.deepEqual(pages, ['page-a'], 'only the Assistant that has a page is left');
});
