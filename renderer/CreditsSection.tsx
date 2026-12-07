/**
 * Credits inside Free adventures: the signed-in account's balance shown as money (a credit is one cent), its monthly
 * plan, and buttons that open the checkout in the system browser. Prices live in the checkout, not in the app, so
 * changing them needs no app update.
 */

import * as React from 'react';
import { useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import type { AllowanceStatus } from './assistantTypes.js';
import { bridge } from './assistantBridge.js';
import { buyingOpen } from './buyingOpen.js';
export { buyingOpen } from './buyingOpen.js';
import { DailyLimit } from './DailyLimit.js';
import { dollars, PlanLevels } from './PlanLevels.js';
import { useBuyProblem } from './buyProblem.js';

/** "1,234 credits ($12.34)": the balance in credits and in the money it is worth. */
export function creditsLabel(credits: number): string {
  const dollars = (credits / 100).toLocaleString('en-US', { style: 'currency', currency: 'USD' });
  return `${credits.toLocaleString('en-US')} ${credits === 1 ? 'credit' : 'credits'} (${dollars})`;
}

const day = (iso: string) => new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });

export function creditsMessage(s: AllowanceStatus): string {
  const base = (s.credits ?? 0) > 0 ? `You have ${creditsLabel(s.credits ?? 0)}.` : 'You have no credits.';
  const b = s.bonusCredits ?? 0;
  const bonus = b > 0 ? ` ${b.toLocaleString('en-US')} of them ${b === 1 ? 'is a free bonus credit' : 'are free bonus credits'}, used first, with no cash value.` : '';
  const level = s.planLevel ? ` ${dollars(s.planLevel)}` : '';
  const plan = !s.planRenews ? '' : ` Your${level} monthly plan ${s.planCanceled ? 'ends' : 'renews'} ${day(s.planRenews)}.`;
  const haiku = s.haikuUntil ? ` You have unlimited Haiku until ${day(s.haikuUntil)}.` : '';
  return `${base}${bonus}${plan}${haiku} Credits run the Assistant on the model you pick in Settings, and they never expire.`;
}

export interface CreditsSectionProps {
  status: AllowanceStatus;
  run(action: () => Promise<AllowanceStatus | void> | undefined, after: string): Promise<boolean>;
  busy: boolean;
}

export function CreditsSection({ status, run, busy }: CreditsSectionProps) {
  const [packs, setPacks] = useState(1);
  const { buy, notice } = useBuyProblem(run);
  const allowance = bridge().allowance;
  if (!status.signedIn || !buyingOpen(status) || !allowance?.buy) return null;
  const opened = 'The checkout opened in your browser. Your credits show here a minute after you pay.';
  return (
    <Box data-credits-section="" sx={{ mb: 1.5 }}>
      <Box sx={{ fontSize: 13, fontWeight: 'bold', mb: 0.5 }}>Credits</Box>
      <Box data-credits-status="" sx={{ fontSize: 12, mb: 1 }}>
        {creditsMessage(status)}
      </Box>
      <Box sx={{ display: 'flex', justifyContent: 'flex-end', alignItems: 'center', gap: 1, flexWrap: 'wrap' }}>
        <Button size="small" disabled={busy} onClick={() => void run(() => allowance.status(), 'Balance checked.')}>
          Check balance
        </Button>
        <Box
          component="select"
          aria-label="Number of credit packs"
          value={packs}
          disabled={busy}
          onChange={(e: React.ChangeEvent<HTMLSelectElement>) => setPacks(Number(e.target.value))}
          sx={{ font: 'inherit', fontSize: 12, p: 0.5, borderRadius: 1, bgcolor: 'background.default', color: 'inherit' }}
        >
          {[1, 2, 3, 4].map((n) => <option key={n} value={n}>{n} {n === 1 ? 'pack' : 'packs'}</option>)}
        </Box>
        <Button size="small" variant="outlined" disabled={busy} onClick={() => void buy(() => allowance.buy?.('pack', packs), opened)}>
          Buy credits
        </Button>
      </Box>
      {notice}
      <PlanLevels status={status} run={run} busy={busy} />
      <DailyLimit status={status} run={run} busy={busy} />
    </Box>
  );
}
