/**
 * Owns one cancellable acting run at a time.
 *
 * One module-level `currentRun`, not render.ts's per-URL map: unlike a
 * render (naturally one per tab), a second goal means cancel the first, not
 * run both against the same session — the abort-previous-before-starting-new
 * pattern `renderAbort` uses, simplified to a single slot.
 *
 * The loop takes its side effects (RunDeps) as a parameter instead of
 * importing actuate.ts/claude.ts at module scope, so the step-cap and
 * timeout behavior is unit-testable under plain tsx/node with a fake window
 * and no network call — see test/act-service.test.ts. The real wiring
 * (liveDeps, in act-live-deps.ts) only runs when a caller omits `deps`; the
 * offline test always supplies one, so `electron` is never touched there.
 */

import { randomUUID } from 'node:crypto';
import { endFundedRun } from '../../act/claude.js';
import { devEnv } from '../../act/dev-env.js';
import { SECRET_VALUE, withholdSecrets } from '../../act/secrets.js';
import { DEFAULT_RUN_MODE, isRunMode, runModeLimits, type RunMode } from '../../act/run-modes.js';
import { digestKey, MAX_LOOKS_PER_RUN, MAX_PINS_PER_RUN } from '../../act/action-limits.js';
import { applyAction, applyInRun } from '../../act/apply-in-run.js'; import { RUN_GRANULARITY } from '../../act/address-provenance.js'; import { AddressBook } from '../../act/address-book.js'; import { copyStartLogins } from './run-logins.js'; import { currentGuarded } from './guarded-sites.js';
import type { ActionDigest, AgentAction } from '../../act/types.js';
import { recentRunsText } from '../../act/recent-runs.js';
import { RunReads } from '../../act/run-reads.js'; import { siteNameIn } from '../../act/guarded-site-name.js';
import type { WebContents } from 'electron';
import { focusLabelFor } from '../../act/focus-label.js'; import { PAUSE_RING } from './pause-ring.js';
import { createConsentJudge } from './act-consent-judge.js'; import { watchedPress } from './consent-target.js';
import {
  clampLastError,
  MAX_PENDING_NOTE_CHARS,
  NON_RETRYABLE_STATUSES,
  perTurnTimeoutMs,
  SCREENSHOT_PERMISSION_TIMEOUT_MS,
  withTimeout,
} from './act-run-limits.js';
import { liveDeps } from './act-live-deps.js'; import { readOpenPages } from './act-open-pages.js';
import { createBlockGuard, destinationOf } from './act-blocked.js'; import { heldReport, readPress, stepPause } from './act-step-pause.js'; import type { Gate } from './act-gate.js';
import { RunClock } from './act-ask.js'; import { SiteGate } from './act-site-gate.js'; import { PAUSE_NOTICES } from '../../act/pay-step.js';
import { RunSpend, SPEND_STOP, SPEND_WARNING } from './act-run-spend.js';
import { COVERED_STOP, CoveredRefusals } from './act-covered.js'; import { stuckWallLabel } from '../../act/stuck-wall.js'; import { pressAsJudged } from '../../act/press-judged.js'; import { withJudgedBox } from '../../act/dialog-words.js'; import { baseOptions, turnBase, type TurnBase } from '../../act/page-text.js';
import type { LiveRunTarget, RunDeps, RunOptions, RunProgress, RunResult, StuckReason } from './act-run-types.js';
import { humanReportable } from './human-navigation.js';
import { forModel, hideFromPage, hideTyped, hideVerdict, PRIVATE_NO_SCREENSHOT, privatePatterns, startPrivate } from './act-private.js';

/** Whether the run in flight may show the model passwords and card numbers; money mode's Turn off clears it mid-run. */
let activeSecrets = { allowed: false };

/** Money mode's Turn off: from the next read on, the run in flight sees passwords and card numbers hidden again. */
export function withholdSecretsNow(): void {
  activeSecrets.allowed = false;
}

let currentRun: AbortController | null = null;

/**
 * The in-flight run's own `history` array, set for that run only (see startRun)
 * so a human action can be appended from outside the loop. One run at a time
 * (see `currentRun`), so a single module-level slot is enough.
 */
let activeHistory: AgentAction[] | null = null;

/**
 * The WebContents id of the in-flight run's shared, visible target, or `null`
 * when it drives its own hidden window; same lifetime as `activeHistory`.
 * Both <LiveWebview> instances carry the human-action preload, so without this
 * a person clicking a panel the run is NOT driving would inject a phantom
 * `actor: 'human'` entry into its history. See handleHumanActionMessage.
 */
let activeSharedTargetId: number | null = null;

/** Which WebContents the current run is driving, or null: a run's click must not pass a warning page's proceed check. */
export function getActiveSharedTargetId(): number | null {
  return activeSharedTargetId;
}

/**
 * What a human-originated action needs to become a renderer-visible
 * `RunProgress` entry the moment it happens, not on the model's next turn.
 * Set and cleared with `activeHistory`; `activeTurnsUsed` and
 * `activeDigestSummary` mirror the loop-local values each turn so a caption
 * between two turns is still current.
 */
let activeOnProgress: ((p: RunProgress) => void) | null = null;
let activeRunId: string | null = null;
let activeTurnsUsed = 0;
let activeDigestSummary: { url: string; title: string; elementCount: number } | null = null;

/**
 * Appends a human-originated interaction (click, fill, select or navigate in
 * the shared `<webview>` mid-run) to the in-flight run's `history`, so the next
 * `proposeAction` sees it.
 *
 * A silent no-op when no run is in flight, `action.type` is outside the closed
 * set a person may report, or a navigate is not to a web address; a navigate keeps
 * only its origin and path.
 *
 * Takes no sender: the sender check lives in handleHumanActionMessage, so tests
 * of this function and of the sender mismatch each prove one thing.
 */
export function reportHumanAction(reported: AgentAction): void {
  const action = humanReportable(reported);
  if (!activeHistory || !action) return;
  const raw = action.secret && !activeSecrets.allowed && action.value !== undefined ? SECRET_VALUE : action.value;
  const value = action.type === 'fill' || action.type === 'select' ? hideTyped(raw, action.ref) : hideFromPage(raw);
  const tagged: AgentAction = { type: action.type, ref: action.ref, value, actor: 'human' };
  activeHistory.push(tagged);
  // Surface it in the receipt log now; `activeRunId` is always set whenever `activeHistory` is, so the `?? ''` is defensive only.
  activeOnProgress?.({
    runId: activeRunId ?? '',
    turn: activeTurnsUsed,
    action: tagged,
    digestSummary: activeDigestSummary ?? { url: '', title: '', elementCount: 0 },
  });
}

/**
 * The entry point for main.ts's 'guest:human-action' IPC handler, kept a plain
 * function so the sender check is unit-testable without Electron IPC.
 *
 * Drops the event unless `senderId` is exactly the in-flight run's shared
 * target: no shared target, an unrelated sender, and GoalFrontPage's hidden
 * prefetch `<LiveWebview>` (which carries the same preload) are all rejected.
 */
export function handleHumanActionMessage(senderId: number, action: unknown): void {
  if (activeSharedTargetId === null || senderId !== activeSharedTargetId) return;
  if (!action || typeof action !== 'object') return;
  reportHumanAction(action as AgentAction);
}

/**
 * Run the digest → propose → validate → execute loop toward `goal`, starting
 * at `url`. Aborts any run already in flight first.
 *
 * Resolves 'done' or 'stuck' when the model says so; 'stuck' if the hard step
 * cap or the overall timeout is hit first; 'stopped' if cancelRun() was
 * called. `onProgress` fires once per turn, including rejected or failed
 * ones — they still count against the step cap, so a confused loop can never
 * spin forever, and a thrown proposeAction (a transport failure or its own
 * per-call timeout) is handled the same way: a failed turn, fed back as
 * context, never a silent infinite retry.
 *
 * The three ways a run can resolve 'stuck' without the model ever saying
 * "done" -- the model itself proposing "stuck", the hard step cap running
 * out, or the overall deadline elapsing -- are distinct events, not one: the
 * RunResult itself stays 'stuck' for all three (that top-level contract is
 * what the already-shipped act:start caller and its RunResult mirror
 * expect), but the terminal RunProgress event's `stuckReason` field
 * ('model' | 'cap' | 'timeout', see StuckReason) tells the two apart for
 * anything reading the progress stream. The overall-timeout case is also the
 * one path that is otherwise silent: the deadline is checked before that
 * turn's own buildDigest, so without this, a run that times out never fires
 * `onProgress` even once.
 *
 * `liveTarget` is ignored whenever `deps` is supplied: it is how the app's `act:start` handler hands in the visible
 * `<webview>` for the real wiring to drive.
 */
export async function startRun(
  goal: string,
  url: string,
  report: (p: RunProgress) => void,
  deps?: RunDeps,
  liveTarget?: LiveRunTarget,
  options: RunOptions = {},
): Promise<RunResult> {
  currentRun?.abort();
  const controller = new AbortController();
  currentRun = controller;
  const guarded = currentGuarded(); const reads = new RunReads(guarded); const onProgress = reads.stamp(report);
  const secrets = { allowed: options.allowSecrets === true };
  activeSecrets = secrets;
  startPrivate(goal);
  const allowAdult = options.allowAdult === true;
  const mode: RunMode = isRunMode(options.mode) ? options.mode : DEFAULT_RUN_MODE; const rescue = options.rescue === true ? { rescue: true } : {};
  const limits = runModeLimits(mode);
  const maxTurns = limits.maxTurns;
  // tools/act-bench lengthens the deadline for its slower simulated model; a packaged app never reads the variable.
  const overallTimeoutMs = Number(devEnv('ACT_OVERALL_TIMEOUT_MS')) || limits.overallTimeoutMs;

  const runId = randomUUID();
  const d = deps ?? (await liveDeps(liveTarget));
  const opened = await d.openTarget();
  // With a phone panel the loop drives a hidden desktop view, and the panel follows it.
  const target = opened.webContents;
  const phone = opened.phone;

  // Best-effort: a capture/persist failure (or no persistTurn dep, e.g.
  // under test) must never fail a turn -- local playback recording is a
  // review nicety, never part of the loop's own correctness.
  const persist = async (turn: number): Promise<void> => {
    if (!d.persistTurn) return;
    try {
      await d.persistTurn(target, runId, turn, { goal, url, moneyMode: secrets.allowed });
    } catch {
      // swallowed on purpose -- see comment above
    }
  };

  const history: AgentAction[] = [];
  activeHistory = history;
  /** Origins this run accepted cookies on under the person's setting; their data is cleared when the run ends. */
  const consentSites = new Set<string>();
  // Read only by handleHumanActionMessage. `null` when the run has no shared target (a hidden window's id means nothing
  // there), so a hidden-window run rejects every sender, not just mismatched ones.
  // When a driver works for a panel, the view the person sees (the panel, or the run's own view over it) is the shared
  // target: human actions come from it.
  activeSharedTargetId = phone ? phone.id : opened.shared ? target.id : null;
  activeOnProgress = onProgress; activeRunId = runId;
  activeTurnsUsed = 0; activeDigestSummary = null;

  /** The panel's following and the driver's hooks, both ended with the run; set once the site gate they report to exists. */
  let stopFollowing: (() => void) | undefined;
  let focusEnded = false;
  let focusChain: Promise<void> = Promise.resolve();
  /** Points the panel at what `action` worked on, one at a time, telling it of a miss; with `held` (a step's control) it rings that until released. */
  const showInPhone = (action: AgentAction, digest: ActionDigest, held?: string): (() => void) | undefined => {
    const label = phone && d.revealInPhone ? held || focusLabelFor(action, digest) : undefined;
    if (!phone || !label) return undefined;
    focusChain = focusChain.then(async () => {
      if (focusEnded || phone.isDestroyed()) return;
      const hit = await d.revealInPhone!(phone, label, held === undefined ? undefined : PAUSE_RING).catch(() => true);
      if (!focusEnded) d.emitFocus?.({ webContentsId: phone.id, label: hit ? null : label });
    });
    if (held === undefined) return undefined;
    return () => void (focusChain = focusChain.then(() => d.releaseInPhone?.(phone)));
  };

  try {
    const { blockedBy, endBlocked } = createBlockGuard({ deps: d, allowAdult, runId, target, onProgress });
    const judgeConsent = createConsentJudge(d, target, consentSites);

    if (d.checkUrl && !allowAdult && d.adultFilterAvailable && !d.adultFilterAvailable()) {
      onProgress({
        runId,
        turn: 0,
        digestSummary: { url, title: '', elementCount: 0 },
        notice: 'Adult-site filtering is unavailable: no adult list has loaded on this device yet.',
      });
    }
    const startSummary = { url, title: '', elementCount: 0 };
    const startHit = await blockedBy(url);
    if (startHit) return await endBlocked(startHit, 0, url, startSummary);
    const runStart = { startUrl: url, goal, granularity: d.siteGranularity ?? RUN_GRANULARITY, guarded, engine: (await d.searchEngine?.().catch(() => undefined)) ?? 'duckduckgo', ...(options.removedSites ? { removedSites: options.removedSites } : {}) } as const;
    const addresses = new AddressBook(runStart);
    const clock = new RunClock(Date.now() + (d.overallTimeoutMs ?? overallTimeoutMs));
    const siteGate = new SiteGate({ book: addresses, deps: d, target, signal: controller.signal, clock, start: url, history, ...(d.siteCardWaitMs !== undefined ? { cardWaitMs: d.siteCardWaitMs } : {}) });
    const unfollow = phone && d.followPhone ? d.followPhone(target, phone, siteGate.follow) : undefined;
    const unguard = d.guardNavigation?.(target, siteGate.hook);
    stopFollowing = () => (unfollow?.(), unguard?.());
    await copyStartLogins(d, target, runStart);
    await d.navigate(target, url, goal);
    const landedHit = await blockedBy(d.currentUrl?.(target));
    if (landedHit) return await endBlocked(landedHit, 0, d.currentUrl!(target), startSummary);
    const openPages = await readOpenPages(options.openPages, d.buildDigest, { goal, allowSecrets: secrets.allowed, ticked: options.readPages, reads, onTicked: (page) => (addresses.sawPage(page, page.links), siteGate.ticked(page.url)) });
    const recentRuns = recentRunsText(options.recentRuns ?? [], siteNameIn(url, guarded), guarded);
    let previous: AgentAction | null = null;
    // The page the previous action was proposed against: the same action on a page that has since moved is not a loop.
    let previousKey: string | undefined;
    let lastError: string | undefined;
    let lastDigest: ActionDigest | null = null;
    let turnsUsed = 0;
    // The look action: how many the model has taken, and the picture it asked for, to attach to its next turn only.
    let looksUsed = 0;
    let pendingLook: { ref: string; name: string; base64: string } | null = null;
    // What the last action returned besides moving the page, shown on the next turn only.
    let pendingNote: string | null = null;
    const pinnedUrls = new Set<string>();
    let spreadAsked = false;
    const freeTurns = (): number => pinnedUrls.size + (spreadAsked ? 1 : 0);
    const spend = new RunSpend();
    const covered = new CoveredRefusals(); let base: TurnBase | undefined;
    const holdStep = stepPause({ deps: d, target, signal: controller.signal, deadline: clock, show: showInPhone });
    /** Every check before an action reaches the page (consent, block lists, the pause), for the loop and the screenshot retry alike so they cannot drift; each reads the action as it is pressed. */
    const gate = async (action: AgentAction, digest: ActionDigest, read = digest): Promise<Gate> => {
      const consent = hideVerdict(await judgeConsent(pressAsJudged(action, read), read));
      if (consent.kind === 'refuse') return { kind: 'consent', verdict: consent };
      const heading = destinationOf(pressAsJudged(action, digest), digest);
      const hit = await blockedBy(heading);
      if (hit) return { kind: 'blocked', hit, heading: heading! };
      const pressed = pressAsJudged(action, digest);
      try {
        // The site and posting rules read the press once and the pay pause judges that same read, so the three cannot disagree about what is pressed.
        const press = { context: await readPress(d, target, pressed, digest.elements.find((e) => e.ref === pressed.ref)) };
        const sited = await siteGate.before(pressed, digest, press.context, history);
        if (sited.kind !== 'go') return { kind: 'held', held: sited };
        const held = await holdStep(pressed, digest, press);
        return held.kind === 'go' ? { kind: 'go', consent, ...(sited.instead ? { instead: sited.instead } : {}), ...(sited.site ? { site: sited.site } : {}) } : { kind: 'held', held };
      } catch {
        return { kind: 'held', held: { kind: 'end', result: 'stuck', notice: PAUSE_NOTICES.unjudged } };
      }
    };
    /** Judges where the page is now, before it is read or shown: null when the run may go on, else how it ends. */
    const arrived = async (turn: number, summary: RunProgress['digestSummary'], action?: AgentAction): Promise<RunResult | null> => {
      const held = await siteGate.arrive(history);
      if (held.kind === 'go') return null;
      const report = heldReport(held);
      if (report) onProgress({ runId, turn, ...(action ? { action } : {}), digestSummary: summary, ...report, stats: d.lastCallStats?.() ?? null, screenshot: await shoot() });
      return held.kind === 'end' ? held.result : 'stuck';
    };
    // Best-effort: a capture failure (or no captureScreenshot dep, e.g. under
    // test) must never fail a turn -- the screenshot is a visibility nicety,
    // not part of the loop's own correctness.
    const shoot = async (): Promise<string | undefined> => {
      try {
        return d.captureScreenshot ? await d.captureScreenshot(target) : undefined;
      } catch {
        return undefined;
      }
    };

    /**
     * The one bounded screenshot-assisted retry, tried right before this run
     * would otherwise resolve 'stuck' — never on the happy path (every
     * caller of this is itself already on a 'stuck' path). Gated by
     * checkScreenshotPermission; if that dep is absent, denies, or the
     * capture comes back empty, this falls through to 'stuck', so a caller
     * that supplies none of the three optional deps sees a plain 'stuck'.
     */
    const finishStuck = async (reason: StuckReason): Promise<RunResult> => {
      const fallbackTurn = turnsUsed + 1;
      const fallbackDigestSummary = lastDigest
        ? { url: lastDigest.url, title: lastDigest.title, elementCount: lastDigest.elements.length }
        : { url, title: '', elementCount: 0 };

      // Only a timeout can arrive here with this turn unreported: 'model' and 'cap' already reported it in the loop.
      if (reason === 'timeout') {
        onProgress({
          runId,
          turn: fallbackTurn,
          digestSummary: fallbackDigestSummary,
          stuckReason: reason,
          stats: d.lastCallStats?.() ?? null,
        });
      }

      if (!lastDigest || !d.checkScreenshotPermission || !d.captureAnnotatedScreenshot || !d.proposeActionWithScreenshot) {
        return 'stuck';
      }
      // Locals keep the guard's narrowing for the closure below.
      const checkPermission = d.checkScreenshotPermission;
      const captureAnnotated = d.captureAnnotatedScreenshot;
      const proposeWithScreenshot = d.proposeActionWithScreenshot;
      let digest = lastDigest;
      let digestSummary: RunProgress['digestSummary'] = fallbackDigestSummary;
      activeDigestSummary = digestSummary;

      // The last step may have navigated, so the page on screen is read again and judged by its own rules.
      const fresh = await d
        .buildDigest(target, goal)
        .then((read) => forModel(secrets.allowed ? read : withholdSecrets(read)))
        .catch(() => null);
      if (fresh) {
        digest = fresh.digest; addresses.sawPage(fresh.read, fresh.links);
        digestSummary = activeDigestSummary = fresh.summary;
      }
      // Patterns cannot see values painted in a canvas or picture, so a hidden private page sends no screenshot at all.
      if (privatePatterns()) {
        await persist(fallbackTurn);
        onProgress({ runId, turn: fallbackTurn, digestSummary, error: PRIVATE_NO_SCREENSHOT, stats: d.lastCallStats?.() ?? null, screenshot: await shoot() });
        return 'stuck';
      }

      // Bounded, since an unanswered native prompt would hang the run; a decline and a timeout are reported apart.
      const permissionTimeoutMs = d.screenshotPermissionTimeoutMs ?? SCREENSHOT_PERMISSION_TIMEOUT_MS;
      const { value: allowed, timedOut } = await withTimeout(checkPermission(), permissionTimeoutMs, false);
      if (!allowed) {
        await persist(fallbackTurn);
        onProgress({
          runId,
          turn: fallbackTurn,
          digestSummary,
          error: timedOut
            ? 'Screenshot-assisted retry timed out waiting for a response to the permission prompt'
            : 'Screenshot-assisted retry declined',
          stats: d.lastCallStats?.() ?? null,
          screenshot: await shoot(),
        });
        return 'stuck';
      }

      const capture = fresh ? await captureAnnotated(target, digest, privatePatterns()).catch(() => null) : null;
      if (!capture) {
        // The person allowed it, but the capture failed or its redaction failed closed (screenshot-redact.ts).
        await persist(fallbackTurn);
        onProgress({
          runId,
          turn: fallbackTurn,
          digestSummary,
          error: 'Screenshot-assisted retry could not capture a usable screenshot',
          stats: d.lastCallStats?.() ?? null,
          screenshot: await shoot(),
        });
        return 'stuck';
      }

      let action: AgentAction;
      try {
        action = await proposeWithScreenshot(goal, digest, history, capture, {
          runId,
          mode, ...rescue,
          lastError, timeoutMs: perTurnTimeoutMs(),
          ...(base ? baseOptions(base) : {}),
        });
      } catch (err) {
        await persist(fallbackTurn);
        onProgress({
          runId,
          turn: fallbackTurn,
          digestSummary,
          error: err instanceof Error ? err.message : String(err),
          stats: d.lastCallStats?.() ?? null,
          screenshot: await shoot(),
        });
        return 'stuck';
      }

      if (action.type === 'done' || action.type === 'stuck') {
        await persist(fallbackTurn);
        onProgress({ runId, turn: fallbackTurn, action, digestSummary, stats: d.lastCallStats?.() ?? null, screenshot: await shoot() });
        return action.type;
      }

      const check = applyAction(action, digest, previous, undefined, addresses.checker(digest.url, history));
      if (!check.ok) {
        await persist(fallbackTurn);
        onProgress({
          runId,
          turn: fallbackTurn,
          action,
          digestSummary,
          rejected: true,
          reason: check.reason,
          stats: d.lastCallStats?.() ?? null,
          screenshot: await shoot(),
        });
        return 'stuck';
      }

      const fallbackGate = await gate(action, digest);
      if (fallbackGate.kind === 'consent') {
        await persist(fallbackTurn);
        onProgress({
          runId,
          turn: fallbackTurn,
          action,
          digestSummary,
          rejected: true,
          reason: fallbackGate.verdict.reason,
          stats: d.lastCallStats?.() ?? null,
          screenshot: await shoot(),
        });
        return 'stuck';
      }
      if (fallbackGate.kind === 'blocked') return await endBlocked(fallbackGate.hit, fallbackTurn, fallbackGate.heading, digestSummary, action);
      if (fallbackGate.kind === 'held') {
        const report = heldReport(fallbackGate.held);
        await persist(fallbackTurn);
        if (report) onProgress({ runId, turn: fallbackTurn, action, digestSummary, ...report, stats: d.lastCallStats?.() ?? null, screenshot: await shoot() });
        return fallbackGate.held.kind === 'end' ? fallbackGate.held.result : 'stuck';
      }

      try {
        await d.executeAction(target, fallbackGate.instead ?? withJudgedBox(action, digest));
      } catch (err) {
        await persist(fallbackTurn);
        onProgress({
          runId,
          turn: fallbackTurn,
          action,
          digestSummary,
          error: err instanceof Error ? err.message : String(err),
          stats: d.lastCallStats?.() ?? null,
          screenshot: await shoot(),
        });
        return 'stuck';
      }

      const fallbackArrived = await blockedBy(d.currentUrl?.(target));
      if (fallbackArrived) return await endBlocked(fallbackArrived, fallbackTurn, d.currentUrl!(target), digestSummary, action);
      const fallbackLanded = await arrived(fallbackTurn, digestSummary, action);
      if (fallbackLanded) return fallbackLanded;

      await persist(fallbackTurn);
      onProgress({ runId, turn: fallbackTurn, action, digestSummary, stats: d.lastCallStats?.() ?? null, screenshot: await shoot() });
      // Bounded to this one extra turn: an executed non-terminal action still
      // resolves 'stuck' (the run does not loop again), unless the model
      // itself answered 'done' above.
      return 'stuck';
    };

    // Where the start page landed is judged like any other arrival, before anything on it is read.
    const first = await arrived(0, startSummary);
    if (first) return first;
    // A kept pin or spread does not use up a step, so neither shortens a Fast run; MAX_PINS_PER_RUN and one spread bound the extra turns.
    for (let turn = 1; turn <= maxTurns + freeTurns(); turn++) {
      if (controller.signal.aborted) return 'stopped';
      if (Date.now() > clock.deadline) return await finishStuck('timeout');
      // Stops before a turn as large as the last would go over the run's limit, rather than after it has.
      if (spend.wouldExceed(d.activeModel?.())) {
        onProgress({ runId, turn, digestSummary: activeDigestSummary ?? { url, title: '', elementCount: 0 }, error: SPEND_STOP, stuckReason: 'budget' });
        return 'stuck';
      }

      // True only on the loop's last permitted turn -- if nothing below
      // returns early (a 'done'/'stuck' action, or cancellation), this
      // turn's own onProgress call is the last one the caller will ever see
      // before the step cap ends the run, so it alone carries stuckReason
      // 'cap'. Every earlier turn leaves it unset.
      const isFinalTurn = turn === maxTurns + freeTurns();

      // A page that moved between turns is judged before it is read, so a look-alike sign-in page gets its card before any hand-off.
      const late = await arrived(turn, activeDigestSummary ?? { url, title: '', elementCount: 0 });
      if (late) return late;
      // A page that reads as private reaches the model with its amounts, names and numbers hidden; the person's view is untouched.
      const { digest, read, links, summary: digestSummary } = forModel(secrets.allowed ? await d.buildDigest(target, goal) : withholdSecrets(await d.buildDigest(target, goal)));
      addresses.sawPage(read, links);
      lastDigest = digest;
      turnsUsed = turn;
      activeTurnsUsed = turn;
      activeDigestSummary = digestSummary;
      base = turnBase(base, digest);

      // The page the digest describes is where the run actually is, so this also catches a redirect or a link the
      // page followed on its own.
      const pageHit = await blockedBy(digest.url);
      if (pageHit) return await endBlocked(pageHit, turn, digest.url, digestSummary);

      let action: AgentAction;
      let answeredBy = d.activeModel?.();
      try {
        const lookOpts = {
          canLook: Boolean(d.look) && looksUsed < MAX_LOOKS_PER_RUN && !privatePatterns(),
          ...(pendingLook ? { look: pendingLook } : {}),
          ...(pendingNote ? { note: pendingNote } : {}), ...baseOptions(base), ...(openPages ? { openPages } : {}), ...(recentRuns ? { recentRuns } : {}),
        };
        try {
          action = await d.proposeAction(goal, digest, history, { runId, mode, ...rescue, lastError: hideFromPage(lastError), timeoutMs: perTurnTimeoutMs(), ...lookOpts });
        } finally {
          spend.add(answeredBy, d.lastCallStats?.());
        }
        // The picture rides on one turn only, and stays queued if the call itself failed.
        pendingLook = null;
        pendingNote = null;
        // A smaller model's "stuck" is not final: the same turn goes once to the fallback, whose answer stands.
        const fallback = action.type === 'stuck' && answeredBy && options.rescue !== true ? d.fallbackModel?.(answeredBy) : null;
        if (fallback) {
          try {
            const second = await d.proposeAction(goal, digest, history, { runId, mode, ...rescue, lastError: hideFromPage(lastError), timeoutMs: perTurnTimeoutMs(), model: fallback, ...lookOpts }).finally(() => spend.add(fallback, d.lastCallStats?.()));
            action = second;
            answeredBy = fallback;
          } catch (err) {
            console.warn('[act] the fallback model failed, the first answer stands:', err instanceof Error ? err.message : err);
          }
        }
      } catch (err) {
        lastError = clampLastError(err instanceof Error ? err.message : String(err));
        await persist(turn);
        // Read by shape, not `instanceof ClaudeActionError`: this file never imports claude.ts, so tests reach no network.
        const status = err instanceof Error && 'status' in err ? (err as { status?: unknown }).status : undefined;
        const isPermanent = typeof status === 'number' && NON_RETRYABLE_STATUSES.has(status);
        onProgress({
          runId,
          turn,
          digestSummary,
          error: lastError,
          ...(isPermanent ? { stuckReason: 'error' as const } : isFinalTurn ? { stuckReason: 'cap' as const } : {}),
          stats: d.lastCallStats?.() ?? null,
          screenshot: await shoot(),
        });
        // A permanent failure (bad request, bad/missing key, insufficient
        // credit balance) will fail the exact same way on every future turn
        // -- retrying up to MAX_TURNS times just repeats the same error and
        // burns the step cap for nothing. Only these specific statuses are
        // treated as permanent; anything else (429 rate limit, 5xx, a thrown
        // fetch, a timeout) stays retryable, since trying again might work.
        // Skips finishStuck()'s screenshot-assisted retry on purpose: that
        // path exists for the MODEL being stuck on what to do next, and a
        // screenshot can't fix an account-level problem the API itself is
        // refusing to serve at all -- it would just fail the exact same way,
        // after bothering the user with a pointless permission dialog first.
        if (isPermanent) {
          return 'stuck';
        }
        continue;
      }

      if (controller.signal.aborted) return 'stopped';
      if (spend.warnNow(d.activeModel?.())) onProgress({ runId, turn, digestSummary, notice: SPEND_WARNING });
      const modelField = answeredBy ? { model: answeredBy } : {};

      if (action.type === 'done' || action.type === 'stuck') {
        showInPhone(action, digest);
        await persist(turn);
        onProgress({
          runId,
          turn,
          action,
          digestSummary,
          ...(action.type === 'stuck' ? { stuckReason: 'model' as const, ...stuckWallLabel(digest) } : {}),
          ...modelField,
          stats: d.lastCallStats?.() ?? null,
          screenshot: await shoot(),
        });
        if (action.type === 'done') return 'done';
        return await finishStuck('model');
      }

      const check = applyInRun(action, digest, previous, previousKey, history, addresses.checker(digest.url, history));
      previous = action;
      previousKey = digestKey(digest);
      history.push(action.type === 'pin' ? { ...action, at: digest.url } : action);

      if (!check.ok) {
        lastError = clampLastError(check.reason);
        await persist(turn);
        onProgress({
          runId,
          turn,
          action,
          digestSummary,
          rejected: true,
          reason: check.reason,
          ...(check.stop ? { stuckReason: 'model' as const } : isFinalTurn ? { stuckReason: 'cap' as const } : {}),
          ...modelField,
          stats: d.lastCallStats?.() ?? null,
          screenshot: await shoot(),
        });
        if (check.stop) return 'stuck';
        continue;
      }

      if (action.type === 'look') {
        // Not a page action: nothing is clicked or navigated. The picture is captured (redacted) and rides on the next turn.
        if (privatePatterns()) {
          lastError = 'no looks on this page: its pictures are hidden from you, like its amounts and names';
        } else if (!d.look || looksUsed >= MAX_LOOKS_PER_RUN) {
          lastError = `no looks left: a run gets ${MAX_LOOKS_PER_RUN}`;
        } else {
          looksUsed += 1;
          const seen = await d.look(target, digest, action.ref!, privatePatterns());
          if (seen.ok) {
            pendingLook = { ref: action.ref!, name: seen.name, base64: seen.base64 };
            lastError = undefined;
          } else {
            lastError = clampLastError(`look failed: ${seen.error}`);
          }
        }
        await persist(turn);
        onProgress({
          runId,
          turn,
          action,
          digestSummary,
          ...(lastError ? { error: lastError } : {}),
          ...(isFinalTurn ? { stuckReason: 'cap' as const } : {}),
          ...modelField,
          stats: d.lastCallStats?.() ?? null,
          screenshot: await shoot(),
        });
        continue;
      }

      if (action.type === 'pin' || action.type === 'spread') {
        // Not page actions either: the renderer keeps the pinned pages for the person's digest, and a spread opens them in
        // workspaces of their own once the run ends.
        if (action.type === 'spread') lastError = spreadAsked ? 'spread is already asked for; pin pages or finish' : undefined;
        else if (pinnedUrls.size >= MAX_PINS_PER_RUN) lastError = `no pins left: a run gets ${MAX_PINS_PER_RUN}`;
        else if (pinnedUrls.has(digest.url)) lastError = 'this page is already pinned';
        else lastError = undefined;
        if (action.type === 'spread') spreadAsked = true;
        else if (!lastError) pinnedUrls.add(digest.url);
        await persist(turn);
        onProgress({
          runId,
          turn,
          action,
          digestSummary,
          ...(lastError ? { error: lastError } : {}),
          // A pin or spread kept on the last step gives the run one more.
          ...(turn === maxTurns + freeTurns() ? { stuckReason: 'cap' as const } : {}),
          ...modelField,
          stats: d.lastCallStats?.() ?? null,
          ...(action.type === 'pin' ? { screenshot: await shoot() } : {}),
        });
        continue;
      }

      const gated = await gate(action, digest, read);
      if (gated.kind === 'consent') {
        lastError = clampLastError(gated.verdict.reason);
        await persist(turn);
        onProgress({
          runId,
          turn,
          action,
          digestSummary,
          rejected: true,
          reason: gated.verdict.reason,
          ...(isFinalTurn ? { stuckReason: 'cap' as const } : {}),
          ...modelField,
          stats: d.lastCallStats?.() ?? null,
          screenshot: await shoot(),
        });
        continue;
      }
      if (gated.kind === 'blocked') return await endBlocked(gated.hit, turn, gated.heading, digestSummary, action);
      if (gated.kind === 'held') {
        const { held } = gated;
        const report = heldReport(held);
        if (held.kind === 'refuse') lastError = clampLastError(held.reason);
        await persist(turn);
        if (report) onProgress({ runId, turn, action, digestSummary, ...report, ...(held.kind === 'refuse' && isFinalTurn ? { stuckReason: 'cap' as const } : {}), ...modelField, stats: d.lastCallStats?.() ?? null, screenshot: await shoot() });
        if (held.kind === 'end') return held.result;
        continue;
      }
      let consentNotice: { notice?: string } = gated.consent.kind === 'accept-and-clear' ? { notice: gated.consent.reason } : {};

      const urlBefore = d.currentUrl?.(target);
      try {
        const { returned, notice } = await watchedPress(d, target, gated.consent, digest.url, consentSites, () => d.executeAction(target, gated.instead ?? withJudgedBox(action, digest))); if (notice) consentNotice = { notice };
        // A remark from the page can be as long as the page makes it; the model's next prompt gets a bounded one.
        pendingNote = typeof returned === 'string' && returned ? hideFromPage(returned).slice(0, MAX_PENDING_NOTE_CHARS) : null;
        // A page that moved is followed by the panel as a whole; the element worked on belongs to the one it left.
        if (d.currentUrl?.(target) === urlBefore) showInPhone(action, digest);
      } catch (err) {
        // A failed action is a failed turn the model is told about, never a crash. The page's own text in the error
        // (option lists, headings, a covering layer) is hidden as the digest is.
        const message = err instanceof Error ? err.message : String(err);
        const giveUp = covered.stopAfter(clampLastError(message));
        lastError = clampLastError(hideFromPage(message));
        await persist(turn);
        onProgress({
          runId,
          turn,
          action,
          digestSummary,
          error: giveUp ? COVERED_STOP : lastError,
          ...(giveUp ? { stuckReason: 'model' as const } : isFinalTurn ? { stuckReason: 'cap' as const } : {}),
          ...modelField,
          stats: d.lastCallStats?.() ?? null,
          screenshot: await shoot(),
        });
        if (giveUp) return 'stuck';
        continue;
      }

      const arrivedHit = await blockedBy(d.currentUrl?.(target));
      if (arrivedHit) return await endBlocked(arrivedHit, turn, d.currentUrl!(target), digestSummary, action);
      const landed = await arrived(turn, digestSummary, action);
      if (landed) return landed;

      lastError = undefined;
      await persist(turn);
      onProgress({
        runId,
        turn,
        action,
        digestSummary,
        ...consentNotice, ...(gated.site ? { site: gated.site } : {}),
        ...(isFinalTurn ? { stuckReason: 'cap' as const } : {}),
        ...modelField,
          stats: d.lastCallStats?.() ?? null,
        screenshot: await shoot(),
      });
    }

    return await finishStuck('cap');
  } finally {
    // A shared target is the person's own visible <webview>: destroy must never be called for it at all.
    focusEnded = true;
    // Only a run whose last action was `done` finished; the server checks this against the turns it saw.
    endFundedRun(runId, history.at(-1)?.type === 'done');
    stopFollowing?.();
    if (phone && !phone.isDestroyed()) d.emitFocus?.({ webContentsId: phone.id, label: null });
    if (!opened.shared) d.destroy(target);
    // After the window is gone, so its page cannot write the consent back. Only the sites this run accepted on.
    if (consentSites.size > 0 && d.clearSiteData) {
      await d.clearSiteData([...consentSites]).catch((err: unknown) => {
        console.warn(`[act] could not clear the data of ${[...consentSites].join(', ')} after accepting its cookies:`, err);
      });
    }
    if (activeHistory === history) {
      activeHistory = null;
      activeSharedTargetId = null;
      activeOnProgress = null;
      activeRunId = null;
      activeDigestSummary = null;
    }
    if (currentRun === controller) currentRun = null;
  }
}

/** Aborts the in-flight run, if any. The loop notices on its next check and resolves 'stopped'. */
export function cancelRun(): void {
  currentRun?.abort();
}
