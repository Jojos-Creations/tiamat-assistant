/** Under the task box: a switch to keep the Assistant on the exact site the page is on. Drawn only where the page has a site the guard can name. */
import * as React from 'react';
import Box from '@mui/material/Box';
import Switch from '@mui/material/Switch';
import { guardKeyOf } from '../act/site-guard.js';
import { GUARD as T } from './guardedStrings.js';
import { useGuardedSites } from './guardedSites.js';
import { useGuestUrl } from './namedSites.js';

export function SiteGuardSwitch({ page }: { page: string | null }): React.JSX.Element | null {
  const url = useGuestUrl(page);
  const { list, available, add, remove } = useGuardedSites();
  const domain = url && /^https?:/i.test(url) ? guardKeyOf(url) : null;
  const [problem, setProblem] = React.useState<string | null>(null);
  if (!available || domain === null) return null;
  const on = list.includes(domain);
  const host = new URL(url!).hostname;
  return (
    <Box data-site-guard="" sx={{ mx: 1.5, mb: 1, p: 1.25, border: 1, borderColor: 'divider', borderRadius: 2 }}>
      <Box sx={{ fontFamily: 'monospace', fontSize: 13, fontWeight: 700, wordBreak: 'break-all' }}>{host}</Box>
      <Box sx={{ fontSize: 12, color: 'text.secondary' }}>{T.switchHere}</Box>
      <Box component="label" sx={{ display: 'flex', alignItems: 'flex-start', gap: 1, mt: 1, cursor: 'pointer' }}>
        <Box sx={{ flex: '1 1 auto', minWidth: 0 }}>
          <Box sx={{ fontSize: 13, fontWeight: 700 }}>{T.switchLabel}</Box>
          <Box sx={{ fontSize: 12, color: 'text.secondary' }}>{T.switchKeep(domain)}</Box>
        </Box>
        <Switch size="small" edge="end" checked={on} data-site-guard-switch="" onChange={() => (on ? remove(domain) : add(domain)).then(() => setProblem(null), (e: unknown) => setProblem(e instanceof Error ? e.message : T.notASite))} />
      </Box>
      {!on && <Box sx={{ fontSize: 11.5, color: 'text.secondary', mt: 0.5 }}>{T.switchOff(domain)}</Box>}
      {problem && <Box data-site-guard-message="" sx={{ fontSize: 12, mt: 0.5, color: 'warning.main' }}>{problem}</Box>}
    </Box>
  );
}
