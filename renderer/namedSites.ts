/** The sites a task may use without asking, as the person sees them before it starts: where it starts and what the goal names. */
import { useSyncExternalStore } from 'react';
import { goalSites, siteOf } from '../act/site-boundary.js';
import { guests, listeners } from 'tiamat-renderer-host';

/** The run's own granularity (addons/assistant/act/address-provenance.ts); a test holds the two together, since that module cannot be imported here. */
export const RUN_GRANULARITY = 'registrable' as const;

/** The start site first, then each site `goal` names, none twice. The run computes the same list, so what the person removes is what the run drops. */
export function namedSitesOf(startUrl: string | null, goal: string, guarded?: ReadonlySet<string>): string[] {
  const start = startUrl ? siteOf(startUrl, RUN_GRANULARITY, guarded) : null;
  return [...new Set([...(start ? [start] : []), ...goalSites(goal, RUN_GRANULARITY, guarded)])];
}

/** The address page `panelId` shows, kept current as it navigates; null when it has no webview yet. */
export function useGuestUrl(panelId: string | null): string | null {
  const subscribe = (l: () => void) => {
    listeners.add(l);
    return () => void listeners.delete(l);
  };
  return useSyncExternalStore(subscribe, () => (panelId ? (guests.get(panelId)?.url ?? null) : null), () => null);
}
