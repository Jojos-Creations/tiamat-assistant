/**
 * Lite by card, inside Free adventures: unlimited Haiku with ads off, billed every 3 months or every year through the
 * checkout. Shown only for what the server sells now, and not while a plan is already live.
 */

import * as React from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import type { AllowanceStatus } from './assistantTypes.js';
import { bridge } from './assistantBridge.js';
import { useBuyProblem } from './buyProblem.js';

const CHOICES = [
  { item: 'lite-quarter', label: 'Every 3 months' },
  { item: 'lite-year', label: 'Every year' },
] as const;

/** The Lite billing choices on sale for this account now; none while a plan is live, since one plan runs at a time. */
export function liteCardChoices(s: AllowanceStatus): (typeof CHOICES)[number][] {
  if (!s.signedIn || s.planRenews) return [];
  return CHOICES.filter((c) => s.sells?.includes(c.item));
}

export function LiteByCard({ status, run, busy }: { status: AllowanceStatus; run(action: () => Promise<AllowanceStatus | void> | undefined, after: string): Promise<boolean>; busy: boolean }) {
  const { buy: checkout, notice } = useBuyProblem(run);
  const choices = liteCardChoices(status);
  const buy = bridge().allowance?.buy;
  if (choices.length === 0 || !buy) return null;
  return (
    <Box data-lite-card="" sx={{ mb: 1.5 }}>
      <Box sx={{ fontSize: 13, fontWeight: 'bold', mb: 0.5 }}>Lite by card</Box>
      <Box sx={{ fontSize: 12, mb: 1 }}>Unlimited Haiku with no ads. The checkout shows the price, and it renews until you cancel.</Box>
      <Box sx={{ display: 'flex', justifyContent: 'flex-end', gap: 1, flexWrap: 'wrap' }}>
        {choices.map((c) => <Button key={c.item} size="small" variant="outlined" disabled={busy} onClick={() => void checkout(() => buy(c.item, 1), 'The checkout opened in your browser.')}>{c.label}</Button>)}
      </Box>
      {notice}
    </Box>
  );
}
