/** What a key press or a drag is judged as by the pause before paying and the consent guard: what it presses, as a click or a submit would. */

import type { ActionDigest, AgentAction } from './types.js';
import { DROP } from './drop-step.js';
import { keyNeedsRef, parseKey } from './widget-actions.js';

const PRESSED_BY_CLICK = new Set(['button', 'link', 'checkbox', 'radio', 'switch', 'tab', 'menuitem', 'option', 'summary', 'clickable', 'draggable', 'dropzone']);

/**
 * `action` itself unless it presses what holds the focus or drops something on a target. Enter and Space are returned as the
 * click or submit they amount to; Delete and Backspace as a click on a control (they remove it; typing in a field is nothing);
 * a drag as a click on the drop target, which is what the page does with the dropped thing (a bin, a pay area, a delete button).
 */
export function pressAsJudged(action: AgentAction, digest: ActionDigest): AgentAction {
  if (action.type === 'drag') return { type: 'click', ref: action.value, value: DROP };
  if (action.type !== 'press') return action;
  const key = parseKey(action.value ?? '');
  if (!key || !keyNeedsRef(key)) return action;
  const el = digest.elements.find((e) => e.ref === action.ref);
  const byClick = el !== undefined && PRESSED_BY_CLICK.has(el.role);
  if (/(Delete|Backspace)$/.test(key)) return byClick ? { type: 'click', ref: action.ref } : action;
  return { type: byClick ? 'click' : 'submit', ref: action.ref };
}
