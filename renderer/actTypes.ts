/** The acting loop's renderer-side types. They mirror addons/assistant/act/types.ts, which src/'s tsconfig root keeps apart from the client. */

export type ActionType = 'click' | 'fill' | 'select' | 'submit' | 'navigate' | 'scroll' | 'look' | 'pin' | 'spread' | 'done' | 'stuck';

export interface AgentAction {
  type: ActionType;
  /** Stable ref id of the target element, from the current digest. Required for click/fill/select/submit. */
  ref?: string;
  /** fill/select's new value, navigate's destination URL, scroll's direction, pin's note on what the page holds, or done's answer to a goal that asked to find/report something. Absent for click/submit/stuck. */
  value?: string;
  /** 'human' when a person acted on the shared `<webview>` mid-run; absent for an action the model proposed. */
  actor?: 'human';
}

export type RunResult = 'done' | 'stuck' | 'stopped';

/** One acting-loop turn. `reason` is the validation-failure string, set only alongside `rejected: true`. */
export interface RunProgress {
  /** Absent on the wall-lifecycle events sent over the same channel, which carry no runId, turn or digestSummary. */
  runId?: string;
  turn: number;
  action?: AgentAction;
  digestSummary: { url: string; title: string; elementCount: number; private?: { kind: 'bank' | 'health' | 'tax' | 'insurance'; shown: boolean; title?: string } };
  rejected?: boolean;
  reason?: string;
  error?: string;
  /** A note that is not a failure, e.g. that adult-site filtering could not run. */
  notice?: string;
  /** Best-effort data URL of the acting loop's hidden window at this turn; absent if capture failed. */
  screenshot?: string;
  /** On the event that ends a stuck run: why (addons/assistant/main/electron/act-service.ts's StuckReason). */
  stuckReason?: string; wallKind?: 'login' | 'challenge'; // wallKind: the stuck page was a sign-in or a bot check (a label only)
  /** The model that answered this turn; a second model in one run means the stronger retry ran. */
  model?: string; readSites?: string[]; // readSites: the sites the model had read by this event, by name only
}

