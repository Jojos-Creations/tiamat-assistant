import { guardKeyOf } from '../../act/site-guard.js';

/** The guarded domains for ACT_BENCH_GUARDED_SITES (comma separated), or undefined for the person's own list; an entry that is no site throws. */
export function benchGuarded(env: NodeJS.ProcessEnv, packaged: boolean): ReadonlySet<string> | undefined {
  const value = env['ACT_BENCH_GUARDED_SITES'];
  if (packaged || value === undefined || value === '') return undefined;
  return new Set(
    value.split(',').map((entry) => {
      const key = guardKeyOf(entry);
      if (key === null) throw new Error(`ACT_BENCH_GUARDED_SITES must list sites, got "${entry}"`);
      return key;
    }),
  );
}
