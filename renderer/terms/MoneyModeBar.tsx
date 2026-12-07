/** Money mode's bar over the Assistant panel while a task may see passwords and card numbers, with its Turn off. */
import * as React from 'react';
import Box from '@mui/material/Box';
import ButtonBase from '@mui/material/ButtonBase';
import { MONEY_RED } from 'tiamat-renderer-host';

/** The red ring the panel wears while its task is in money mode. */
export const MONEY_RING_SX = { boxShadow: `0 0 0 3px ${MONEY_RED}, 0 0 26px rgba(229, 72, 77, 0.45)` } as const;

export function MoneyModeBar({ onTurnOff }: { onTurnOff: () => void }): React.JSX.Element {
  return (
    <Box data-money-mode="" role="status" sx={{ mx: 1.5, mt: 1.5, px: 1.25, py: 0.75, borderRadius: '8px', bgcolor: MONEY_RED, color: '#fff', fontSize: 12.5, fontWeight: 700, display: 'flex', alignItems: 'center', gap: 1 }}>
      <Box sx={{ flex: 1, minWidth: 0 }}>Money mode. The Assistant can read your passwords and cards.</Box>
      <ButtonBase data-money-mode-off="" onClick={onTurnOff} sx={{ flexShrink: 0, bgcolor: '#fff', color: MONEY_RED, borderRadius: '6px', px: 1, py: 0.25, fontSize: 12, fontWeight: 700, whiteSpace: 'nowrap' }}>
        Turn off
      </ButtonBase>
    </Box>
  );
}
