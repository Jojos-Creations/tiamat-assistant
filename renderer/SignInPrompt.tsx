/**
 * The "sign in to keep using adventures" pop-up: when a guest's latest adventure ends for want of a sign-in, it offers
 * the same sign-in as Settings, the Tiamat menu's where Tiamat opens them. Closed, it stays closed for that run.
 */

import * as React from 'react';
import { useState } from 'react';
import Button from '@mui/material/Button';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import { SIGN_IN_REQUIRED_MESSAGE } from '../act/allowance-messages.js';
import { lastRunIssue } from './ActStatusBar.js';
import { type ActRun, useActRuns } from './actRuns.js';
import { FreeAdventuresSection } from './FreeAdventuresSection.js';

/** Whether a run ended because only signing in would let adventures go on. */
export function needsSignIn(run: ActRun): boolean {
  return run.phase === 'stuck' && lastRunIssue(run.receipt) === SIGN_IN_REQUIRED_MESSAGE;
}

export function SignInPrompt() {
  const runs = useActRuns();
  const last = runs.at(-1);
  const [closedFor, setClosedFor] = useState<number | null>(null);
  const open = last !== undefined && needsSignIn(last) && closedFor !== last.id;
  const close = () => setClosedFor(last?.id ?? null);
  return (
    <Dialog open={open} onClose={close} maxWidth="xs" fullWidth data-sign-in-prompt="">
      <DialogContent>
        <FreeAdventuresSection prompt onSignedIn={close} onOpenMenu={close} />
      </DialogContent>
      <DialogActions>
        <Button size="small" onClick={close}>
          Not now
        </Button>
      </DialogActions>
    </Dialog>
  );
}
