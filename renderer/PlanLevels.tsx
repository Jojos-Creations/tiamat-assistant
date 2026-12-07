/**
 * The monthly plan's levels inside Credits: pick one to start the plan in the checkout, or, while a level runs, move to
 * another. Moving up is charged now for the rest of the month; moving down starts at the next renewal. Hidden on Lite
 * by card, which is a plan with no level.
 */

import * as React from 'react';
import { useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import type { AllowanceStatus } from './assistantTypes.js';
import { bridge } from './assistantBridge.js';
import { useBuyProblem } from './buyProblem.js';

export const dollars = (credits: number) => (credits / 100).toLocaleString('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: credits % 100 === 0 ? 0 : 2 });

/** "$25 a month (2,500 credits)". */
export const levelLabel = (credits: number) => `${dollars(credits)} a month (${credits.toLocaleString('en-US')} credits)`;

/** The levels to offer: none while Lite by card runs, since it is the plan then and has no level to move from. */
export function planChoices(s: AllowanceStatus): NonNullable<AllowanceStatus['planLevels']> {
  if (!s.signedIn || (s.planRenews && !s.planLevel) || s.planCanceled) return [];
  return s.planLevels ?? [];
}

export function PlanLevels({ status, run, busy }: { status: AllowanceStatus; run(action: () => Promise<AllowanceStatus | void> | undefined, after: string): Promise<boolean>; busy: boolean }) {
  const levels = planChoices(status);
  const current = status.planLevel;
  const [picked, setPicked] = useState<string>(levels.find((l) => l.credits === current)?.item ?? levels[0]?.item ?? '');
  const { buy: checkout, notice } = useBuyProblem(run);
  const buy = bridge().allowance?.buy;
  const item = levels.find((l) => l.item === picked) ?? levels[0];
  if (!item || !buy) return null;
  const on = current !== undefined;
  const after = on
    ? item.credits > current
      ? 'Your plan moved up. The extra credits show here in a minute.'
      : 'Your plan moves down at your next renewal.'
    : 'The checkout opened in your browser. Your credits show here a minute after you pay.';
  return (
    <Box data-plan-levels="" sx={{ display: 'flex', justifyContent: 'flex-end', alignItems: 'center', gap: 1, flexWrap: 'wrap', mt: 1 }}>
      {on && <Box sx={{ fontSize: 12, flex: '1 1 100%', textAlign: 'right' }}>Moving up charges the difference now. Moving down starts at your next renewal.</Box>}
      <Box
        component="select"
        aria-label="Monthly plan level"
        value={item.item}
        disabled={busy}
        onChange={(e: React.ChangeEvent<HTMLSelectElement>) => setPicked(e.target.value)}
        sx={{ font: 'inherit', fontSize: 12, p: 0.5, borderRadius: 1, bgcolor: 'background.default', color: 'inherit' }}
      >
        {levels.map((l) => <option key={l.item} value={l.item}>{levelLabel(l.credits)}</option>)}
      </Box>
      <Button size="small" variant="contained" disabled={busy || item.credits === current} onClick={() => void checkout(() => buy(item.item, 1), after)}>{on ? 'Change plan' : 'Start the monthly plan'}</Button>
      {notice && <Box sx={{ flex: '1 1 100%' }}>{notice}</Box>}
    </Box>
  );
}
