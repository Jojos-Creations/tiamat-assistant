/**
 * "Finish with Sonnet": a free run that got stuck has no automatic retry on a stronger model, so the person may pay
 * credits to have Sonnet carry on from the page the run stopped on. Shown under the newest stuck run only, since an
 * older run's page has moved on, and only to a signed-in account with no key of its own (an own key picks its model).
 */

import * as React from 'react';
import { useEffect, useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import type { AllowanceStatus } from './assistantTypes.js';
import { bridge } from './assistantBridge.js';
import { type ActRun, requestGoal, useActRuns } from './actRuns.js';
import { useAiKeyStatus } from './aiKey.js';
import { DEFAULT_RUN_CHOICES } from './runChoices.js';

/** What the offer says, or null when it is not offered. */
export function finishOffer(run: ActRun, newest: boolean, status: AllowanceStatus | null, ownKey: boolean): { text: string; canFinish: boolean } | null {
  if (run.phase !== 'stuck' || run.rescue || !newest || ownKey || !status?.signedIn || status.haikuOnly) return null;
  return (status.credits ?? 0) > 0
    ? { text: 'Sonnet can try to finish this from where it stopped, for a few credits a step.', canFinish: true }
    : { text: 'With credits, Sonnet can finish stuck adventures from where they stopped. Buy them in Settings.', canFinish: false };
}

export function FinishWithSonnet({ run }: { run: ActRun }) {
  const runs = useActRuns();
  const key = useAiKeyStatus();
  const [status, setStatus] = useState<AllowanceStatus | null>(null);
  const newest = runs.at(-1)?.uid === run.uid;
  const stuck = run.phase === 'stuck' && newest;
  useEffect(() => {
    if (!stuck) return;
    let live = true;
    void Promise.resolve(bridge().allowance?.status())
      .then((s) => live && setStatus(s ?? null))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [stuck]);
  const offer = finishOffer(run, newest, status, key?.hasKey === true || key?.envKey === true);
  if (!offer) return null;
  return (
    <Box data-finish-with-sonnet="" sx={{ display: 'flex', alignItems: 'center', gap: 1, fontSize: 11, color: 'text.secondary', flexWrap: 'wrap' }}>
      <span>{offer.text}</span>
      {offer.canFinish && (
        <Button size="small" variant="outlined" onClick={() => requestGoal(run.panelId, run.goal, { ...DEFAULT_RUN_CHOICES, rescue: true })} sx={{ fontSize: 11, py: 0, textTransform: 'none' }}>
          Finish with Sonnet
        </Button>
      )}
    </Box>
  );
}
