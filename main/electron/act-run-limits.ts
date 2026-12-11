import { DEFAULT_RUN_MODE, runModeLimits } from '../../act/run-modes.js';
import { devEnv } from '../../act/dev-env.js';

/**
 * Code-level stop conditions, never a judgment call left to the model —
 * mirrors render.ts's looksUnrendered/MIN_WORDS.
 *
 * Tuned down from an initial 25 turns / 30s / 5 minutes after the first live
 * run against gov.uk: a real turn (a forced-tool Claude call plus a local
 * digest/execute) takes a few seconds, so a page that is actually reachable
 * finishes in single-digit seconds — a budget anywhere near minutes is not a
 * generous allowance, it is a run that has already failed to make progress
 * and is being allowed to keep spending time and API calls anyway.
 */
export const MAX_TURNS = runModeLimits(DEFAULT_RUN_MODE).maxTurns;
// ACT_TURN_TIMEOUT_MS (and ACT_OVERALL_TIMEOUT_MS, read in act-service.ts) are for tools/act-bench, whose simulated model answers slower than the API; a packaged app never
// reads them. Read on each call, since the add-on says whether it is packaged after this module loads.
export const perTurnTimeoutMs = (): number => Number(devEnv('ACT_TURN_TIMEOUT_MS')) || 15_000;

/**
 * HTTP statuses the Anthropic API returns for a problem retrying can never
 * fix: a malformed request, a bad/missing key, or an account-level refusal
 * like insufficient credit balance (all surface as 400 from this API; 401/403
 * cover key/permission failures specifically). Deliberately excludes 429
 * (rate limit -- transient, worth retrying) and 5xx (server-side, also
 * transient) -- those get the normal per-turn retry, since another attempt
 * might actually succeed.
 */
export const NON_RETRYABLE_STATUSES: ReadonlySet<number> = new Set([400, 401, 402, 403]);

/**
 * Bounds `checkScreenshotPermission`'s native dialog: every other model-facing
 * call is bounded by perTurnTimeoutMs(), but an unanswered dialog would hang the
 * whole run and its `currentRun` slot forever. Longer than a turn on purpose (a
 * person reading a prompt is not a network call), yet still a hard ceiling.
 */
export const SCREENSHOT_PERMISSION_TIMEOUT_MS = 30_000;

/** The most characters of a page's remark (a `read`, a select's outcome) kept for the model's next turn; the funded validator refuses a note over 6000. */
export const MAX_PENDING_NOTE_CHARS = 4000;

/** The most characters of an error kept for the model's next turn; the funded validator (server/allowance/src/validate.ts, LIMITS.lastError) refuses one over 1000. */
export const MAX_LAST_ERROR_CHARS = 900;

/** An error cut to MAX_LAST_ERROR_CHARS with a closing ellipsis, so a long page-derived message (a `read` miss that lists every heading) never fails the funded request. */
export function clampLastError(message: string): string {
  return message.length <= MAX_LAST_ERROR_CHARS ? message : `${message.slice(0, MAX_LAST_ERROR_CHARS - 1).trimEnd()}\u2026`;
}

/**
 * Races `promise` against a `ms` timer, resolving to `fallback` (with
 * `timedOut: true` only when the timer won). Never throws, and always clears the
 * timer. A rejection yields `fallback` with `timedOut: false`: only a failure to
 * answer in time counts as a timeout. Exported so the timing is unit-testable
 * with a tiny `ms`.
 */
export async function withTimeout<T>(
  promise: Promise<T>,
  ms: number,
  fallback: T,
): Promise<{ value: T; timedOut: boolean }> {
  let timer!: ReturnType<typeof setTimeout>;
  const timeout = new Promise<{ value: T; timedOut: boolean }>((resolve) => {
    timer = setTimeout(() => resolve({ value: fallback, timedOut: true }), ms);
  });
  const settled = promise.then(
    (value) => ({ value, timedOut: false }),
    () => ({ value: fallback, timedOut: false }),
  );
  const result = await Promise.race([settled, timeout]);
  clearTimeout(timer);
  return result;
}
