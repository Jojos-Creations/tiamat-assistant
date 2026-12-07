import Box from '@mui/material/Box';
import Checkbox from '@mui/material/Checkbox';
import FormControlLabel from '@mui/material/FormControlLabel';
import type { OtherPage } from 'tiamat-renderer-host';

/** The Assistant sees each other page's title and site name; a tick also lets it read the page's address and text. */
export function OtherPagesBox({ pages, ticked, hint, onChange }: { pages: readonly OtherPage[]; ticked: readonly string[]; hint: boolean; onChange: (next: string[]) => void }) {
  if (pages.length === 0) return null;
  const toggle = (id: string, on: boolean) => onChange(on ? [...ticked.filter((t) => t !== id), id] : ticked.filter((t) => t !== id));
  return (
    <Box data-other-pages="" sx={{ mx: 1.5, mb: 1, p: 1.25, border: 1, borderColor: 'divider', borderRadius: 2 }}>
      <Box sx={{ fontSize: 13, fontWeight: 700 }}>Your other pages in this space</Box>
      <Box sx={{ fontSize: 11, color: 'text.secondary', mb: 0.5 }}>I see their titles and site names. Tick a page to let me read its address and text too.</Box>
      {hint ? (
        <Box data-other-pages-hint="" role="note" sx={{ fontSize: 12, bgcolor: 'action.selected', borderRadius: 1, px: 1, py: 0.75, mb: 0.5 }}>
          Your task mentions your open pages. Tick the ones I may read.
        </Box>
      ) : null}
      {pages.map((page) => (
        <FormControlLabel
          key={page.panelId}
          sx={{ display: 'flex', alignItems: 'flex-start', mx: 0, '& .MuiCheckbox-root': { py: 0.25, pr: 1 } }}
          control={<Checkbox size="small" checked={ticked.includes(page.panelId)} onChange={(e) => toggle(page.panelId, e.target.checked)} slotProps={{ input: { 'aria-label': `Let the Assistant read ${page.title || page.site || 'this page'}` } }} />}
          label={
            <Box sx={{ fontSize: 12, minWidth: 0 }}>
              <Box sx={{ overflowWrap: 'anywhere' }}>{page.title || '(untitled)'}</Box>
              {page.site ? <Box sx={{ fontSize: 11, color: 'text.secondary' }}>{page.site}</Box> : null}
            </Box>
          }
        />
      ))}
    </Box>
  );
}
