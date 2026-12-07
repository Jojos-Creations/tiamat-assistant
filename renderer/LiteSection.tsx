/**
 * Lite inside Free adventures: a month of unlimited Haiku bought from the account's bought credits, which costs no
 * checkout fee, and a switch that renews it each month while those credits cover it. Shown only when the server sells
 * Lite for credits, with its price, so changing the price needs no app update.
 */

import * as React from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import type { AllowanceStatus } from './assistantTypes.js';
import { bridge } from './assistantBridge.js';
import { buyingOpen, creditsLabel } from './CreditsSection.js';
import { useBuyProblem } from './buyProblem.js';

export interface LiteSectionProps {
  status: AllowanceStatus;
  run(action: () => Promise<AllowanceStatus | void> | undefined, after: string): Promise<boolean>;
  busy: boolean;
}

/** What Lite costs and does, in one or two sentences. */
export function liteMessage(s: AllowanceStatus): string {
  const price = `Unlimited Haiku for a month costs ${creditsLabel(s.liteMonthCredits ?? 0)} of bought credits; bonus credits can't pay for it.`;
  return s.liteAutoRenew ? `${price} It renews each month while your bought credits cover it.` : price;
}

export function LiteSection({ status, run, busy }: LiteSectionProps) {
  const { buy, notice } = useBuyProblem(run);
  const allowance = bridge().allowance;
  if (!status.signedIn || !buyingOpen(status) || !status.liteMonthCredits || !allowance?.buy) return null;
  // Buying changes the balance, so the status is read again after, the way Check balance does.
  const act = (item: 'lite' | 'lite-renew-on' | 'lite-renew-off', after: string) =>
    buy(async () => {
      await allowance.buy?.(item, 1);
      return allowance.status();
    }, after, 'That did not go through. Try again in a minute.');
  return (
    <Box data-lite-section="" sx={{ mb: 1.5 }}>
      <Box sx={{ fontSize: 13, fontWeight: 'bold', mb: 0.5 }}>Lite</Box>
      <Box data-lite-status="" sx={{ fontSize: 12, mb: 1 }}>
        {liteMessage(status)}
      </Box>
      <Box sx={{ display: 'flex', justifyContent: 'flex-end', alignItems: 'center', gap: 1, flexWrap: 'wrap' }}>
        <Box component="label" sx={{ fontSize: 12, display: 'flex', alignItems: 'center', gap: 0.5 }}>
          <input
            type="checkbox"
            checked={status.liteAutoRenew === true}
            disabled={busy}
            onChange={(e: React.ChangeEvent<HTMLInputElement>) => void act(e.target.checked ? 'lite-renew-on' : 'lite-renew-off', e.target.checked ? 'Lite will renew each month.' : 'Lite will not renew.')}
          />
          Renew each month
        </Box>
        <Button size="small" variant="outlined" disabled={busy || (status.credits ?? 0) - (status.bonusCredits ?? 0) < status.liteMonthCredits} onClick={() => void act('lite', 'A month of Lite was added.')}>Buy a month</Button>
      </Box>
      {notice}
    </Box>
  );
}
