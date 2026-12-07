/**
 * How an adventure ended, in words that say nothing about the person or the page: the app sends one of these when a
 * run ends (addons/assistant/main/electron/allowance-session.ts), and the allowance server only adds it to the day's totals
 * (server/allowance/src/stats.ts). The site's domain rides along only when the person turned that on in Settings.
 * The same module validates both ends, so the app can never send a field the server would not count.
 */

export const OUTCOME_RESULTS = ['done', 'stuck', 'stopped'] as const;
/** Why a stuck run stopped: the model gave up, the step or time limit, a server or API error, or a blocked page. */
export const OUTCOME_STUCK = ['none', 'model', 'cap', 'timeout', 'error', 'blocked'] as const;
export const OUTCOME_ACTIONS = ['none', 'click', 'fill', 'select', 'submit', 'navigate', 'scroll', 'look', 'read', 'pin', 'done', 'stuck', 'other'] as const;
/** What went wrong on the last turn, by kind: a target that was not on the page, a disabled one, the loop guard, a malformed action, or an error. */
export const OUTCOME_ISSUES = ['none', 'missing_target', 'disabled_target', 'loop', 'bad_action', 'error'] as const;
export const OUTCOME_WALLS = ['none', 'login', 'challenge', 'blocked'] as const;
export const OUTCOME_MODES = ['fast', 'accurate'] as const;

export interface Outcome {
  v: 1;
  result: (typeof OUTCOME_RESULTS)[number];
  stuck: (typeof OUTCOME_STUCK)[number];
  steps: number;
  mode: (typeof OUTCOME_MODES)[number];
  /** The stronger model retried a stuck turn. */
  fallback: boolean;
  lastAction: (typeof OUTCOME_ACTIONS)[number];
  issue: (typeof OUTCOME_ISSUES)[number];
  /** The last wall the run met: a sign-in page, a bot check, or a blocked page. */
  wall: (typeof OUTCOME_WALLS)[number];
  /** Ran on TiamatBrowser's allowance rather than the person's own key. */
  funded: boolean;
  app: string;
  /** Only with the person's "share the site's name" switch on. */
  domain?: string;
}

/** The most steps a run can report; more is a bug, not a run. */
export const MAX_OUTCOME_STEPS = 60;
const APP_VERSION = /^[0-9A-Za-z.+-]{1,24}$/;
/** A bare host name: letters, digits, hyphens and dots, no port, path or user. */
const DOMAIN = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,62}$/;

const one = <T extends readonly string[]>(list: T, v: unknown): v is T[number] => typeof v === 'string' && list.includes(v);

/** The outcome in `raw` when every field is one the server counts, else null. Unknown fields are refused, not dropped. */
export function parseOutcome(raw: unknown): Outcome | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const keys = ['v', 'result', 'stuck', 'steps', 'mode', 'fallback', 'lastAction', 'issue', 'wall', 'funded', 'app', 'domain'];
  if (Object.keys(r).some((k) => !keys.includes(k))) return null;
  if (r.v !== 1) return null;
  if (!one(OUTCOME_RESULTS, r.result) || !one(OUTCOME_STUCK, r.stuck) || !one(OUTCOME_MODES, r.mode)) return null;
  if (!one(OUTCOME_ACTIONS, r.lastAction) || !one(OUTCOME_ISSUES, r.issue) || !one(OUTCOME_WALLS, r.wall)) return null;
  if (!Number.isInteger(r.steps) || (r.steps as number) < 0 || (r.steps as number) > MAX_OUTCOME_STEPS) return null;
  if (typeof r.fallback !== 'boolean' || typeof r.funded !== 'boolean') return null;
  if (typeof r.app !== 'string' || !APP_VERSION.test(r.app)) return null;
  if (r.domain !== undefined && (typeof r.domain !== 'string' || !DOMAIN.test(r.domain))) return null;
  return r as unknown as Outcome;
}

/** A page address's host, lowercased and without a leading "www.", or undefined when it has none worth counting. */
export function domainOf(url: string): string | undefined {
  try {
    const u = new URL(url);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return undefined;
    const host = u.hostname.toLowerCase().replace(/^www\./, '');
    return DOMAIN.test(host) ? host : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The outcome the app sends for the renderer's `summary`: its version, whether the allowance paid, and the site's
 * name only when `shareDomain` is on. Null when anything in it is not what the server counts.
 */
export function outcomeToSend(summary: unknown, startUrl: unknown, o: { shareDomain: boolean; funded: boolean; app: string }): Outcome | null {
  const domain = o.shareDomain && typeof startUrl === 'string' ? domainOf(startUrl) : undefined;
  return parseOutcome({
    ...(typeof summary === 'object' && summary !== null ? summary : {}),
    funded: o.funded,
    app: o.app,
    ...(domain ? { domain } : {}),
  });
}

/** One turn of a run as the app records it; only the parts summarizeRun reads. */
export interface TurnRecord {
  action?: { type: string; actor?: string };
  rejected?: boolean;
  reason?: string;
  error?: string;
  stuckReason?: string;
  model?: string;
}

/** The issue kind behind a turn's rejection or error, never its text. */
export function issueOf(turn: TurnRecord | undefined): Outcome['issue'] {
  if (!turn) return 'none';
  if (turn.rejected && turn.reason) {
    if (/^stale ref:/.test(turn.reason)) return 'missing_target';
    if (/ is disabled$/.test(turn.reason)) return 'disabled_target';
    if (/loop guard/.test(turn.reason)) return 'loop';
    return 'bad_action';
  }
  return turn.error ? 'error' : 'none';
}

/** Everything but the app version and the domain, from what the renderer already holds about a finished run. */
export function summarizeRun(run: {
  result: Outcome['result'];
  turns: readonly TurnRecord[];
  mode: Outcome['mode'];
  wall: Outcome['wall'];
}): Omit<Outcome, 'app' | 'funded' | 'domain'> {
  const turns = run.turns.filter((t) => t.action?.actor !== 'human');
  const last = turns.at(-1);
  const stuckReason = [...turns].reverse().find((t) => t.stuckReason)?.stuckReason;
  const models = new Set(turns.map((t) => t.model).filter((m): m is string => typeof m === 'string'));
  const type = last?.action?.type;
  return {
    v: 1,
    result: run.result,
    stuck: run.result !== 'stuck' ? 'none' : stuckReason === 'budget' ? 'cap' : one(OUTCOME_STUCK, stuckReason) ? stuckReason : 'model',
    steps: Math.min(turns.length, MAX_OUTCOME_STEPS),
    mode: run.mode,
    fallback: models.size > 1,
    lastAction: type === undefined ? 'none' : one(OUTCOME_ACTIONS, type) ? type : 'other',
    issue: issueOf(last),
    wall: run.wall,
  };
}

/** What one failure report may carry, enforced by the app before it asks and by the server before it stores. */
export const REPORT_LIMITS = {
  goal: 1_000,
  url: 2_000,
  title: 300,
  value: 300,
  text: 500,
  note: 1_000,
  steps: 60,
  screenshots: 4,
  /** One screenshot as a JPEG data URL, after the app shrinks it. */
  screenshotChars: 400_000,
} as const;

export interface ReportStep {
  turn: number;
  url: string;
  title: string;
  action?: { type: string; ref?: string; value?: string };
  reason?: string;
  error?: string;
}

/** A failure report the person chose to send: what they asked for, where, each step, and the pictures they kept. */
export interface FailureReport {
  v: 1;
  goal: string;
  startUrl: string;
  result: Outcome['result'];
  mode: Outcome['mode'];
  app: string;
  steps: ReportStep[];
  /** JPEG data URLs, by the turn they show. */
  screenshots: { turn: number; jpeg: string }[];
  note?: string;
}

const text = (v: unknown, max: number, optional = false): boolean =>
  (optional && v === undefined) || (typeof v === 'string' && v.length <= max);

/** The report in `raw` when it is within REPORT_LIMITS and has no other fields, else null. */
export function parseReport(raw: unknown): FailureReport | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const keys = ['v', 'goal', 'startUrl', 'result', 'mode', 'app', 'steps', 'screenshots', 'note'];
  if (Object.keys(r).some((k) => !keys.includes(k)) || r.v !== 1) return null;
  if (!text(r.goal, REPORT_LIMITS.goal) || !text(r.startUrl, REPORT_LIMITS.url) || !text(r.note, REPORT_LIMITS.note, true)) return null;
  if (!one(OUTCOME_RESULTS, r.result) || !one(OUTCOME_MODES, r.mode) || typeof r.app !== 'string' || !APP_VERSION.test(r.app)) return null;
  if (!Array.isArray(r.steps) || r.steps.length > REPORT_LIMITS.steps) return null;
  for (const s of r.steps as unknown[]) {
    if (typeof s !== 'object' || s === null) return null;
    const step = s as Record<string, unknown>;
    if (Object.keys(step).some((k) => !['turn', 'url', 'title', 'action', 'reason', 'error'].includes(k))) return null;
    if (!Number.isInteger(step.turn) || !text(step.url, REPORT_LIMITS.url) || !text(step.title, REPORT_LIMITS.title)) return null;
    if (!text(step.reason, REPORT_LIMITS.text, true) || !text(step.error, REPORT_LIMITS.text, true)) return null;
    if (step.action !== undefined) {
      const a = step.action as Record<string, unknown>;
      if (typeof a !== 'object' || a === null || Object.keys(a).some((k) => !['type', 'ref', 'value'].includes(k))) return null;
      if (!text(a.type, 20) || !text(a.ref, 20, true) || !text(a.value, REPORT_LIMITS.value, true)) return null;
    }
  }
  if (!Array.isArray(r.screenshots) || r.screenshots.length > REPORT_LIMITS.screenshots) return null;
  for (const s of r.screenshots as unknown[]) {
    const shot = s as Record<string, unknown>;
    if (typeof shot !== 'object' || shot === null || Object.keys(shot).some((k) => k !== 'turn' && k !== 'jpeg')) return null;
    if (!Number.isInteger(shot.turn) || typeof shot.jpeg !== 'string' || shot.jpeg.length > REPORT_LIMITS.screenshotChars) return null;
    if (!/^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(shot.jpeg)) return null;
  }
  return r as unknown as FailureReport;
}
