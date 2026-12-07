/** The sites the person took off the run's named sites in the composer, as strings the run can compare with its site keys. */
export const MAX_REMOVED_SITES = 20;

export function removedSitesOf(options: unknown): string[] {
  const listed = typeof options === 'object' && options !== null ? (options as { removedSites?: unknown }).removedSites : undefined;
  return (Array.isArray(listed) ? listed : []).filter((site): site is string => typeof site === 'string' && site.length > 0 && site.length <= 253).slice(0, MAX_REMOVED_SITES);
}
