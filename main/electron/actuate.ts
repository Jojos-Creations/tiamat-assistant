/**
 * The acting loop's browser surface: every exported function acts on a `WebContents`, which is either a hidden
 * actuation window this module opens (`electron . --act`, or a run with no shared target) or the visible, user-owned
 * `<webview>` (addons/assistant/main/electron/act-service.ts's RunDeps.openTarget decides). Nothing below cares which one it was handed.
 *
 * `click` uses `sendInputEvent`, a real OS-trusted input, because some sites' own JS ignores a synthetic `.click()`.
 * `fill` focuses the field then uses `insertText`, for the same reason. `select`/`submit`/`scroll` stay small injected
 * scripts; `navigate` is a plain `loadURL`.
 *
 * Wall detection and hand-off ride on `navigate` and `buildDigest`, the two RunDeps functions the loop already calls
 * at the right moments, so the loop needs no change. Lifecycle events go out through `onWallEvent`, which
 * electron/main.ts forwards over the `act-progress` IPC channel.
 *
 * This file ties the pieces together; the parts live in actuation-windows, actuate-walls, actuate-load,
 * actuate-frames, actuate-digest, actuate-refs, actuate-settle and actuate-page-reads.
 */

import { BrowserWindow, type WebContents } from 'electron';
import type { AgentAction } from '../../act/types.js';
import { pressesEnter, withoutEnter } from '../../act/enter.js';
import { SHOWN_BEFORE_ACTION_SCRIPT, CHURN_AGE_SCRIPT, CHURN_MIN_WATCH_MS } from './digest-script.js';
import { evalMain } from './frame-eval.js';
import { shownRefs } from './actuate-digest.js';
import { buildDigest } from './actuate-dialog-digest.js';
import { answerOrArm } from './dialog-shim.js';
import { withDialogWatch } from './dialog-watch.js';
import { DialogOpenError, dialogNote } from './dialog-state.js';
import { dragRef } from './drag-ref.js';
import { pressKey } from './key-press.js';
import { hostLib } from '../../host-lib.js';
import { parseDialogAnswer } from '../../act/widget-actions.js';
import { loadWithCeiling } from './actuate-load.js';
import { readSection } from './actuate-page-reads.js';
import { clickRef, evalForRef, fillRef, scroll, selectRef } from './actuate-refs.js';
import { submitRef } from './actuate-submit.js';
import { actAndSettle, NAV_LOAD_WAIT_MS, DOM_MIN_AFTER_ACTION_MS, pageSignature, untilFinished, waitForDomQuiet, watchNavigation } from './actuate-settle.js';
import { SCRIPT_ENTER, SCRIPT_INPUT } from './script-input.js';
import { sleep } from './sleep.js';

export { openActuationWindow, openDesktopDriver } from './actuation-windows.js';
export { emitWallEvent, onWallEvent, setChallengeSettleMs, type WallEvent } from './actuate-walls.js';
export { navigate, loadWithCeiling, setLoadCeilingMs } from './actuate-load.js';
export { buildDigest } from './actuate-dialog-digest.js';
export { setBlankHandoffMaxWaitMs } from './actuate-digest.js';
export { consentContextOf } from './actuate-page-reads.js';

/**
 * Runs a ref-directed action. A ref the live page no longer has (a framework re-rendered the list and dropped the
 * tag) is looked for again by its role and name in a fresh read of the page, once, before the model is told it is gone.
 */
async function withRefRetry(target: WebContents, ref: string, run: (ref: string) => Promise<void>): Promise<void> {
  await withRefRetryValue(target, ref, run);
}

async function withRefRetryValue<T>(target: WebContents, ref: string, run: (ref: string) => Promise<T>): Promise<T> {
  try {
    return await run(ref);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (!/not found in the live page/.test(message) || target.isDestroyed()) throw err;
    const was = shownRefs.get(target)?.get(ref);
    if (!was) throw err;
    const fresh = await buildDigest(target);
    const same = fresh.elements.filter((e) => e.role === was.role && e.name === was.name && e.frame === was.frame);
    const pick = same.length === 1 && same[0]!.enabled ? same[0]! : undefined;
    if (!pick) {
      // Zero matches, or several (three "Add" buttons): guessing which one the model meant could act on the wrong one.
      const seen = same.length === 0 ? `no ${was.role} named ${JSON.stringify(was.name)} is on it now` : `${same.length} elements match ${was.role} ${JSON.stringify(was.name)} now, so which one was meant is not known`;
      const rows = fresh.elements.slice(0, 60).map((e) => `ref=${e.ref} ${e.role} ${JSON.stringify(e.name)}${e.frame ? ` frame=${e.frame}` : ''}${e.visible ? '' : ' hidden'}${e.enabled ? '' : ' disabled'}`);
      throw new Error(`${message} -- the page changed and ${seen}; the page as it is now: ${rows.join('; ')}${fresh.elements.length > 60 ? '; ...' : ''}`);
    }
    return await run(pick.ref);
  }
}

function mustRef(action: AgentAction): string {
  if (!action.ref) throw new Error(`${action.type}: action has no ref (apply.ts should have rejected this)`);
  return action.ref;
}

function mustValue(action: AgentAction): string {
  if (!action.value) throw new Error(`${action.type}: action has no value`);
  return action.value;
}

/** Presses Enter in the focused field with real key events, as a person's keyboard would (some sites listen for the key, not for a form submit). */
async function pressEnter(target: WebContents, ref: string): Promise<void> {
  if (SCRIPT_INPUT) {
    await evalForRef(target, ref, SCRIPT_ENTER);
    return;
  }
  const win = BrowserWindow.fromWebContents(target);
  if (win && !win.isVisible()) target.focus();
  target.sendInputEvent({ type: 'keyDown', keyCode: 'Enter' });
  target.sendInputEvent({ type: 'char', keyCode: 'Enter' });
  target.sendInputEvent({ type: 'keyUp', keyCode: 'Enter' });
}

/** Lets the next digest list the text an action brings onto the page. Best effort: a page mid-navigation just has no note. */
export async function markShownBeforeAction(target: WebContents): Promise<void> {
  // The wait is here, not in the page: a page that navigates meanwhile would never settle an in-page timer.
  const age = await evalMain(target, CHURN_AGE_SCRIPT).catch(() => -1);
  if (typeof age === 'number' && age >= 0 && age < CHURN_MIN_WATCH_MS) await new Promise((r) => setTimeout(r, CHURN_MIN_WATCH_MS - age));
  await evalMain(target, SHOWN_BEFORE_ACTION_SCRIPT).catch(() => undefined);
}

/**
 * Runs one action. A string it returns is a remark for the model's next turn: the text a `read` asked for, or what the
 * page did (or did not do) in answer.
 */
export function executeAction(target: WebContents, action: AgentAction): Promise<string | void> {
  return withDialogWatch(target, () => executeWatched(target, action));
}

async function executeWatched(target: WebContents, action: AgentAction): Promise<string | void> {
  let returned: string | void;
  try {
    returned = await executeWidgetOrBasic(target, action);
  } catch (err) {
    // The action itself opened a JavaScript dialog: that is what happened, not a failure.
    if (err instanceof DialogOpenError) return dialogNote(err.dialog);
    throw err;
  }
  const refused = hostLib().permissions.takeRefused(target);
  if (refused) return hostLib().permissions.withRemark(returned, refused);
  return returned;
}

async function executeWidgetOrBasic(target: WebContents, action: AgentAction): Promise<string | void> {
  switch (action.type) {
    case 'press':
      await markShownBeforeAction(target);
      return await actAndSettle(target, () => pressKey(target, action.ref, mustValue(action)), false);
    case 'drag': {
      await markShownBeforeAction(target);
      const dragged: { remark?: string | void } = {};
      await actAndSettle(target, async () => { dragged.remark = await dragRef(target, mustRef(action), mustValue(action)); }, false);
      return dragged.remark;
    }
    case 'dialog': {
      const said = await answerOrArm(target, parseDialogAnswer(action.value ?? ''), action.box);
      await sleep(400);
      return said;
    }
    default:
      return executeBasic(target, action);
  }
}

async function executeBasic(target: WebContents, action: AgentAction): Promise<string | void> {
  if (action.type !== 'read') await markShownBeforeAction(target);
  switch (action.type) {
    case 'click': {
      const ref = mustRef(action);
      // A real link is expected to move the page; anything else (a toggle, a menu) may legitimately change nothing visible.
      const isLink = shownRefs.get(target)?.get(ref)?.role === 'link';
      await actAndSettle(target, () => withRefRetry(target, ref, (r) => clickRef(target, r)), isLink);
      return;
    }
    case 'fill': {
      const value = action.value ?? '';
      // A value that ends in a newline is typed and then Enter is pressed, which submits a search box or a one-field form.
      if (!pressesEnter(value)) return withRefRetry(target, mustRef(action), (r) => fillRef(target, r, value));
      const typed = withoutEnter(value);
      await actAndSettle(
        target,
        async () => {
          await withRefRetry(target, mustRef(action), (r) => fillRef(target, r, typed));
          await pressEnter(target, mustRef(action));
        },
        false,
      );
      return;
    }
    case 'select': {
      const watch = watchNavigation(target);
      const before = await pageSignature(target);
      const began = Date.now();
      let picked: { chosen: string; submitRef?: string; submitName?: string };
      try {
        picked = await withRefRetryValue(target, mustRef(action), (r) => selectRef(target, r, action.value ?? ''));
        if (!watch.started()) await sleep(150);
        if (watch.started() && !watch.finished()) await untilFinished(target, watch, NAV_LOAD_WAIT_MS);
        if (!target.isDestroyed()) await waitForDomQuiet(target, began, DOM_MIN_AFTER_ACTION_MS);
      } finally {
        watch.stop();
      }
      if (target.isDestroyed() || watch.started() || (await pageSignature(target)) !== before) return;
      // Nothing moved: a form whose choice is only read on submit (no script listens for the change).
      return picked.submitRef
        ? `selected ${JSON.stringify(picked.chosen)}, but the page did not react to the change. The choice is probably only applied when the form is submitted: click ref ${picked.submitRef}${picked.submitName ? ` (${JSON.stringify(picked.submitName)})` : ''}, or use submit with that ref.`
        : `selected ${JSON.stringify(picked.chosen)}, but the page did not visibly react to the change.`;
    }
    case 'submit':
      await actAndSettle(target, () => withRefRetry(target, mustRef(action), (r) => submitRef(target, r)), false);
      return;
    case 'read':
      return readSection(target, mustValue(action));
    case 'navigate':
      await loadWithCeiling(target, mustValue(action));
      return;
    case 'scroll':
      return scroll(target, action.value ?? 'down');
    case 'press':
    case 'drag':
    case 'dialog':
      throw new Error(`executeBasic called with ${action.type} (executeWidgetOrBasic handles it)`);
    case 'look':
      throw new Error('executeAction called with look (act-service.ts takes the picture itself, through addons/assistant/main/electron/look.ts)');
    case 'pin':
      throw new Error('executeAction called with pin (act-service.ts records the pin itself; it never touches the page)');
    case 'spread':
      throw new Error('executeAction called with spread (act-service.ts records it itself; it never touches the page)');
    case 'done':
    case 'stuck':
      throw new Error(
        `executeAction called with a terminal action type: ${action.type} (act-service.ts should intercept this before calling executeAction)`,
      );
  }
}
