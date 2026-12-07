/**
 * The person's guarded sites: registrable domains the Assistant is kept to host by host. Held in memory for the runs,
 * saved through a store the Assistant add-on installs (one file in this profile's data folder, never synced). Empty
 * until a store is installed, so a run with no add-on guards nothing.
 */
import { addGuarded, guardKeyOf, MAX_GUARDED, NO_GUARD, parseGuarded, removeGuarded } from '../../act/site-guard.js';

export interface GuardedStore {
  load(): unknown;
  save(list: string[]): void;
}

let store: GuardedStore | null = null;
let list: string[] = [];
let override: ReadonlySet<string> | null = null;

/** Loads the saved list and keeps `next` for every later change. */
export function installGuardedStore(next: GuardedStore): void {
  store = next;
  list = parseGuarded(next.load());
}

/** What the run reads at its start: the saved list, or the bench's own while it is set. A snapshot, so a change mid-run never splits a run's rule. */
export const currentGuarded = (): ReadonlySet<string> => override ?? (list.length ? new Set(list) : NO_GUARD);

/** The bench's list in place of the saved one; null puts the saved one back. */
export function overrideGuarded(domains: ReadonlySet<string> | null): void {
  override = domains;
}

export const guardedSites = {
  list: (): string[] => [...list],
  /** Adds the site `input` names; throws when it names none or the list is full, so the person is told. */
  add(input: unknown): string[] {
    if (typeof input !== 'string' || guardKeyOf(input) === null) throw new Error('That is not a site the Assistant can guard. Try a name like github.com.');
    const r = addGuarded(list, input);
    if (r.added === null && !list.includes(guardKeyOf(input)!)) throw new Error(`The list holds ${MAX_GUARDED} sites already.`);
    if (r.added !== null) {
      store?.save(r.list);
      list = r.list;
    }
    return [...list];
  },
  remove(input: unknown): string[] {
    const next = removeGuarded(list, input);
    if (next.length !== list.length) {
      store?.save(next);
      list = next;
    }
    return [...list];
  },
  /** Forgets the list, as removing the Assistant does. */
  clear(): void {
    list = [];
    store?.save([]);
  },
};
