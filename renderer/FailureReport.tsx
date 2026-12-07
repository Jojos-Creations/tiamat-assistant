/**
 * "Send this failure report": on an adventure that got stuck, the person can send TiamatBrowser what happened, so
 * the failure can be fixed. The dialog shows everything the report holds before anything is sent; screenshots are
 * left out unless the person ticks them in. Shown only in a build with an allowance server to send it to.
 */

import * as React from 'react';
import { useEffect, useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import Link from '@mui/material/Link';
import { REPORT_LIMITS } from '../act/outcome.js';
import type { FailureReportDraft, FailureReportStep } from './assistantTypes.js';
import { bridge } from './assistantBridge.js';
import type { ActRun } from './actRuns.js';

const cut = (s: string, max: number) => (s.length > max ? s.slice(0, max) : s);

const describeStep = (a: NonNullable<FailureReportStep['action']>) => `${a.type}${a.ref ? ` #${a.ref}` : ''}${a.value ? ` "${a.value}"` : ''}`;

/** What the report holds for `run`: its goal, start page and each step, and the last few pictures when asked for. */
export function buildReportDraft(run: ActRun, withScreenshots: boolean, note: string): FailureReportDraft {
  const steps: FailureReportStep[] = run.receipt.slice(-REPORT_LIMITS.steps).map((p) => ({
    turn: p.turn,
    url: cut(p.digestSummary.url, REPORT_LIMITS.url),
    title: cut(p.digestSummary.title, REPORT_LIMITS.title),
    ...(p.action
      ? { action: { type: p.action.type, ...(p.action.ref ? { ref: p.action.ref } : {}), ...(p.action.value ? { value: cut(p.action.value, REPORT_LIMITS.value) } : {}) } }
      : {}),
    ...(p.reason ? { reason: cut(p.reason, REPORT_LIMITS.text) } : {}),
    ...(p.error ? { error: cut(p.error, REPORT_LIMITS.text) } : {}),
  }));
  const pictures = withScreenshots
    ? run.receipt
        .filter((p) => p.screenshot)
        .slice(-REPORT_LIMITS.screenshots)
        .map((p) => ({ turn: p.turn, png: p.screenshot! }))
    : [];
  const trimmed = note.trim();
  return {
    goal: cut(run.goal, REPORT_LIMITS.goal),
    startUrl: cut(run.startUrl, REPORT_LIMITS.url),
    result: run.phase === 'browsing' ? 'stuck' : run.phase,
    mode: run.mode,
    steps,
    screenshots: pictures,
    ...(trimmed ? { note: cut(trimmed, REPORT_LIMITS.note) } : {}),
  };
}

let configured: Promise<boolean> | null = null;

/** Whether this build has an allowance server to send reports to; asked once per launch. */
function useReportsAvailable(): boolean {
  const [available, setAvailable] = useState(false);
  useEffect(() => {
    let live = true;
    try {
      const a = bridge().allowance;
      if (!a?.report) return;
      configured ??= a.status().then((s) => s.configured, () => false);
      void configured.then((ok) => live && setAvailable(ok));
    } catch {
      // No desktop bridge: nowhere to send a report.
    }
    return () => {
      live = false;
    };
  }, []);
  return available;
}

export function resetFailureReportForTests(): void {
  configured = null;
}

export function FailureReportLink({ run }: { run: ActRun }) {
  const available = useReportsAvailable();
  const [open, setOpen] = useState(false);
  const [withScreenshots, setWithScreenshots] = useState(false);
  const [note, setNote] = useState('');
  const [state, setState] = useState<'idle' | 'sending' | 'sent'>('idle');
  const [problem, setProblem] = useState<string | null>(null);
  if (!available || run.phase !== 'stuck') return null;
  if (state === 'sent') {
    return (
      <Box data-failure-report-sent="" sx={{ fontSize: 11, color: 'text.secondary' }}>
        Report sent. Thank you.
      </Box>
    );
  }

  const draft = buildReportDraft(run, withScreenshots, note);
  const pictureCount = run.receipt.filter((p) => p.screenshot).slice(-REPORT_LIMITS.screenshots).length;
  const send = async () => {
    setState('sending');
    setProblem(null);
    try {
      await bridge().allowance!.report!(draft);
      setState('sent');
      setOpen(false);
    } catch (e) {
      setState('idle');
      setProblem((e instanceof Error ? e.message : String(e)).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''));
    }
  };

  return (
    <>
      <Link component="button" type="button" underline="hover" data-failure-report-link="" onClick={() => setOpen(true)} sx={{ fontSize: 11, alignSelf: 'flex-start' }}>
        Send a failure report
      </Link>
      <Dialog open={open} onClose={() => setOpen(false)} maxWidth="sm" fullWidth data-failure-report-dialog="">
        <DialogTitle sx={{ fontSize: 15 }}>Send this failure report?</DialogTitle>
        <DialogContent sx={{ fontSize: 12 }}>
          <Box sx={{ color: 'text.secondary', mb: 1 }}>
            This sends what you asked for, the pages the Assistant visited and each step it took, so we can see why it got
            stuck. It is kept for 30 days and is not linked to your account or this computer.
          </Box>
          <Box data-failure-report-preview="" sx={{ fontFamily: 'monospace', fontSize: 11, bgcolor: 'action.hover', borderRadius: 1, p: 1, maxHeight: 220, overflowY: 'auto' }}>
            <div>Goal: {draft.goal}</div>
            <div>Started at: {draft.startUrl}</div>
            {draft.note && <div>Your note: {draft.note}</div>}
            {draft.steps.map((s, i) => (
              <div key={i}>
                {s.turn}. {s.action ? describeStep(s.action) : 'no action'} on {s.url}
                {s.title ? ` "${s.title}"` : ''}
                {s.reason ? ` (refused: ${s.reason})` : ''}
                {s.error ? ` (error: ${s.error})` : ''}
              </div>
            ))}
          </Box>
          {pictureCount > 0 && (
            <Box component="label" sx={{ display: 'flex', alignItems: 'center', gap: 1, mt: 1, cursor: 'pointer' }}>
              <input type="checkbox" aria-label="Include screenshots" checked={withScreenshots} onChange={(e) => setWithScreenshots(e.target.checked)} />
              {`Include the last ${pictureCount === 1 ? 'screenshot' : `${pictureCount} screenshots`} (they may show personal details on the page)`}
            </Box>
          )}
          <Box
            component="textarea"
            aria-label="What went wrong"
            placeholder="What went wrong? (optional)"
            value={note}
            maxLength={REPORT_LIMITS.note}
            onChange={(e: React.ChangeEvent<HTMLTextAreaElement>) => setNote(e.target.value)}
            sx={{ display: 'block', width: '100%', boxSizing: 'border-box', mt: 1, font: 'inherit', fontSize: 12, p: 1, borderRadius: 1, border: '1px solid', borderColor: 'divider', bgcolor: 'background.default', color: 'inherit', minHeight: 56 }}
          />
          {problem && (
            <Box data-failure-report-problem="" sx={{ color: 'warning.main', mt: 1 }}>
              {problem}
            </Box>
          )}
        </DialogContent>
        <DialogActions>
          <Button size="small" onClick={() => setOpen(false)}>
            Cancel
          </Button>
          <Button size="small" variant="contained" disabled={state === 'sending'} onClick={() => void send()}>
            Send report
          </Button>
        </DialogActions>
      </Dialog>
    </>
  );
}
