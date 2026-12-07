import * as React from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Link from '@mui/material/Link';
import PauseIcon from '@mui/icons-material/Pause';
import { isMoneyStep, wordStep, type StepAsk } from '../../act/pay-step.js';
import { isPostAsk, isSiteAsk } from '../../act/pause-ask.js';
import { ARM_MS } from '../../act/site-step.js';
import { MONEY_RED_BG, MONEY_RED_TEXT } from 'tiamat-renderer-host';
import { ALPHA_MONEY_LINE } from '../terms/moneyLine.js';
import { useAnswersInView } from './answersInView.js';
import { SiteCard } from './SiteCard.js';
import { answerPause, usePayPause } from './payPause.js';

/**
 * The pause before paying, as a card in the task's Assistant panel: what the next step is, and the three answers. Nothing
 * here takes the keyboard or answers to a key of its own, so only a deliberate click or press on a button answers.
 */
export function PauseCard({ pause }: { pause: StepAsk & { id: string } }): React.JSX.Element {
  const words = wordStep(pause);
  const [armed, setArmed] = React.useState(false);
  const answers = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    const timer = setTimeout(() => setArmed(true), ARM_MS);
    return () => clearTimeout(timer);
  }, []);
  useAnswersInView(answers);
  return (
    // Focus may be sent here from the covered row so Tab reaches the answers next; the card itself answers no key.
    <Box data-assistant-pause={pause.kind} role="alert" tabIndex={-1} sx={{ border: 1, borderColor: 'warning.main', borderRadius: 2, p: 1.5, display: 'flex', flexDirection: 'column', gap: 1.25, outline: 'none', '&:focus-visible': { boxShadow: (theme) => `0 0 0 2px ${theme.palette.warning.main}` } }}>
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
        <PauseIcon sx={{ fontSize: 18, color: 'warning.main' }} />
        <Box data-assistant-pause-title="" sx={{ fontSize: 14, fontWeight: 700 }}>
          {words.title}
        </Box>
      </Box>
      <Box data-assistant-pause-body="" sx={{ fontSize: 13, wordBreak: 'break-word' }}>
        {words.body}
      </Box>
      {isMoneyStep(pause.kind) ? (
        <Box data-assistant-pause-alpha="" sx={{ fontSize: 12.5, borderRadius: '8px', px: 1, py: 0.75, bgcolor: MONEY_RED_BG, border: '1px solid #6b2226', color: '#ffb3b5' }}>
          <Box component="b" sx={{ color: MONEY_RED_TEXT }}>Alpha.</Box> {ALPHA_MONEY_LINE}
        </Box>
      ) : null}
      <Box ref={answers} data-assistant-pause-answers="" sx={{ display: 'flex', flexDirection: 'column', gap: 1.25 }}>
      <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap' }}>
        {pause.handBack ? null : (
          <Button variant="contained" size="small" disabled={!armed} data-assistant-pause-allow="" onClick={() => answerPause('continue')} sx={{ flex: '1 1 auto', px: 1.5, textTransform: 'none', borderRadius: 2, whiteSpace: 'nowrap' }}>
            {words.allow}
          </Button>
        )}
        <Button variant="outlined" color="inherit" size="small" data-assistant-pause-mine="" onClick={() => answerPause('mine')} sx={{ flex: '1 1 auto', px: 1.5, textTransform: 'none', borderRadius: 2, whiteSpace: 'nowrap' }}>
          I'll finish it myself
        </Button>
      </Box>
      <Link component="button" type="button" underline="hover" data-assistant-pause-stop="" onClick={() => answerPause('stop')} sx={{ alignSelf: 'center', fontSize: 13, fontWeight: 600 }}>
        Stop the adventure
      </Link>
      </Box>
    </Box>
  );
}

/** The card while the run asks, else what the run shows while it works. */
export function PausedOr({ children }: { children: React.ReactNode }): React.JSX.Element {
  const pause = usePayPause();
  // Keyed by the ask, so a second ask is a new card whose yes waits its moment again.
  return pause ? (isSiteAsk(pause) || isPostAsk(pause) ? <SiteCard key={pause.id} pause={pause} /> : <PauseCard key={pause.id} pause={pause} />) : <>{children}</>;
}

/** Its children only while the run is not asking: the card has its own way to stop. */
export function Unpaused({ children }: { children: React.ReactNode }): React.JSX.Element | null {
  return usePayPause() ? null : <>{children}</>;
}

/** The footer field's hint: the person is who the task waits for while it asks. */
export function usePauseHint(hint: string, here: boolean): string {
  return usePayPause() && here ? 'Waiting for you' : hint;
}
