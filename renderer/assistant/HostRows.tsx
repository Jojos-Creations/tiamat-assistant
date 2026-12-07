/** The two hosts of a move the exact-site guard stopped, each in full: where the run is, and where it wanted to go. */
import * as React from 'react';
import Box from '@mui/material/Box';
import { alpha } from '@mui/material/styles';
import { GUARD } from '../guardedStrings.js';

const rowSx = { display: 'flex', alignItems: 'baseline', gap: 1.5, px: 1.25, py: 0.75, borderRadius: 1.5, border: 1 } as const;
const labelSx = { fontSize: 11, fontWeight: 700, letterSpacing: 0.4, textTransform: 'uppercase', color: 'text.secondary', flex: 'none', width: 36 } as const;
const hostSx = { fontFamily: 'monospace', fontSize: 13, fontWeight: 700, wordBreak: 'break-all' } as const;

export function HostRows({ from, to }: { from: string; to: string }): React.JSX.Element {
  return (
    <Box data-assistant-pause-moves="" sx={{ display: 'flex', flexDirection: 'column', gap: 0.75 }}>
      <Box data-assistant-pause-from="" sx={{ ...rowSx, borderColor: 'divider', bgcolor: 'action.hover' }}>
        <Box component="span" sx={labelSx}>{GUARD.from}</Box>
        <Box component="span" sx={hostSx}>{from}</Box>
      </Box>
      <Box data-assistant-pause-to="" sx={{ ...rowSx, borderColor: 'warning.main', bgcolor: (theme) => alpha(theme.palette.warning.main, 0.12) }}>
        <Box component="span" sx={labelSx}>{GUARD.to}</Box>
        <Box component="span" sx={hostSx}>{to}</Box>
      </Box>
    </Box>
  );
}
