/** The monthly plan's levels as the app reads them from the allowance server's account answer. No Electron import. */

/** One monthly plan level: its checkout item and the credits (one cent of price each) it pays every month. */
export interface PlanLevel {
  item: `plan-${number}`;
  credits: number;
}

export const isPlanLevel = (item: unknown): item is `plan-${number}` => typeof item === 'string' && /^plan-\d{1,4}$/.test(item);

const whole = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.floor(v) : 0);

/** `planLevel` (the running level, absent on Lite by card) and `planLevels` (on sale, in the server's order); junk is dropped. */
export function planLevelsOf(json: Record<string, unknown>): { planLevel?: number; planLevels?: PlanLevel[] } {
  const level = whole((json.plan as { level?: unknown } | undefined)?.level);
  const levels = (Array.isArray(json.planLevels) ? (json.planLevels as { item?: unknown; credits?: unknown }[]) : [])
    .filter((l) => isPlanLevel(l?.item) && whole(l.credits) > 0)
    .map((l) => ({ item: l.item as PlanLevel['item'], credits: whole(l.credits) }));
  return { ...(level > 0 ? { planLevel: level } : {}), ...(levels.length > 0 ? { planLevels: levels } : {}) };
}
