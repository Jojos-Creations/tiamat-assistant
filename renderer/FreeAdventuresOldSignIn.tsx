/**
 * Free adventures' own sign-in, with Apple, Google or an emailed code: shown only while the Tiamat sign-in cannot open
 * free adventures, in a build with no Tiamat account or an account server that does not yet say who signed in.
 */

import * as React from 'react';
import { useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import type { AllowanceStatus } from './assistantTypes.js';
import { bridge } from './assistantBridge.js';

type Run = (action: () => Promise<AllowanceStatus | void> | undefined, after: string) => Promise<boolean>;

export function FreeAdventuresOldSignIn({ status, run, busy, fieldSx }: { status: AllowanceStatus; run: Run; busy: boolean; fieldSx: object }) {
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [codeSentTo, setCodeSentTo] = useState<string | null>(null); // The address a code was sent to; while set, the section asks for the code.

  const sendCode = async () => {
    const to = email.trim();
    if (await run(() => bridge().allowance?.emailStart(to), `We sent a code to ${to}. It works for 10 minutes.`)) setCodeSentTo(to);
  };
  const finishEmail = async () => {
    if (codeSentTo && (await run(() => bridge().allowance?.emailFinish(codeSentTo, code), 'Signed in. The Assistant is on.'))) {
      setCodeSentTo(null);
      setCode('');
    }
  };
  const browserButton = (provider: 'apple' | 'google', label: string) =>
    status.providers.includes(provider) && (
      <Button
        key={provider}
        size="small"
        variant="contained"
        disabled={busy}
        onClick={() => void run(() => bridge().allowance?.signIn(provider), 'Signed in. The Assistant is on.')}
      >
        {label}
      </Button>
    );

  if (status.signedIn) {
    return (
      <Box sx={{ display: 'flex', justifyContent: 'flex-end', gap: 1 }}>
        <Button size="small" disabled={busy} onClick={() => void run(() => bridge().allowance?.signOut(), 'Signed out of free adventures.')}>
          Sign out
        </Button>
      </Box>
    );
  }
  return (
    <>
      <Box sx={{ display: 'flex', justifyContent: 'flex-end', gap: 1, mb: 1.5 }}>
        {browserButton('apple', 'Sign in with Apple')}
        {browserButton('google', 'Sign in with Google')}
      </Box>
      {status.providers.includes('email') && (
        <Box
          component="form"
          data-free-adventures-email=""
          onSubmit={(e: React.FormEvent) => {
            e.preventDefault();
            void (codeSentTo ? finishEmail() : sendCode());
          }}
        >
          {codeSentTo ? (
            <Box
              component="input"
              inputMode="numeric"
              autoComplete="one-time-code"
              placeholder="6-digit code"
              aria-label="Sign-in code"
              value={code}
              onChange={(e: React.ChangeEvent<HTMLInputElement>) => setCode(e.target.value)}
              sx={fieldSx}
            />
          ) : (
            <Box
              component="input"
              type="email"
              autoComplete="email"
              placeholder="you@example.com"
              aria-label="Email for sign-in"
              value={email}
              onChange={(e: React.ChangeEvent<HTMLInputElement>) => setEmail(e.target.value)}
              sx={fieldSx}
            />
          )}
          <Box sx={{ display: 'flex', justifyContent: 'flex-end', gap: 1 }}>
            {codeSentTo && (
              <Button size="small" disabled={busy} onClick={() => setCodeSentTo(null)}>
                Use another email
              </Button>
            )}
            <Button
              size="small"
              type="submit"
              variant={status.providers.length === 1 ? 'contained' : 'outlined'}
              disabled={busy || !(codeSentTo ? /^\s*\d{6}\s*$/.test(code) : email.includes('@'))}
            >
              {codeSentTo ? 'Sign in' : 'Email me a code'}
            </Button>
          </Box>
        </Box>
      )}
    </>
  );
}
