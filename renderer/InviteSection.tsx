/**
 * Invite a friend, inside Free adventures: the account's own invite code to copy and share. Shown only while the
 * server has invites on, with the reward it gives, so changing the reward needs no app update.
 */

import * as React from 'react';
import { useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import type { AllowanceStatus } from './assistantTypes.js';

/** What sharing the code gives, in one or two sentences. */
export function inviteMessage(r: NonNullable<AllowanceStatus['referral']>): string {
  const after = `${r.afterAdventures} adventure${r.afterAdventures === 1 ? '' : 's'}`;
  const base = `Give a friend your code. When they sign in, enter it and finish ${after}, you each get ${r.runs} free adventure${r.runs === 1 ? '' : 's'}.`;
  return r.thisYear >= r.yearCap ? `${base} You've had ${r.yearCap} invite rewards this year, the most there are, so new invites reward only your friend.` : base;
}

export function InviteSection({ status }: { status: AllowanceStatus }) {
  const [copied, setCopied] = useState(false);
  const r = status.referral;
  if (!status.signedIn || !r) return null;
  const copy = () => {
    navigator.clipboard
      ?.writeText(r.code)
      .then(() => setCopied(true))
      .catch(() => {});
  };
  return (
    <Box data-invite-section="" sx={{ mb: 1.5 }}>
      <Box sx={{ fontSize: 13, fontWeight: 'bold', mb: 0.5 }}>Invite a friend</Box>
      <Box sx={{ fontSize: 12, mb: 1 }}>{inviteMessage(r)}</Box>
      <Box sx={{ display: 'flex', justifyContent: 'flex-end', alignItems: 'center', gap: 1 }}>
        <Box component="code" data-invite-code="" sx={{ fontSize: 13, userSelect: 'all' }}>
          {r.code}
        </Box>
        <Button size="small" variant="outlined" onClick={copy}>
          {copied ? 'Copied' : 'Copy'}
        </Button>
      </Box>
    </Box>
  );
}
