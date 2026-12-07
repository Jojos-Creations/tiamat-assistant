/** The press action: one key to the page, as a keyboard sends it, after focusing the control it is for. */

import { BrowserWindow, type WebContents } from 'electron';
import { parseKey } from '../../act/widget-actions.js';
import { evalForRef } from './actuate-refs.js';
import { focusForKey, stillFocused } from './focus-for-key.js';
import { SCRIPT_INPUT } from './script-input.js';
import { sleep } from './sleep.js';

/** Electron's names for the arrow keys; the others share the DOM's. */
const ELECTRON_KEY: Record<string, string> = { ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right' };

/** Keys with no text of their own send no char event. */
const typesText = (key: string): boolean => key === 'Enter' || key === 'Space' || [...key].length === 1;

export async function pressKey(target: WebContents, ref: string | undefined, value: string): Promise<void> {
  const key = parseKey(value);
  if (!key) throw new Error(`press: ${JSON.stringify(value)} is not a key`);
  if (ref) await focusForKey(target, ref, key);
  const shift = key.startsWith('Shift+');
  const name = shift ? key.slice(6) : key;
  if (SCRIPT_INPUT) {
    const domKey = name === 'Space' ? ' ' : name;
    const script = `(() => { const el = document.activeElement || document.body; for (const t of ['keydown', 'keyup']) el.dispatchEvent(new KeyboardEvent(t, { key: ${JSON.stringify(domKey)}, shiftKey: ${shift}, bubbles: true, cancelable: true })); return true; })();`;
    await (ref ? evalForRef(target, ref, script) : target.mainFrame.executeJavaScript(script, false));
    return;
  }
  await stillFocused(target, ref, key);
  const win = BrowserWindow.fromWebContents(target);
  if (win && !win.isVisible()) target.focus();
  const keyCode = ELECTRON_KEY[name] ?? name;
  const modifiers: ('shift')[] = shift ? ['shift'] : [];
  target.sendInputEvent({ type: 'keyDown', keyCode, modifiers });
  if (typesText(name)) target.sendInputEvent({ type: 'char', keyCode: name === 'Space' ? ' ' : keyCode, modifiers });
  target.sendInputEvent({ type: 'keyUp', keyCode, modifiers });
  await sleep(120);
}
