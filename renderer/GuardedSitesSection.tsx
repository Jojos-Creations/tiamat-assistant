/** Settings, Assistant: the sites the Assistant is kept to host by host, each with a Remove button, and a field to add one. */
import * as React from 'react';
import { useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import { GUARD as T } from './guardedStrings.js';
import { useGuardedSites } from './guardedSites.js';

const fieldSx = { font: 'inherit', fontSize: 13, p: 0.75, borderRadius: 1, border: '1px solid', borderColor: 'divider', bgcolor: 'background.default', color: 'inherit', flex: '1 1 auto', minWidth: 0 } as const;

export function GuardedSitesSection(): React.JSX.Element | null {
  const { list, available, add, remove } = useGuardedSites();
  const [typed, setTyped] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  if (!available) return null;
  const fail = (e: unknown): void => setProblem(e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']*': (Error: )?/, '') : T.notASite);
  const submit = (): void => {
    if (!typed.trim()) return;
    setProblem(null);
    add(typed).then(() => setTyped(''), fail);
  };
  return (
    <Box data-guarded-sites="" sx={{ mt: 2 }}>
      <Box sx={{ fontSize: 13, fontWeight: 'bold' }}>{T.heading}</Box>
      <Box sx={{ fontSize: 12, color: 'text.secondary', mt: 0.25 }}>{T.intro}</Box>
      <Box sx={{ fontSize: 11, fontWeight: 700, letterSpacing: 0.4, textTransform: 'uppercase', color: 'text.secondary', mt: 1.5, mb: 0.5 }}>{T.listLabel}</Box>
      {list.length === 0 ? (
        <Box data-guarded-empty="" sx={{ fontSize: 12, color: 'text.secondary' }}>{T.empty}</Box>
      ) : (
        <Box component="ul" sx={{ listStyle: 'none', m: 0, p: 0, border: 1, borderColor: 'divider', borderRadius: 2, overflow: 'hidden' }}>
          {list.map((domain, i) => (
            <Box component="li" key={domain} data-guarded-site={domain} sx={{ display: 'flex', alignItems: 'center', gap: 1, p: 1.25, ...(i > 0 ? { borderTop: 1, borderColor: 'divider' } : {}) }}>
              <Box sx={{ flex: '1 1 auto', minWidth: 0 }}>
                <Box sx={{ fontFamily: 'monospace', fontSize: 13, fontWeight: 700, wordBreak: 'break-all' }}>{domain}</Box>
                <Box sx={{ fontSize: 12, color: 'text.secondary' }}>{T.each(domain)}</Box>
              </Box>
              <Button size="small" variant="outlined" color="inherit" data-guarded-remove={domain} sx={{ textTransform: 'none', flex: 'none' }} onClick={() => remove(domain).catch(fail)}>
                {T.remove}
              </Button>
            </Box>
          ))}
        </Box>
      )}
      <Box component="form" onSubmit={(e: React.FormEvent) => { e.preventDefault(); submit(); }} sx={{ display: 'flex', gap: 1, mt: 1 }}>
        <Box component="input" aria-label={T.addPlaceholder} data-guarded-input="" placeholder={T.addPlaceholder} value={typed} onChange={(e: React.ChangeEvent<HTMLInputElement>) => setTyped(e.target.value)} sx={fieldSx} />
        <Button type="submit" size="small" variant="outlined" color="inherit" data-guarded-add="" sx={{ textTransform: 'none', flex: 'none' }}>{T.add}</Button>
      </Box>
      {problem && (
        <Box data-guarded-message="" sx={{ fontSize: 12, mt: 0.5, color: 'warning.main' }}>{problem}</Box>
      )}
      <Box sx={{ fontSize: 12, color: 'text.secondary', mt: 1 }}>{T.footnote}</Box>
    </Box>
  );
}
