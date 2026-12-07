import * as React from 'react';
import { useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import { bridge } from '../assistantBridge.js';
import type { RunProgress } from '../actTypes.js';
import type { ActRun } from '../actRuns.js';

type PrivateKind = NonNullable<RunProgress['digestSummary']['private']>['kind'];

const KIND_WORDS: Record<PrivateKind, string> = { bank: 'a bank', health: 'a health', tax: 'a tax or pay', insurance: 'an insurance' };

/** The address a choice is kept under: the page without its #fragment, as addons/assistant/act/private-page.ts keys it. */
const pageKey = (url: string): string => url.split('#')[0] ?? url;

/** The private page the running task is on and still hides from the Assistant, unless the person already answered its note. */
export function privateNoteOf(run: ActRun, answered: readonly string[] = []): { url: string; kind: PrivateKind } | null {
  if (run.phase !== 'browsing') return null;
  const page = [...run.receipt].reverse().find((p) => p.runId && p.digestSummary.url)?.digestSummary;
  if (!page?.private || page.private.shown || answered.includes(pageKey(page.url))) return null;
  return { url: page.url, kind: page.private.kind };
}

/** Says what a private page hides from the Assistant, and lets the person show that one page for this task. The page itself never changes. */
export function PrivateNote({ run }: { run: ActRun }) {
  const [answered, setAnswered] = useState<readonly string[]>([]);
  const note = privateNoteOf(run, answered);
  if (!note) return null;
  const answer = (show: boolean) => {
    setAnswered((a) => [...a, pageKey(note.url)]);
    if (!show) return;
    try {
      void bridge().act.showPrivatePage(note.url).catch(() => {});
    } catch {
      // No desktop bridge, so no task to tell.
    }
  };
  return (
    <Box data-assistant-private="" role="status" sx={{ border: 1, borderColor: 'warning.main', borderRadius: 2, p: 1.25, display: 'flex', flexDirection: 'column', gap: 1 }}>
      <Box sx={{ fontSize: 13 }}>
        <Box component="span" sx={{ fontWeight: 600 }}>
          This looks like {KIND_WORDS[note.kind]} page.
        </Box>{' '}
        Amounts, names and account numbers are hidden from the Assistant.
      </Box>
      <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap' }}>
        <Button size="small" variant="contained" disableElevation onClick={() => answer(false)} sx={{ textTransform: 'none', borderRadius: 2 }}>
          Keep hidden
        </Button>
        <Button size="small" variant="outlined" color="inherit" onClick={() => answer(true)} sx={{ textTransform: 'none', borderRadius: 2 }}>
          Show this page for this task
        </Button>
      </Box>
    </Box>
  );
}
