/**
 * The foot of the Free adventures card when the Tiamat sign-in opens them: no sign-in of its own, only the way to the
 * Tiamat menu's, or, for free adventures signed in the older way, the way to bring them to the Tiamat account.
 */

import * as React from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import { type TiamatAccountStatus } from 'tiamat-renderer-host';
import type { AllowanceStatus } from './assistantTypes.js';
import { bridge } from './assistantBridge.js';
import { openTiamatMenu } from 'tiamat-renderer-host';

type Run = (action: () => Promise<AllowanceStatus | void> | undefined, after: string) => Promise<boolean>;

const noteSx = { fontSize: 12, color: 'text.secondary', mb: 1 } as const;

export function FreeAdventuresTiamat(props: { status: AllowanceStatus; account: TiamatAccountStatus; prompt: boolean; busy: boolean; run: Run; onOpenMenu?: () => void; refreshAccount(): Promise<void> }) {
  const { status, account, prompt, busy, run } = props;
  const toMenu = (): void => {
    props.onOpenMenu?.();
    openTiamatMenu();
  };
  const link = (
    <Box sx={{ display: 'flex', justifyContent: 'flex-end' }}>
      <Button size="small" variant={prompt ? 'contained' : 'text'} data-free-adventures-tiamat-sign-in="" onClick={toMenu}>
        Sign in to Tiamat
      </Button>
    </Box>
  );
  if (status.signedIn && status.viaTiamat) return null;
  if (!status.signedIn) return link;
  if (!account.signedIn) {
    return (
      <>
        <Box data-free-adventures-bring="" sx={noteSx}>Sign in to Tiamat to keep these free adventures with your account.</Box>
        {link}
      </>
    );
  }
  // Signed in to Tiamat already, but these came from the older sign-in: one more Tiamat sign-in brings them along.
  const again = async (): Promise<AllowanceStatus | undefined> => {
    await bridge().tiamatAccount?.signIn();
    await props.refreshAccount();
    return bridge().allowance?.status();
  };
  return (
    <>
      <Box data-free-adventures-bring="" sx={noteSx}>Sign in to Tiamat again to keep these free adventures with your Tiamat account.</Box>
      <Box sx={{ display: 'flex', justifyContent: 'flex-end' }}>
        <Button size="small" disabled={busy} data-free-adventures-tiamat-again="" onClick={() => void run(again, '')}>
          Sign in again
        </Button>
      </Box>
    </>
  );
}
