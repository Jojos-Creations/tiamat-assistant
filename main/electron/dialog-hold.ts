/**
 * Seeing a page's JavaScript dialogs through the debugger (Electron's own prompt() answers null without asking).
 * The debugger is held only while the Assistant is working on the page (reading it, acting on it), and released after: a
 * debugger left attached to a window refuses every other client (developer tools, a look's pixel read) with "already attached".
 * The one exception is a dialog still open when the work ends: answering it needs the debugger, so it stays until the answer.
 */

import type { WebContents } from 'electron';
import { openDialogOf, setOpenDialog } from './dialog-state.js';
import { SHIM } from './dialog-shim-source.js';

interface Hold {
  users: number;
  attachedHere: boolean;
  /** The shim's registration for pages loaded while held; taken back on release when the debugger stays (it goes with a detach). */
  scriptId: Promise<string | undefined>;
  onMessage: (_event: unknown, method: string, params: unknown) => void;
  onDetach: () => void;
}

const holds = new WeakMap<WebContents, Hold>();

/** Whether the debugger is held for dialogs on `target` right now (a test hook as much as a guard). */
export const isWatchingDialogs = (target: WebContents): boolean => holds.has(target);

function release(target: WebContents): void {
  const hold = holds.get(target);
  if (!hold) return;
  holds.delete(target);
  try {
    const dbg = target.debugger;
    dbg.removeListener('message', hold.onMessage);
    dbg.removeListener('detach', hold.onDetach);
    if (hold.attachedHere && dbg.isAttached()) dbg.detach();
    else if (dbg.isAttached()) void hold.scriptId.then((identifier) => identifier && dbg.sendCommand('Page.removeScriptToEvaluateOnNewDocument', { identifier })).catch(() => undefined);
  } catch {
    // A destroyed window has nothing left to release.
  }
}

function begin(target: WebContents): Hold | undefined {
  const held = holds.get(target);
  if (held) {
    held.users += 1;
    return held;
  }
  if (target.isDestroyed()) return undefined;
  try {
    const dbg = target.debugger;
    // Shared with whatever else holds it (device emulation, GPC): then it is left attached, as it was found.
    const attachedHere = !dbg.isAttached();
    if (attachedHere) dbg.attach('1.3');
    const hold: Hold = {
      users: 1,
      attachedHere,
      scriptId: Promise.resolve(undefined),
      onMessage: (_event, method, params) => {
        if (method === 'Page.javascriptDialogClosed') {
          setOpenDialog(target, null);
          if (hold.users === 0) release(target);
        }
        if (method !== 'Page.javascriptDialogOpening') return;
        const p = params as { type?: string; message?: string; defaultPrompt?: string };
        // Leaving the page is what a navigation asked for; only the page's own alert, confirm and prompt are the model's to answer.
        if (p.type === 'beforeunload') void dbg.sendCommand('Page.handleJavaScriptDialog', { accept: true }).catch(() => undefined);
        else setOpenDialog(target, p);
      },
      onDetach: () => {
        holds.delete(target);
        setOpenDialog(target, null);
      },
    };
    holds.set(target, hold);
    dbg.on('message', hold.onMessage);
    dbg.on('detach', hold.onDetach);
    // Not awaited: a page whose main thread is busy answers late, and the digest's own timeout must be the one that ends the wait.
    // The shim is also put in every page loaded while held, so a box a navigation's page opens at once is dismissed, not blocking.
    void dbg.sendCommand('Page.enable').catch((err) => console.warn('[dialogs] Page.enable failed:', err));
    hold.scriptId = dbg
      .sendCommand('Page.addScriptToEvaluateOnNewDocument', { source: SHIM })
      .then((r: { identifier?: string }) => r.identifier, () => undefined);
    return hold;
  } catch (err) {
    console.warn('[dialogs] debugger attach failed; a dialog the page opens cannot be answered:', err);
    return undefined;
  }
}

function end(target: WebContents): void {
  const hold = holds.get(target);
  if (!hold) return;
  hold.users = Math.max(0, hold.users - 1);
  if (hold.users === 0 && !openDialogOf(target)) release(target);
}

/** `work` with the debugger held for dialogs on `target`; released after unless a dialog is still open. */
export async function withDialogWatch<T>(target: WebContents, work: () => Promise<T>): Promise<T> {
  begin(target);
  try {
    return await work();
  } finally {
    end(target);
  }
}
