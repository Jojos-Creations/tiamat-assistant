/**
 * `electron . --act <url> --goal "<goal text>" [--out <file.json>] [--mode fast|accurate]` runs the acting loop to
 * completion against a real page and prints and saves the result. The actuation window and the live model call can
 * only be exercised inside real Electron with a real API key, so this is the way to check the loop without wiring it
 * into the UI; it writes the per-turn JSON log a manual evidence run attaches.
 */
import { writeFileSync } from 'node:fs';
import type { DevEntry } from '../host-types.js';
import { describeSiteForLog, siteAsksOf } from './electron/act-probe-log.js';
import type { RunProgress } from './electron/act-run-types.js';
import type { startRun } from './electron/act-service.js';
import type { onWallEvent, WallEvent } from './electron/actuate-walls.js';
import { isRunMode, type RunMode } from '../act/run-modes.js';
import type { AgentAction } from '../act/types.js';

/** The flag that selects the probe on the command line. */
export const ACT_PROBE_FLAG = '--act';

const USAGE = 'usage: electron . --act <url> --goal "<goal text>" [--out <file.json>] [--mode fast|accurate]';

/** What the probe runs against; tests replace the run and the file write. */
export interface ActProbeDeps {
  startRun: typeof startRun;
  onWallEvent: typeof onWallEvent;
  writeFile: (path: string, text: string) => void;
  log: (line: string) => void;
}

// Loaded when the probe runs, because the acting loop reaches into Electron, which only resolves inside the app.
async function liveDeps(): Promise<ActProbeDeps> {
  const [service, walls] = await Promise.all([import('./electron/act-service.js'), import('./electron/actuate-walls.js')]);
  return { startRun: service.startRun, onWallEvent: walls.onWallEvent, writeFile: (path, text) => writeFileSync(path, text), log: (line) => console.log(line) };
}

function describeActionForLog(a: AgentAction): string {
  const parts: string[] = [a.type];
  if (a.ref) parts.push(`ref=${a.ref}`);
  if (a.value !== undefined) parts.push(`value=${JSON.stringify(a.value)}`);
  return parts.join(' ');
}

function describeWallEventForLog(e: WallEvent): string {
  switch (e.type) {
    case 'wall-detected':
      return `WALL DETECTED (${e.kind}): ${e.reason} — hand-off window shown at ${e.url}`;
    case 'wall-resumed':
      return `WALL CLEARED (${e.kind}) — resuming at ${e.url}`;
    case 'wall-timeout':
      return `WALL HAND-OFF TIMED OUT (${e.kind}) waiting at ${e.url}`;
  }
}

function flagValue(argv: readonly string[], name: string): string | undefined {
  const at = argv.indexOf(`--${name}`);
  if (at < 0) return undefined;
  const next = argv[at + 1];
  // A bare flag must not swallow the following flag as its own value.
  return next && !next.startsWith('--') ? next : undefined;
}

/** Runs one acting run from the command line and resolves with the process exit code: 0 when the run finished, else 1. */
export async function runActProbe(argv: readonly string[], deps?: ActProbeDeps): Promise<number> {
  const url = argv[argv.indexOf(ACT_PROBE_FLAG) + 1];
  const goal = flagValue(argv, 'goal');
  if (!url || !goal) {
    console.error(USAGE);
    return 1;
  }
  const live = deps ?? (await liveDeps());
  const mode = flagValue(argv, 'mode');
  const runMode: RunMode | undefined = isRunMode(mode) ? mode : undefined;
  const outPath = flagValue(argv, 'out') ?? 'act-log.json';

  const turns: RunProgress[] = [];
  const wallEvents: WallEvent[] = [];
  live.log(`[act] goal: ${goal}`);
  live.log(`[act] starting at: ${url}`);

  // A wall event arrives on its own channel, since it can fire mid-navigate before that turn's progress call; one
  // ordered log gives a manual evidence run a single JSON artifact.
  const offWall = live.onWallEvent((event) => {
    wallEvents.push(event);
    live.log(`[act] ${describeWallEventForLog(event)}`);
  });

  try {
    const result = await live.startRun(goal, url, (progress) => {
      turns.push(progress);
      const bits = [`turn ${progress.turn}`];
      if (progress.action) bits.push(describeActionForLog(progress.action));
      if (progress.rejected) bits.push(`REJECTED: ${progress.reason}`);
      if (progress.error) bits.push(`ERROR: ${progress.error}`);
      const asked = describeSiteForLog(progress.site);
      if (asked) bits.push(asked);
      live.log(`[act] ${bits.join(' ')}`);
    }, undefined, undefined, { mode: runMode });

    live.log(`[act] result: ${result}`);
    live.writeFile(outPath, JSON.stringify({ goal, url, result, turns, wallEvents, siteAsks: siteAsksOf(turns) }, null, 2));
    live.log(`[act] wrote ${turns.length} turn(s) and ${wallEvents.length} wall event(s) to ${outPath}`);
    return result === 'done' ? 0 : 1;
  } finally {
    offWall();
  }
}

/** The probe as a dev entry the add-on offers. */
export const actProbeEntry: DevEntry = { flag: ACT_PROBE_FLAG, run: (argv) => runActProbe(argv) };
