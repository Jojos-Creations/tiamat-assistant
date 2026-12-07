/**
 * The actions for controls a click and a fill cannot work: a key press, a drag from one element to another, and the
 * answer to a JS alert, confirm or prompt. Validated here, before anything touches the page, so apply.ts stays small.
 */

import type { ActionDigest, AgentAction } from './types.js';
import { acceptsDialog, parseDialogAnswer } from './dialog-words.js';

export { parseDialogAnswer };

export interface WidgetCheck {
  ok: boolean;
  reason: string;
}

/** Named keys a person can press; a single character is allowed too. Names follow the DOM's `KeyboardEvent.key`. */
export const NAMED_KEYS: ReadonlySet<string> = new Set([
  'Tab', 'Enter', 'Escape', 'Backspace', 'Delete', 'Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown',
]);

/** `Shift+Tab` is the only combination: Control and Meta shortcuts would act on the browser, not the page. */
export function parseKey(value: string): string | null {
  if (value === ' ') return 'Space';
  const raw = value.trim();
  const shifted = /^shift\+(.+)$/i.exec(raw);
  const key = shifted ? shifted[1]! : raw;
  const named = [...NAMED_KEYS].find((k) => k.toLowerCase() === key.toLowerCase()) ?? (/^esc$/i.test(key) ? 'Escape' : /^return$/i.test(key) ? 'Enter' : undefined);
  if (named) return shifted ? `Shift+${named}` : named;
  if ([...key].length === 1 && !shifted) return key;
  return null;
}

/** Enter and Space press whatever holds the focus, and Delete and Backspace remove it: the pause before paying and the consent guard judge that by name, so they need a ref. */
export const keyNeedsRef = (key: string): boolean => /(^|\+)(Enter|Space|Delete|Backspace)$/.test(key);

export function checkWidgetAction(action: AgentAction, digest: ActionDigest): WidgetCheck | null {
  const find = (ref: string | undefined) => digest.elements.find((e) => e.ref === ref);
  if (action.type === 'press') {
    const key = parseKey(action.value ?? '');
    if (!key) return { ok: false, reason: `press needs a key in value: ${[...NAMED_KEYS].join(', ')}, Shift+Tab, or one character; not ${JSON.stringify(action.value ?? '')}` };
    if (keyNeedsRef(key) && !action.ref) return { ok: false, reason: `press ${key} needs the ref of the control it is for` };
    if (action.ref) {
      const el = find(action.ref);
      if (!el) return { ok: false, reason: `stale ref: ${action.ref} not in current digest` };
      if (!el.enabled) return { ok: false, reason: `ref ${action.ref} is disabled` };
    }
    return { ok: true, reason: 'valid' };
  }
  if (action.type === 'drag') {
    if (!action.ref || !action.value) return { ok: false, reason: 'drag needs ref (what to pick up) and value (the ref of where to drop it)' };
    if (action.ref === action.value) return { ok: false, reason: 'drag needs two different refs' };
    for (const ref of [action.ref, action.value]) {
      const el = find(ref);
      if (!el) return { ok: false, reason: `stale ref: ${ref} not in current digest` };
      if (!el.enabled) return { ok: false, reason: `ref ${ref} is disabled` };
    }
    return { ok: true, reason: 'valid' };
  }
  if (action.type === 'dialog' && action.ref) return { ok: false, reason: 'dialog takes no ref: its value is accept, dismiss, or the text to answer a prompt with' };
  // A yes is the person's to allow for the box's own words, so there must be a box the browser itself noted (the digest's box, never text the page shows).
  if (action.type === 'dialog' && acceptsDialog(action.value) && digest.box === undefined) {
    return { ok: false, reason: 'dialog: no JavaScript box is noted on the page, so there is nothing to accept; dismiss is the only answer without one' };
  }
  return null;
}
