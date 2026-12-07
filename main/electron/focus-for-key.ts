/** Putting the keyboard focus on the control a key press is for, and checking it stayed there for the keys that press what holds it. */

import type { WebContents } from 'electron';
import { keyNeedsRef } from '../../act/widget-actions.js';
import { FIND_BY_REF_FN } from './find-by-ref.js';
import { evalForRef, refArg } from './actuate-refs.js';

/** 0 the ref is not in the page, 1 the control holds the keyboard focus, 2 it does not (it cannot take focus, or the page moved it away). */
const focusScript = (ref: string, focus: boolean): string => `(() => {${FIND_BY_REF_FN}
  const found = sbFindByRef(document, ${refArg(ref)}, 0, 0);
  if (!found) return 0;
  if (${focus}) {
    found.el.scrollIntoView({ block: 'center', behavior: 'instant' });
    if (typeof found.el.focus === 'function') found.el.focus();
  }
  const root = found.el.getRootNode();
  const active = (root && root.activeElement) || found.el.ownerDocument.activeElement;
  return active === found.el ? 1 : 2;
})();`;

/**
 * Focuses `ref`. Enter and Space press whatever holds the focus, and what was judged is the control the ref names: if the
 * focus did not land on it, nothing is pressed (the key would go to some other control, a form's pay button among them).
 */
export async function focusForKey(target: WebContents, ref: string, key: string): Promise<void> {
  const landed = await evalForRef(target, ref, focusScript(ref, true));
  if (!landed) throw new Error(`press: ref ${ref} not found in the live page`);
  if (keyNeedsRef(key) && landed !== 1) throw new Error(`press ${key}: ref ${ref} cannot take the keyboard focus, so ${key} would press whatever else holds it; nothing was pressed. Click it instead, or use the ref of a control that takes focus`);
}

/** The page may have moved the focus since: one more look at the instant before the key goes. */
export async function stillFocused(target: WebContents, ref: string | undefined, key: string): Promise<void> {
  if (ref && keyNeedsRef(key) && (await evalForRef(target, ref, focusScript(ref, false))) !== 1) throw new Error(`press ${key}: the focus left ref ${ref} before the key was sent; nothing was pressed`);
}
