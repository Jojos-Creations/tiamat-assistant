import type { GestureTracker } from '../../host-types.js';
import type { AgentAction } from '../../act/types.js';

/** The only action types a human-originated interaction may report as -- 'done'/'stuck' are the model's own terminal calls, never something a person clicking a link should be able to force. */
const HUMAN_REPORTABLE_ACTION_TYPES: ReadonlySet<string> = new Set(['click', 'fill', 'select', 'navigate']);

/** A web address cut to origin and path: the query and fragment often carry tokens, and the model needs neither. */
function originAndPath(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  try {
    const u = new URL(value);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.origin + u.pathname : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The action a page reported, as the run's history may hold it, or undefined when it must be dropped: a type a person
 * cannot report, or a navigate whose address is not a web address. `action` arrives over IPC, so it is untrusted.
 */
export function humanReportable(action: AgentAction): AgentAction | undefined {
  if (!action || typeof action.type !== 'string' || !HUMAN_REPORTABLE_ACTION_TYPES.has(action.type)) return undefined;
  if (action.type !== 'navigate') return action;
  const value = originAndPath(action.value);
  return value === undefined ? undefined : { ...action, value };
}

/** Whether a page's `guest:human-action` message may reach the run: a navigation counts as the person's only just after a real gesture, because a page can move its own address (history.pushState) alone. */
export function humanActionAllowed(action: unknown, pageId: number, gestureTracker: GestureTracker | undefined): boolean {
  const isNavigate = typeof action === 'object' && action !== null && (action as { type?: unknown }).type === 'navigate';
  return !isNavigate || gestureTracker?.hasRecentGesture(pageId, Date.now()) === true;
}
