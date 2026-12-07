import * as React from 'react';
import Box from '@mui/material/Box';
import type { RunProgress } from './actTypes.js';

export function formatReceiptAction(p: RunProgress): string {
  const a = p.action;
  if (!a) return p.notice ?? `Turn ${p.turn}`;
  if (a.type === 'done') return a.value ? `Done: ${a.value}` : 'Done';
  if (a.type === 'stuck') return 'Stuck';
  if (a.type === 'pin') return a.value ? `Pinned: ${a.value}` : 'Pinned';
  if (a.type === 'spread') return 'Each pinned page opens in its own space when the run ends';
  const label = a.ref ? `${a.type} #${a.ref}` : a.type;
  const formatted = a.value ? `${label} "${a.value}"` : label;
  // The person's own clicks on the shared page reach the loop too; this is the one place they can see that it noticed.
  return a.actor === 'human' ? `You: ${formatted}` : formatted;
}

/** One acting run's turns, one row each, with the reason a rejected or failed turn gave. */
export function ActReceipt({ receipt }: { receipt: readonly RunProgress[] }) {
  if (receipt.length === 0) return null;
  return (
    <Box data-act-receipt="" sx={{ display: 'flex', flexDirection: 'column', gap: 0.5 }}>
      {receipt.map((p, i) => {
        const status: 'rejected' | 'error' | 'accepted' = p.rejected ? 'rejected' : p.error ? 'error' : 'accepted';
        const reasonText = status === 'rejected' ? p.reason : status === 'error' ? p.error : undefined;
        const isHuman = p.action?.actor === 'human';
        return (
          <Box
            // A receipt only grows, so a row's index is stable.
            key={i}
            data-receipt-turn=""
            data-receipt-status={status}
            data-receipt-actor={isHuman ? 'human' : 'model'}
            sx={{ fontSize: 11, alignSelf: 'flex-start', maxWidth: '85%', wordBreak: 'break-word' }}
          >
            <Box
              component="span"
              sx={{
                color: isHuman ? 'info.main' : status === 'rejected' ? 'error.main' : status === 'error' ? 'warning.main' : 'text.secondary',
                fontWeight: isHuman ? 600 : 400,
              }}
            >
              {formatReceiptAction(p)}
            </Box>
            {reasonText && (
              <Box component="span" data-receipt-reason="" sx={{ ml: 0.5, color: 'text.secondary' }}>
                — {reasonText}
              </Box>
            )}
          </Box>
        );
      })}
    </Box>
  );
}
