/**
 * Credits' daily limit: the most credits may pay in one UTC day, which the person picks from a short list or turns off.
 * The server keeps the limit and stops paid turns past it, so it holds on every device signed in to the account.
 */

import * as React from 'react';
import Box from '@mui/material/Box';
import type { AllowanceStatus } from './assistantTypes.js';
import { bridge } from './assistantBridge.js';
import type { CreditsSectionProps } from './CreditsSection.js';

/** The daily limits offered, in credits; 0 is none of the person's own. */
export const DAILY_LIMIT_CHOICES = [100, 300, 500, 1000, 2000, 0] as const;

const dollars = (credits: number) =>
  (credits / 100).toLocaleString('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: credits % 100 === 0 ? 0 : 2 });

/** A daily limit as the list shows it: "$3 a day", or "No daily limit". */
export const dailyLimitLabel = (credits: number) => (credits > 0 ? `${dollars(credits)} a day` : 'No daily limit');

/** What credits paid today against the daily limit, or null when the server did not say. */
export function dailyLimitMessage(s: AllowanceStatus): string | null {
  if (s.dailyLimitCredits === undefined) return null;
  const spent = dollars(s.spentTodayCredits ?? 0);
  return s.dailyLimitCredits > 0
    ? `Spent today: ${spent} of ${dollars(s.dailyLimitCredits)}. Past it, credits stop paying until midnight UTC, so a dear model can't empty your credits in one sitting.`
    : `Spent today: ${spent}. You have no daily limit, so a dear model like Opus can spend a whole pack in an afternoon.`;
}

/** The list with the person's current limit in it, lowest first and "none" last. */
const choices = (current: number) => [...new Set([current, ...DAILY_LIMIT_CHOICES])].sort((a, b) => (a === 0 ? 1 : b === 0 ? -1 : a - b));

export function DailyLimit({ status, run, busy }: CreditsSectionProps) {
  const allowance = bridge().allowance;
  const current = status.dailyLimitCredits;
  if (!allowance?.setDailyLimit || current === undefined) return null;
  const change = (e: React.ChangeEvent<HTMLSelectElement>) => {
    const next = Number(e.target.value);
    void run(() => allowance.setDailyLimit?.(next), next > 0 ? `Daily limit set to ${dailyLimitLabel(next)}.` : 'Daily limit turned off.');
  };
  return (
    <Box data-daily-limit="" sx={{ mt: 1 }}>
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, fontSize: 12 }}>
        <Box component="label" htmlFor="credits-daily-limit">
          Daily limit
        </Box>
        <Box
          component="select"
          id="credits-daily-limit"
          value={current}
          disabled={busy}
          onChange={change}
          sx={{ font: 'inherit', fontSize: 12, p: 0.5, borderRadius: 1, bgcolor: 'background.default', color: 'inherit' }}
        >
          {choices(current).map((c) => (
            <option key={c} value={c}>
              {dailyLimitLabel(c)}
            </option>
          ))}
        </Box>
      </Box>
      <Box data-daily-limit-status="" sx={{ fontSize: 12, color: 'text.secondary', mt: 0.5 }}>
        {dailyLimitMessage(status)}
      </Box>
    </Box>
  );
}
