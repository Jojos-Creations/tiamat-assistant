/**
 * The code field inside Free adventures, for alpha invites and promo codes alike: shown only to a signed-in account,
 * because the server takes codes only from signed-in accounts. In the alpha it also says how close the account is to
 * picking Sonnet or Opus.
 */

import * as React from 'react';
import { useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import type { AllowanceStatus } from './assistantTypes.js';
import { bridge } from './assistantBridge.js';

export interface CodeFieldProps {
  status: AllowanceStatus;
  /** Runs the redeem the way the section runs every other action, so busy state and messages stay in one place. */
  run(action: () => Promise<AllowanceStatus | void> | undefined, after: string): Promise<boolean>;
  busy: boolean;
  fieldSx: object;
}

/** The alpha line: in the alpha, and how many more finished adventures open the model choice. */
export function alphaNote(status: AllowanceStatus): string | null {
  if (!status.alpha) return null;
  const base = "You're in the alpha. Adventures don't use up your free count while it runs.";
  if (status.strongModels) return `${base} You can pick Sonnet or Opus for them in Settings.`;
  const left = (status.strongAfterRuns ?? 0) - (status.alphaRunsDone ?? 0);
  if (!status.strongAfterRuns || left <= 0) return base;
  return `${base} Finish ${left} more adventure${left === 1 ? '' : 's'} to pick Sonnet or Opus.`;
}

export function CodeField({ status, run, busy, fieldSx }: CodeFieldProps) {
  const [code, setCode] = useState('');
  if (!status.signedIn || !bridge().allowance?.joinAlpha) return null;
  const note = alphaNote(status);
  const redeem = async () => {
    if (await run(() => bridge().allowance?.joinAlpha?.(code), 'Code applied.')) setCode('');
  };
  return (
    <Box
      component="form"
      data-code-field=""
      sx={{ mb: 1.5 }}
      onSubmit={(e: React.FormEvent) => {
        e.preventDefault();
        void redeem();
      }}
    >
      {note && (
        <Box data-alpha-joined="" sx={{ fontSize: 12, mb: 1 }}>
          {note}
        </Box>
      )}
      <Box
        component="input"
        autoComplete="off"
        spellCheck={false}
        placeholder="Invite or promo code"
        aria-label="Invite or promo code"
        value={code}
        onChange={(e: React.ChangeEvent<HTMLInputElement>) => setCode(e.target.value)}
        sx={fieldSx}
      />
      <Box sx={{ display: 'flex', justifyContent: 'flex-end' }}>
        <Button size="small" type="submit" variant="outlined" disabled={busy || code.trim() === ''}>
          Enter code
        </Button>
      </Box>
    </Box>
  );
}
