/** Settings: whether the Assistant may accept a cookie banner that offers no way to decline (off by default). */

import * as React from 'react';
import { useEffect, useState } from 'react';
import Box from '@mui/material/Box';
import { bridge } from './assistantBridge.js';

export function ConsentSection() {
  const [on, setOn] = useState(false);
  const [status, setStatus] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    try {
      bridge()
        .consent.get()
        .then((v) => {
          if (!cancelled) setOn(v === true);
        })
        .catch(() => {});
    } catch {
      // No desktop bridge: nothing stores the choice.
    }
    return () => {
      cancelled = true;
    };
  }, []);

  const toggle = (next: boolean) => {
    setOn(next);
    setStatus(null);
    bridge()
      .consent.set(next)
      .catch((e: unknown) => {
        setOn(!next);
        setStatus(e instanceof Error ? e.message : String(e));
      });
  };

  return (
    <Box data-consent-section="" sx={{ mt: 2 }}>
      <Box component="label" sx={{ display: 'flex', gap: 1, alignItems: 'flex-start', fontSize: 13, cursor: 'pointer' }}>
        <input type="checkbox" checked={on} onChange={(e) => toggle(e.target.checked)} />
        <span>Accept cookies when a site won't work otherwise, and clear its cookies afterward</span>
      </Box>
      <Box sx={{ fontSize: 12, color: 'text.secondary', mt: 0.5 }}>
        Off: the Assistant never accepts a cookie banner; it declines, or leaves the choice to you. On: it accepts only
        a banner with no way to decline, and when the task ends it clears that site's cookies and storage, which also
        signs you out of that site.
      </Box>
      {status && (
        <Box data-consent-message="" sx={{ fontSize: 12, mt: 0.5, color: 'warning.main' }}>
          {status}
        </Box>
      )}
    </Box>
  );
}
