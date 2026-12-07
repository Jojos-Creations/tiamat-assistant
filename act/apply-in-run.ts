/** applyAction with what only a run's history can show: a model that keeps scrolling and gets nowhere. */

import { applyAction, type AddressCheck, type ApplyResult } from './apply.js';
import { digestKey } from './action-limits.js';
import { pingPongRefusal } from './ping-pong.js';
import type { ActionDigest, AgentAction } from './types.js';
export { applyAction } from './apply.js';

/** Scrolls in a row a run may take; a page's text is better reached by `read` than by a fourth screenful. */
export const MAX_SCROLLS_IN_A_ROW = 3;
/** Times a run may click one ref on a page that looks the same each time; a tab that showed nothing new three times will not on a fourth press, and a covered control is given up on at its third refusal. */
export const MAX_SAME_CLICKS = 3;
// Clicks already made, per run and per page as digestKey() reads it, keyed by the run's own history array.
const clicked = new WeakMap<AgentAction[], Map<string, number>>();

/** `history` is the run's actions before this one, most recent last; pass the run's own array each turn. `addresses` is the run's address check. */
export function applyInRun(action: AgentAction, digest: ActionDigest, previous: AgentAction | null, previousKey: string | undefined, history: AgentAction[], addresses?: AddressCheck): ApplyResult {
  const steered = addresses?.(action); if (steered?.stop) return steered;
  if (action.type === 'scroll' && history.length >= MAX_SCROLLS_IN_A_ROW && history.slice(-MAX_SCROLLS_IN_A_ROW).every((a) => a.type === 'scroll')) {
    return { ok: false, reason: `${MAX_SCROLLS_IN_A_ROW} scrolls in a row have not finished the goal: answer from what you have seen, read a section by its heading, click something, or report stuck` };
  }
  const loop = pingPongRefusal(action, digest, history); if (loop) return loop;
  const seen = clicked.get(history) ?? new Map<string, number>();
  clicked.set(history, seen);
  const key = `${action.ref} ${action.value ?? ''}\n${digestKey(digest)}`;
  if (action.type === 'click' && (seen.get(key) ?? 0) >= MAX_SAME_CLICKS) {
    return { ok: false, reason: `ref ${action.ref} was clicked ${MAX_SAME_CLICKS} times on this page and the page looks the same: what it shows may already be here (check the element list and the excerpt, or read a section), or it is the wrong control` };
  }
  const result = applyAction(action, digest, previous, previousKey, addresses);
  if (result.ok && action.type === 'click') seen.set(key, (seen.get(key) ?? 0) + 1);
  return result;
}
