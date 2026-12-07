/**
 * Fast or Accurate: the person's choice of how long an adventure may keep trying. The first is the default.
 * The AI allowance backend (plan #90) enforces the same caps, so change them in both places.
 * On the Haiku bench (107 runs, 48 tasks) 95% of finished runs took 10 steps or fewer and none took more than 13.
 */
export const RUN_MODES = [
  { id: 'fast', label: 'Fast', maxTurns: 10, overallTimeoutMs: 60_000, note: 'Up to 10 steps or a minute.' },
  { id: 'accurate', label: 'Accurate', maxTurns: 25, overallTimeoutMs: 180_000, note: 'Up to 25 steps or 3 minutes, for lists, comparisons and other longer tasks.' },
] as const;

export type RunMode = (typeof RUN_MODES)[number]['id'];

export const DEFAULT_RUN_MODE: RunMode = RUN_MODES[0].id;

export function isRunMode(value: unknown): value is RunMode {
  return RUN_MODES.some((m) => m.id === value);
}

export function runModeLimits(mode: RunMode): { maxTurns: number; overallTimeoutMs: number } {
  const m = RUN_MODES.find((r) => r.id === mode) ?? RUN_MODES[0];
  return { maxTurns: m.maxTurns, overallTimeoutMs: m.overallTimeoutMs };
}
