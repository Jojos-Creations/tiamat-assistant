import Box from '@mui/material/Box';
import { useDraft } from './assistant/composerDraft.js';
import { useGuardedSites } from './guardedSites.js';
import { namedSitesOf, useGuestUrl } from './namedSites.js';
import { SiteChips } from './SiteChips.js';

/**
 * The sites this task can use without asking: the one it starts on and every site the goal names, each named site with a cross,
 * so a goal that names a site the person did not mean is seen and can be taken off before the task starts. It shows once the goal names a site.
 */
export function NamedSitesBox({ assistantId, page, removed, onChange }: { assistantId: string; page: string | null; removed: readonly string[]; onChange: (next: string[]) => void }) {
  const [goal] = useDraft(assistantId);
  const guest = useGuestUrl(page);
  const { list } = useGuardedSites();
  const guarded = new Set(list);
  const sites = namedSitesOf(guest, goal, guarded).filter((site) => !removed.includes(site));
  if (sites.length === 0 || (namedSitesOf(null, goal, guarded).length === 0 && removed.length === 0)) return null;
  return (
    <Box data-named-sites="" sx={{ mx: 1.5, mb: 1, p: 1.25, border: 1, borderColor: 'divider', borderRadius: 2 }}>
      <Box sx={{ fontSize: 13, fontWeight: 700 }}>Sites this task can use without asking</Box>
      <SiteChips sites={sites} start={namedSitesOf(guest, '', guarded)[0]} onRemove={(site) => onChange([...removed, site])} />
    </Box>
  );
}
