/**
 * Free adventures on TiamatBrowser's own key: a few as a guest, more after signing in. Settings shows it, and so does
 * the Assistant's sign-in prompt when a guest runs out. Hidden in a build with no allowance server. Where the Tiamat
 * account says who signed in, its sign-in in the Tiamat menu is the only one, and this card only points there.
 */

import * as React from 'react';
import { useState } from 'react';
import Box from '@mui/material/Box';
import type { AllowanceStatus } from './assistantTypes.js';
import { bridge } from './assistantBridge.js';
import { refreshAiKey } from './aiKey.js';
import { CodeField } from './CodeField.js';
import { FreeAdventuresOldSignIn } from './FreeAdventuresOldSignIn.js';
import { FreeAdventuresTiamat } from './FreeAdventuresTiamat.js';
import { useAccountStatus } from 'tiamat-renderer-host';
import { useAllowanceStatus } from './allowanceStatus.js';
import { InviteSection } from './InviteSection.js';
import { LiteByCard } from './LiteByCard.js';
import { BuyFailed } from './buyProblem.js';
import { CreditsSection } from './CreditsSection.js';
import { LiteSection } from './LiteSection.js';
import { PlansSection } from './PlansSection.js';
import { AdventureSuccessRate } from './AdventureSuccessRate.js';

export function adventuresMessage(s: AllowanceStatus): string {
  if (s.guest) {
    if (s.adventuresLeft === 0) return 'Your guest adventures are used up. Sign in to keep using adventures.';
    if (s.adventuresLeft === 1) return 'Trying adventures as a guest: 1 left. Sign in to get more.';
    if (s.adventuresLeft !== null) return `Trying adventures as a guest: ${s.adventuresLeft} left. Sign in to get more.`;
    return 'Trying adventures as a guest. Sign in to get more.';
  }
  if (!s.signedIn) return 'Sign in to get free adventures on this device.';
  if (s.adventuresLeft === null) return 'Signed in. The number of free adventures left could not be checked just now.';
  if (s.adventuresLeft === 1) return 'Signed in. 1 free adventure left.';
  return `Signed in. ${s.adventuresLeft} free adventures left.`;
}

const fieldSx = {
  display: 'block', width: '100%', boxSizing: 'border-box',
  font: 'inherit', fontSize: 13,
  p: 1,
  mb: 1,
  borderRadius: 1,
  border: '1px solid',
  borderColor: 'divider',
  bgcolor: 'background.default',
  color: 'inherit',
} as const;

export interface FreeAdventuresSectionProps {
  /** Shown as the Assistant's "sign in to keep going" prompt rather than as a Settings section. */
  prompt?: boolean;
  /** Called once a sign-in from this section succeeds. */
  onSignedIn?: () => void;
  /** Called as the section sends the person to the Tiamat menu's sign-in, so a pop-up can close first. */
  onOpenMenu?: () => void;
}

export function FreeAdventuresSection({ prompt = false, onSignedIn, onOpenMenu }: FreeAdventuresSectionProps = {}) {
  const [status, setStatus] = useAllowanceStatus();
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const { status: account, refresh: refreshAccount } = useAccountStatus();
  const tiamat = account?.configured === true && account.identity === true ? account : null;

  if (!status?.configured) return null;

  const run = async (action: () => Promise<AllowanceStatus | void> | undefined, after: string) => {
    setBusy(true);
    setMessage(null);
    try {
      const next = await action();
      if (next) setStatus(next);
      void refreshAiKey();
      setMessage(next?.codeMessage ?? after);
      if (next?.signedIn) onSignedIn?.();
      return true;
    } catch (e) {
      // Electron prefixes errors thrown in the main process; the sentence after it is the one meant for people.
      setMessage(e instanceof BuyFailed ? null : (e instanceof Error ? e.message : String(e)).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''));
      return false;
    } finally {
      setBusy(false);
    }
  };

  return (
    <Box data-free-adventures-section="" data-free-adventures-prompt={prompt ? '' : undefined} sx={{ mb: prompt ? 0 : 3 }}>
      <Box sx={{ fontSize: 13, fontWeight: 'bold', mb: 0.5 }}>{prompt ? 'Sign in to keep using adventures' : 'Free adventures'}</Box>
      <Box sx={{ fontSize: 12, color: 'text.secondary', mb: 1.5 }}>
        {prompt
          ? 'Signing in keeps the adventures you have left and adds more, paid for by search and ads. '
          : "Sign in to run Assistant adventures on Tiamat Browser's account, paid for by search and ads. Your own key below, if you add one, is always used instead. "}
        {tiamat
          ? 'Use Sign in to Tiamat in the Tiamat menu; free adventures, credits and Lite go with your Tiamat account.'
          : 'Apple and Google tell Tiamat Browser only an account id, not your name or email; an email sign-in keeps only a scrambled form of the address.'}
      </Box>
      <Box data-free-adventures-status="" sx={{ fontSize: 12, mb: 1 }}>
        {adventuresMessage(status)}
      </Box>
      {message && (
        <Box data-free-adventures-message="" sx={{ fontSize: 12, mb: 1, color: 'text.secondary' }}>
          {message}
        </Box>
      )}
      {!prompt && (
        <Box component="label" data-share-domains="" sx={{ display: 'flex', alignItems: 'flex-start', gap: 1, fontSize: 12, mb: 1.5, cursor: 'pointer' }}>
          <input
            type="checkbox"
            aria-label="Share the site's name"
            checked={status.shareDomains === true}
            disabled={busy || !bridge().allowance?.setShareDomains}
            onChange={(e) => {
              const on = e.target.checked;
              void run(() => bridge().allowance?.setShareDomains?.(on), on ? "Finished adventures now include the site's name." : 'Finished adventures are counted without the site.');
            }}
          />
          <span>
            Help improve adventures by sharing the site's name. How each adventure ends is always counted anonymously,
            with nothing about you, the page or what you asked. With this on, the count also names the site, such as
            example.com.
          </span>
        </Box>
      )}
      {!prompt && (<><AdventureSuccessRate /><CodeField status={status} run={run} busy={busy} fieldSx={fieldSx} /><InviteSection status={status} /><CreditsSection status={status} run={run} busy={busy} /><LiteSection status={status} run={run} busy={busy} /><LiteByCard status={status} run={run} busy={busy} /><PlansSection /></>)}
      {tiamat ? (
        <FreeAdventuresTiamat status={status} account={tiamat} prompt={prompt} busy={busy} run={run} onOpenMenu={onOpenMenu} refreshAccount={refreshAccount} />
      ) : (
        <FreeAdventuresOldSignIn status={status} run={run} busy={busy} fieldSx={fieldSx} />
      )}
    </Box>
  );
}
