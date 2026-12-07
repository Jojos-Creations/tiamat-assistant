/** A drag judged by where it drops: onto a bin the dragged thing is deleted, though a click on a "Trash" link would only open it. */

import type { StepAsk, StepTarget } from './pay-step.js';

/** Names of a place a thing is dropped to be thrown away. */
const BIN = /\b(trash|trash\s*can|bin|dustbin|recycle|recycling|rubbish|garbage|discard|shred)\b/i;

/** `value` of the click a drag is judged as (addons/assistant/act/press-judged.ts). */
export const DROP = 'drop';

export function dropStep(action: { type: string; ref?: string; value?: string }, page: { url: string; elements: readonly (StepTarget & { ref: string })[] }): StepAsk | null {
  if (action.type !== 'click' || action.value !== DROP) return null;
  const name = page.elements.find((e) => e.ref === action.ref)?.name ?? '';
  if (!BIN.test(name)) return null;
  let host = '';
  try {
    host = new URL(page.url).host;
  } catch {
    // No host to name.
  }
  return { kind: 'delete', control: name.replace(/\s+/g, ' ').trim().slice(0, 60), host, by: 'name' };
}
