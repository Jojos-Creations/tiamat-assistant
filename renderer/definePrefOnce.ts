import { allPrefs, definePref, type PrefDef, type PrefSpec } from 'tiamat-renderer-host';

/** Defines the preference, or returns the one already defined under its key: two copies of this code (built in and installed) load in one window, and a key may be defined once. */
export function definePrefOnce<T>(spec: PrefSpec<T>): PrefDef<T> {
  return (allPrefs().find((d) => d.key === spec.key) as PrefDef<T> | undefined) ?? definePref(spec);
}
