import Box from '@mui/material/Box';
import type { RunProgress, RunResult } from './actTypes.js';

/**
 * The real acting loop's own status badge text for the front page's real
 * (non-mock) result panel -- mirrors LiveViewPanel's STATUS_LABEL pattern (a
 * terse, one-line label per state), but as a function rather than a fixed
 * Record since 'stuck' optionally carries a reason (apply.ts's own
 * rejection string, or a turn's transport error -- see ActStatusBar below)
 * that a lookup table can't parameterize. `reason` is ignored for every
 * phase but 'stuck'. 'browsing' is this file's own synthetic phase for "a
 * run is in flight, no terminal RunResult yet" -- RunResult itself only ever
 * carries 'done'/'stuck'/'stopped'.
 */
export function describeActStatus(phase: RunResult | 'browsing', reason?: string): string {
  switch (phase) {
    case 'browsing':
      return 'Browsing…';
    case 'done':
      return 'Done';
    case 'stopped':
      return 'Stopped';
    case 'stuck':
      return reason ? `Stuck — ${reason}` : 'Stuck';
  }
}

/** The most recent receipt entry's own explanation for why the run isn't
 * simply succeeding -- apply.ts's rejection reason if the last turn was
 * rejected, else a thrown proposeAction/executeAction's error message, else
 * undefined (nothing to report, e.g. the last turn just succeeded). Used
 * only to fill in describeActStatus's 'stuck' reason -- a receipt with no
 * entries has nothing to report either way. */
export function lastRunIssue(receipt: RunProgress[]): string | undefined {
  const last = receipt.at(-1);
  if (!last) return undefined;
  return last.reason ?? last.error;
}

export interface ActStatusBarProps {
  receipt: RunProgress[];
  /** `undefined` means no run is known for this panel, which shows nothing rather than narrating a run that isn't happening. */
  phase: RunResult | 'browsing' | undefined;
  /** What the run is waiting on the person for (a sign-in, a bot check); shown instead of the outcome badge. */
  notice?: string | null;
}

/**
 * The acting loop's word on this panel's page, under it: what the run waits on the person for, or how the last run
 * ended. The address and the page's buttons are in the panel's header (WebPanelHeader), so this renders nothing
 * until a run has something to say.
 */
export function ActStatusBar({ receipt, phase, notice }: ActStatusBarProps) {
  const last = receipt.at(-1);
  // Only a terminal outcome earns a badge: while a run is in flight the header's Stop button and the Assistant panel say so.
  const badge = last && phase !== undefined && phase !== 'browsing' ? describeActStatus(phase, phase === 'stuck' ? lastRunIssue(receipt) : undefined) : null;
  if (!notice && !badge) return null;
  return (
    <Box data-act-status="" sx={{ px: 1.5, pt: 0.5, fontSize: 11, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
      {notice ? (
        <Box component="span" data-act-notice="" role="status" sx={{ color: 'warning.main' }}>
          {notice}
        </Box>
      ) : (
        <Box component="span" data-act-badge="" sx={{ color: 'text.secondary' }}>
          {badge}
        </Box>
      )}
    </Box>
  );
}
