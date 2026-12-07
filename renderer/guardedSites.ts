/** The person's guarded sites as the app window holds them: one list shared by Settings and the switch under the task box. */
import { useEffect, useState } from 'react';
import type { WithGuarded } from './guardedBridge.js';
import { tryBridge } from './assistantBridge.js';

const guardApi = () => tryBridge((b) => (b as typeof b & WithGuarded).guardedSites);

let current: readonly string[] = [];
let loaded = false;
const listeners = new Set<() => void>();

const publish = (list: readonly string[]): void => {
  current = list;
  loaded = true;
  for (const l of listeners) l();
};

/** Asks the main process again; a bridge without the guard leaves the list empty. */
export function refreshGuarded(): void {
  const api = guardApi();
  api?.list().then((list) => publish(Array.isArray(list) ? list : []), () => {});
}

/** The guarded domains, `available` when the Assistant add-on answers, and the two ways to change the list. */
export function useGuardedSites(): { list: readonly string[]; available: boolean; add(site: string): Promise<void>; remove(site: string): Promise<void> } {
  const [, tick] = useState(0);
  useEffect(() => {
    const l = () => tick((n) => n + 1);
    listeners.add(l);
    if (!loaded) refreshGuarded();
    return () => void listeners.delete(l);
  }, []);
  const change = async (call: 'add' | 'remove', site: string): Promise<void> => {
    const api = guardApi();
    if (!api) throw new Error('The Assistant is not loaded.');
    publish(await api[call](site));
  };
  return { list: current, available: loaded, add: (s) => change('add', s), remove: (s) => change('remove', s) };
}

/** Forgets the list, so a test's fresh bridge is asked again. */
export function resetGuardedForTests(): void {
  current = [];
  loaded = false;
  listeners.clear();
}
