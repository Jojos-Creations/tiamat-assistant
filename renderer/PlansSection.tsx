/**
 * The account's plans in Free adventures: each under its own name with when it renews or ends, one press to stop it
 * renewing (and one to keep it), and a link to the account page. Cancelling takes the one press that buying took, and
 * is never hidden behind the buy sections' own conditions.
 */

import * as React from 'react';
import { useCallback, useEffect, useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import { bridge } from './assistantBridge.js';
import type { AccountPlan } from 'tiamat-renderer-host';
import { buyProblemText } from './buyProblem.js';

const day = (iso: string) => new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });

/** When the plan renews or ends, in one sentence. */
export function planMessage(p: AccountPlan): string {
  if (p.endsAt) return `Ends ${day(p.endsAt)}. You keep it until then and it will not renew.`;
  return p.renews ? `Renews ${day(p.renews)}.` : '';
}

export function PlansSection() {
  const [plans, setPlans] = useState<AccountPlan[]>([]);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const read = useCallback(() => {
    try {
      bridge()
        .tiamatAccount?.plans?.()
        .then((next) => setPlans(next))
        .catch(() => {});
    } catch {} // No desktop bridge: no plans to show.
  }, []);

  useEffect(() => {
    read();
    let unlisten: (() => void) | undefined;
    try {
      unlisten = bridge().tiamatAccount?.onChanged?.((topics) => {
        if (topics === null || topics.some((t) => t === 'entitlements' || t === 'credits')) read();
      });
    } catch {} // No desktop bridge: plans are read once.
    return unlisten;
  }, [read]);

  const account = bridge().tiamatAccount;
  const cancelPlan = account?.cancelPlan;
  const undoCancelPlan = account?.undoCancelPlan;
  if (plans.length === 0 || !cancelPlan || !undoCancelPlan) return null;

  const change = async (p: AccountPlan, call: (id: string) => Promise<AccountPlan>) => {
    setBusy(true);
    setProblem(null);
    try {
      const next = await call(p.id);
      setPlans((all) => all.map((x) => (x.id === next.id ? next : x)));
    } catch (e) {
      setProblem(buyProblemText(e, 'Your plan was not changed. Try again in a minute, or use Manage plan.'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Box data-plans-section="" sx={{ mb: 1.5 }}>
      <Box sx={{ fontSize: 13, fontWeight: 'bold', mb: 0.5 }}>Your plans</Box>
      {plans.map((p) => (
        <Box key={p.id} data-plan-row="" sx={{ mb: 1 }}>
          <Box sx={{ fontSize: 12, mb: 0.5 }}>
            <strong>{p.label}</strong> {planMessage(p)}
          </Box>
          <Box sx={{ display: 'flex', justifyContent: 'flex-end', gap: 1, flexWrap: 'wrap' }}>
            <Button size="small" disabled={busy} onClick={() => void account?.managePlans?.()}>
              Manage plan
            </Button>
            {p.canUndoCancel && (
              <Button size="small" variant="outlined" disabled={busy} aria-label={`Keep plan: ${p.label}`} onClick={() => void change(p, undoCancelPlan)}>
                Keep plan
              </Button>
            )}
            {p.canCancel && (
              <Button size="small" variant="outlined" disabled={busy} aria-label={`Cancel plan: ${p.label}`} onClick={() => void change(p, cancelPlan)}>
                Cancel plan
              </Button>
            )}
          </Box>
        </Box>
      ))}
      {problem && (
        <Box role="alert" data-plans-problem="" sx={{ fontSize: 12, mt: 1, textAlign: 'right' }}>
          {problem}
        </Box>
      )}
    </Box>
  );
}
