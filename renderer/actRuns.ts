import { useSyncExternalStore } from 'react';
import { bridge } from './assistantBridge.js';
import type { RunProgress, RunResult } from './actTypes.js';
import type { WallEvent } from './assistantTypes.js';
import { summarizeRun } from '../act/outcome.js';
import { recentRunsBefore } from './recentRuns.js';
import { DEFAULT_RUN_CHOICES, toRunOptions, type RunChoices } from './runChoices.js';

/** A page kept for a run's digest, by the model's pin action or the person's Pin button. */
export interface RunPin {
  url: string;
  title: string;
  /** What the page holds for the goal, in the model's words; the person's own pins have none. */
  note?: string;
  by: 'assistant' | 'you';
  /** The run's picture of the page when it was pinned. */
  screenshot?: string;
}

/** One goal the acting loop worked on: what a web panel's status bar and the Assistant's transcript both show. */
export interface ActRun {
  id: number;
  /** Unique across app launches, unlike `id`, so a digest panel restored after a restart never shows another run's pictures. */
  uid: string;
  /** The web panel whose page the run acts on. */
  panelId: string;
  goal: string;
  startUrl: string;
  receipt: RunProgress[];
  phase: RunResult | 'browsing';
  wall: WallEvent | null;
  /** The last wall the run met, kept after it clears, for the outcome it reports. */
  lastWall: WallEvent['kind'] | null;
  /** The step mode the run started with, and whether it finishes a stuck run on Sonnet. */
  mode: 'fast' | 'accurate'; rescue?: boolean;
  pins: readonly RunPin[];
  /** The Assistant asked for each pinned page to open in its own workspace when the run ends. */
  spread?: boolean;
  /** Money mode: the run may see passwords and card numbers, until it ends or the person turns that off. */
  money?: boolean;
}

let runs: readonly ActRun[] = [];
// The main process runs one goal at a time and aborts the last on a new start, so its events belong to the newest run.
let currentId = 0;
/** Goals handed to a web panel that it has not started yet, by panel id, with the choices made for that run. */
export interface GoalRequest {
  goal: string;
  choices: RunChoices;
}
let requests: Readonly<Record<string, GoalRequest>> = {};
const listeners = new Set<() => void>();

function emit(): void {
  for (const l of [...listeners]) l();
}

function subscribe(l: () => void): () => void {
  listeners.add(l);
  return () => listeners.delete(l);
}

function update(id: number, change: (run: ActRun) => ActRun): void {
  runs = runs.map((r) => (r.id === id ? change(r) : r));
  emit();
}

/** What a run that threw says for itself: Electron wraps a main-process error as "Error invoking remote method 'x': Error: message". */
export function runFailureMessage(err: unknown): string {
  const raw = err instanceof Error ? err.message : typeof err === 'string' ? err : '';
  const message = raw.replace(/^Error invoking remote method '[^']*':\s*(Error:\s*)?/, '').trim();
  return message || 'the run failed before it could report why';
}

/** The receipt row for a run that was rejected rather than finished (a page that never answered, a failed load), so the status line can say why. */
function failedRunEntry(url: string, err: unknown): RunProgress {
  return { turn: 0, digestSummary: { url, title: '', elementCount: 0 }, error: runFailureMessage(err) };
}

/** Runs `goal` against the web panel `panelId`, whose webview is `webContentsId`, starting at `url`; `openPages` are the webviews of the other pages in its workspace, listed to the model by title and site, and `readPages` the ones of them the person ticked, which it may read. */
export function startRun(
  panelId: string,
  goal: string,
  url: string,
  webContentsId: number,
  choices: RunChoices = DEFAULT_RUN_CHOICES,
  openPages: readonly number[] = [], readPages: readonly number[] = [],
): void {
  let b: ReturnType<typeof bridge>;
  try {
    b = bridge();
  } catch {
    return;
  }
  const id = ++currentId;
  const uid = typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${id}`;
  const options = toRunOptions(choices);
  const recentRuns = recentRunsBefore(runs);
  runs = [...runs, { id, uid, panelId, goal, startUrl: url, receipt: [], phase: 'browsing', wall: null, lastWall: null, mode: options.mode, pins: [], ...(options.rescue ? { rescue: true } : {}), ...(options.allowSecrets ? { money: true } : {}) }];
  emit();
  const unsubscribe = b.act.onProgress((p) => {
    if (currentId === id) update(id, (r) => ({ ...r, receipt: [...r.receipt, p], pins: withModelPin(r.pins, p), ...(p.action?.type === 'spread' && !p.rejected && !p.error ? { spread: true } : {}) }));
  });
  const unsubscribeWall = b.act.onWall((w) => {
    if (currentId === id) update(id, (r) => ({ ...r, wall: w, lastWall: w.kind }));
  });
  b.act
    .start(goal, url, webContentsId, { ...options, ...(openPages.length ? { openPages: [...openPages] } : {}), ...(readPages.length ? { readPages: [...readPages] } : {}), ...(recentRuns.length ? { recentRuns } : {}) })
    .then((result) => update(id, (r) => ({ ...r, phase: result })))
    .catch((err: unknown) => update(id, (r) => ({ ...r, phase: 'stuck', receipt: [...r.receipt, failedRunEntry(url, err)] })))
    .finally(() => {
      unsubscribe();
      unsubscribeWall();
      update(id, (r) => ({ ...r, wall: null }));
      const done = runs.find((r) => r.id === id);
      if (done) reportOutcome(b, done);
    });
}

/** Money mode's Turn off: the run goes on with passwords and card numbers hidden from its next step. */
export function endMoneyMode(id: number): void {
  update(id, (r) => ({ ...r, money: false }));
  try {
    void bridge().act.withholdSecrets?.();
  } catch {
    // No bridge, no run to tell.
  }
}

/** Counts a finished run on the allowance server: kinds and counts only, never the goal, the pages or their text. */
function reportOutcome(b: ReturnType<typeof bridge>, run: ActRun): void {
  if (run.phase === 'browsing' || !b.allowance?.outcome) return;
  const summary = summarizeRun({ result: run.phase, turns: run.receipt, mode: run.mode, wall: run.lastWall ?? 'none' });
  b.allowance.outcome(summary, run.startUrl).catch(() => {});
}

/** `pins` with the page an accepted pin action kept; a refused pin (none left, already pinned) adds nothing. */
function withModelPin(pins: readonly RunPin[], p: RunProgress): readonly RunPin[] {
  if (p.action?.type !== 'pin' || p.rejected || p.error) return pins;
  const { url, title } = p.digestSummary;
  if (pins.some((pin) => pin.url === url)) return pins;
  return [...pins, { url, title, by: 'assistant', ...(p.action.value ? { note: p.action.value } : {}), ...(p.screenshot ? { screenshot: p.screenshot } : {}) }];
}

/** Whether `run` has pinned `url`. */
export function isPinned(run: ActRun | undefined, url: string | null): boolean {
  return Boolean(run && url && run.pins.some((pin) => pin.url === url));
}

/** The person's Pin button: pins the page panel `panelId`'s run is on, or unpins it if it is already pinned. Only while that run is in flight. */
export function togglePin(panelId: string, page: { url: string; title: string }): void {
  let run: ActRun | undefined;
  for (let i = runs.length - 1; i >= 0 && !run; i--) if (runs[i]!.panelId === panelId) run = runs[i];
  if (!run || run.phase !== 'browsing') return;
  if (isPinned(run, page.url)) {
    update(run.id, (r) => ({ ...r, pins: r.pins.filter((pin) => pin.url !== page.url) }));
    return;
  }
  const screenshot = [...run.receipt].reverse().find((p) => p.screenshot && p.digestSummary.url === page.url)?.screenshot;
  update(run.id, (r) => ({ ...r, pins: [...r.pins, { url: page.url, title: page.title, by: 'you', ...(screenshot ? { screenshot } : {}) }] }));
}

export function cancelRun(): void {
  try {
    void bridge().act.cancel().catch(() => {});
  } catch {
    // No desktop bridge, so nothing is running.
  }
}

/** Asks the web panel `panelId` to run `goal` from wherever its page is; the panel starts it once its webview is ready. */
export function requestGoal(panelId: string, goal: string, choices: RunChoices = DEFAULT_RUN_CHOICES): void {
  requests = { ...requests, [panelId]: { goal, choices } };
  emit();
}

/** Removes and returns the request waiting for `panelId`, if any. */
export function takeRequest(panelId: string): GoalRequest | null {
  const request = requests[panelId];
  if (request === undefined) return null;
  const { [panelId]: _taken, ...rest } = requests;
  requests = rest;
  emit();
  return request;
}

export function useActRuns(): readonly ActRun[] {
  return useSyncExternalStore(subscribe, () => runs, () => runs);
}

export function useLatestRun(panelId: string): ActRun | undefined {
  return useSyncExternalStore(
    subscribe,
    () => {
      for (let i = runs.length - 1; i >= 0; i--) if (runs[i]!.panelId === panelId) return runs[i];
      return undefined;
    },
    () => undefined,
  );
}

/** The run whose uid is `uid`, if it ran since the app started. */
export function useRunByUid(uid: string | undefined): ActRun | undefined {
  return useSyncExternalStore(subscribe, () => (uid ? runs.find((r) => r.uid === uid) : undefined), () => undefined);
}

export function usePendingGoal(panelId: string): GoalRequest | null {
  return useSyncExternalStore(subscribe, () => requests[panelId] ?? null, () => null);
}

/** Clears every run and request, so one test's runs do not show in the next. */
export function resetActRunsForTests(): void {
  runs = [];
  requests = {};
  emit();
}
