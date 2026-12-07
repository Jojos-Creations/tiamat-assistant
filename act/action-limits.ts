/** The closed sets and per-run limits the action validator checks against, and the loop guard's comparisons. */

import { ACTION_TYPE_LIST } from './action-types.js';
export { checkWidgetAction } from './widget-actions.js';
import type { ActionType, AgentAction, ActionDigest, DigestElement } from './types.js';

export const ACTION_TYPES: ReadonlySet<ActionType> = new Set(ACTION_TYPE_LIST);

export const REF_REQUIRED: ReadonlySet<ActionType> = new Set(['click', 'fill', 'select', 'submit', 'look']);

/** Looks the model may take in one run; each one uses up a turn. */
export const MAX_LOOKS_PER_RUN = 3;

/** Pages the model may pin in one run: enough for a twenty-page listing to carry its running total to the last page (a tenth pin was once the end of a count), few enough that the digest stays short. */
export const MAX_PINS_PER_RUN = 20;

/** What a person can be shown a picture of: the roles the digest script gives to pictures, charts and icon graphics. */
export const LOOKABLE_ROLES: ReadonlySet<string> = new Set(['image', 'chart', 'graphic']);

/** Whether `look` may take this element: a picture or chart, or a link or button that is just one picture. */
export function canLookAt(el: Pick<DigestElement, 'role' | 'picture'>): boolean {
  return LOOKABLE_ROLES.has(el.role) || el.picture === true;
}

export function sameAction(a: AgentAction, b: AgentAction): boolean {
  return a.type === b.type && a.ref === b.ref && a.value === b.value;
}

/**
 * What makes two digests "the same page" for the loop guard: where it is, and the text and controls the model was
 * shown. A "next" link keeps its ref on every page of a listing, and a scroll keeps the value "down" -- the same
 * action is only a loop when the page it was proposed against has not moved.
 */
export function digestKey(d: ActionDigest): string {
  return [d.url, d.title, d.excerpt.slice(0, 300), d.elements.length, d.elements.slice(0, 40).map((e) => `${e.ref}:${e.name}`).join('|')].join('\n');
}
