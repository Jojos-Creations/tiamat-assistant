import Avatar from '@mui/material/Avatar';
import Box from '@mui/material/Box';
import Chip from '@mui/material/Chip';
import { noteOf } from './namedSitesNote.js';

/** One chip per site with a letter for a mark, never a picture. The page the task starts on has no cross, since the task is on it already. */
export function SiteChips({ sites, start, onRemove }: { sites: readonly string[]; start: string | undefined; onRemove: (site: string) => void }) {
  return (
    <>
      <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.5, my: 0.5 }}>
        {sites.map((site) => (
          <Chip key={site} size="small" variant="outlined" label={site} data-named-site={site} avatar={<Avatar sx={{ fontWeight: 700 }}>{site.charAt(0).toUpperCase()}</Avatar>} {...(site === start ? {} : { onDelete: () => onRemove(site) })} sx={{ maxWidth: '100%' }} />
        ))}
      </Box>
      <Box data-named-sites-note="" sx={{ fontSize: 11, color: 'text.secondary' }}>{noteOf(start !== undefined && sites.includes(start), sites.filter((site) => site !== start).length)}</Box>
    </>
  );
}
