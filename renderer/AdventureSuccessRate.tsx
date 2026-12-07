/**
 * The Assistant's success rate over the last week, from every adventure's anonymous outcome, so testers can watch their
 * outcomes move it. Hidden until the server has enough adventures to show, and in a bridge without it.
 */

import { useEffect, useState } from 'react';
import Box from '@mui/material/Box';
import { bridge } from './assistantBridge.js';

export function successRateMessage(r: { rate: number; adventures: number; days: number }): string {
  const percent = Math.round(r.rate * 100);
  const span = r.days === 7 ? 'this week' : `in the last ${r.days} days`;
  return `Adventures finished what they were asked ${percent}% of the time ${span} (${r.adventures.toLocaleString('en-US')} adventures). Each adventure's anonymous outcome helps raise it.`;
}

export function AdventureSuccessRate() {
  const [message, setMessage] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    try {
      bridge()
        .allowance?.successRate?.()
        .then((r) => {
          if (!cancelled && r) setMessage(successRateMessage(r));
        })
        .catch(() => {});
    } catch {} // No desktop bridge: nothing to show.
    return () => {
      cancelled = true;
    };
  }, []);
  if (!message) return null;
  return (
    <Box data-adventure-success-rate="" sx={{ fontSize: 12, mb: 1 }}>
      {message}
    </Box>
  );
}
