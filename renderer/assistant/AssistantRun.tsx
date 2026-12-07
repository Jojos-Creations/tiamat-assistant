import * as React from 'react'; import { PausedOr } from './PauseCard.js';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import ButtonBase from '@mui/material/ButtonBase';
import LinearProgress from '@mui/material/LinearProgress';
import Link from '@mui/material/Link';
import AutoAwesomeIcon from '@mui/icons-material/AutoAwesome';
import ChevronRightIcon from '@mui/icons-material/ChevronRight';
import StopIcon from '@mui/icons-material/Stop';
import { ActReceipt } from '../ActReceipt.js';
import { cancelRun, type ActRun } from '../actRuns.js';
import { FailureReportLink } from '../FailureReport.js';
import { PrivateNote } from './PrivateNote.js';
import { FinishWithSonnet } from '../FinishWithSonnet.js';
import { needsSignIn } from '../SignInPrompt.js';
import { describeStep, stepCount } from './describeStep.js';

/** The answer a finished run gave, if it ended with one. */
export function answerOf(run: ActRun): string | undefined {
  const last = run.receipt.at(-1)?.action;
  return run.phase === 'done' && last?.type === 'done' && last.value ? last.value : undefined;
}

/** The steps of one run behind a line that counts them: the person reads the answer, and opens this only to check the work. */
function Steps({ run }: { run: ActRun }) {
  const [open, setOpen] = React.useState(false);
  if (run.receipt.length === 0) return null;
  return (
    <Box data-assistant-steps="" sx={{ display: 'flex', flexDirection: 'column', gap: 0.5 }}>
      <ButtonBase
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        sx={{ alignSelf: 'flex-start', gap: 0.5, fontSize: 12, color: 'text.secondary', borderRadius: 1, textAlign: 'left' }}
      >
        <ChevronRightIcon sx={{ fontSize: 16, transform: open ? 'rotate(90deg)' : 'none' }} />
        {stepCount(run.receipt, run.phase === 'browsing', run.startUrl)}
      </ButtonBase>
      {open && <ActReceipt receipt={run.receipt} />}
    </Box>
  );
}

/** What the run is doing now, while it works. */
function Working({ run, note }: { run: ActRun; note: string | null }) {
  return (
    <Box data-assistant-working="" role="status" sx={{ border: 1, borderColor: 'divider', borderRadius: 2, overflow: 'hidden' }}>
      <Box sx={{ display: 'flex', alignItems: 'flex-start', gap: 1, p: 1.25 }}>
        <AutoAwesomeIcon sx={{ fontSize: 18, color: 'primary.light', mt: '1px' }} />
        <Box sx={{ minWidth: 0 }}>
          <Box data-assistant-step="" sx={{ fontSize: 13, fontWeight: 600, wordBreak: 'break-word' }}>
            {note ?? describeStep(run.receipt.at(-1))}
          </Box>
          <Box sx={{ fontSize: 12, color: 'text.secondary' }}>You can use your other spaces meanwhile</Box>
        </Box>
      </Box>
      {/* How many steps a task takes is not known ahead, so the bar only says that work goes on. */}
      <LinearProgress sx={{ height: 3 }} />
    </Box>
  );
}

/** One task in an Assistant panel: what was asked, its steps, what it is doing or how it ended, and the answer. */
export function AssistantRun({ run, outcome, onOpenDigest }: { run: ActRun; outcome: string | null; onOpenDigest: (run: ActRun) => void }) {
  const pinned = run.pins.length;
  const running = run.phase === 'browsing';
  const answer = answerOf(run);
  return (
    <Box data-assistant-run="" sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
      <Box
        data-assistant-goal=""
        sx={{ fontSize: 13, bgcolor: 'action.hover', borderRadius: 2, px: 1.5, py: 0.75, alignSelf: 'flex-end', maxWidth: '85%', wordBreak: 'break-word' }}
      >
        {run.goal}
      </Box>
      <Steps run={run} />
      {running ? (
        <><PrivateNote run={run} /><PausedOr><Working run={run} note={outcome} /></PausedOr></>
      ) : (
        <>
          {answer && (
            <Box data-assistant-answer="" sx={{ fontSize: 14, wordBreak: 'break-word', whiteSpace: 'pre-wrap' }}>
              {answer}
            </Box>
          )}
          <Box data-assistant-outcome="" sx={{ fontSize: 11, fontWeight: 600, color: run.phase === 'done' ? 'success.main' : 'text.secondary' }}>
            {outcome}
          </Box>
        </>
      )}
      {!needsSignIn(run) && (
        <>
          <FinishWithSonnet run={run} />
          <FailureReportLink run={run} />
        </>
      )}
      {pinned > 0 && (
        <Box data-assistant-pins="" sx={{ display: 'flex', alignItems: 'center', gap: 0.75, fontSize: 11, color: 'text.secondary' }}>
          {pinned === 1 ? '1 page pinned' : `${pinned} pages pinned`}
          {!running && (
            <Link component="button" type="button" underline="hover" onClick={() => onOpenDigest(run)} sx={{ fontSize: 11, fontWeight: 600 }}>
              Open digest
            </Link>
          )}
        </Box>
      )}
    </Box>
  );
}

/** Stop, as a button with its word on it: it sits at the foot of the panel while a task works, where the hand already is. */
export function StopButton() {
  return (
    <Button
      variant="outlined"
      color="inherit"
      size="small"
      aria-label="Stop run"
      data-assistant-stop=""
      startIcon={<StopIcon sx={{ fontSize: 14 }} />}
      onClick={cancelRun}
      sx={{ alignSelf: 'center', textTransform: 'none', borderRadius: 2, px: 2, flexShrink: 0 }}
    >
      Stop
    </Button>
  );
}
