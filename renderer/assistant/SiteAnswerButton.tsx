import * as React from 'react';
import Button from '@mui/material/Button';
import type { PauseAnswer } from '../../act/pay-step.js';
import { HOLD_MS } from '../../act/site-step.js';
import { answerPause } from './payPause.js';

interface Props {
  answer: PauseAnswer;
  label: string;
  /** A risky yes: it answers only after the button has been held down for the hold time, so a stray click never says yes. */
  hold?: boolean;
  /** The yes of the card: filled, and not answerable until the card has been on screen for its arming time. */
  primary?: boolean;
  armed?: boolean;
}

const BUTTON_SX = { flex: '1 1 auto', px: 1.5, textTransform: 'none', borderRadius: 2, whiteSpace: 'nowrap', position: 'relative', overflow: 'hidden', '@keyframes sb-hold': { from: { transform: 'scaleX(0)' }, to: { transform: 'scaleX(1)' } } } as const;
const lower = (text: string): string => text.charAt(0).toLowerCase() + text.slice(1);

/** An answer of a site card. Held answers fill as the button is held and say nothing on a press that ends early. */
export function SiteAnswerButton({ answer, label, hold = false, primary = false, armed = true }: Props): React.JSX.Element {
  const [held, setHeld] = React.useState(false);
  const timer = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const release = React.useCallback(() => {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
    setHeld(false);
  }, []);
  React.useEffect(() => release, [release]);
  const press = (): void => {
    if (!armed || timer.current !== null) return;
    setHeld(true);
    timer.current = setTimeout(() => {
      release();
      answerPause(answer);
    }, HOLD_MS);
  };
  const holding = hold
    ? {
        onPointerDown: press,
        onPointerUp: release,
        onPointerLeave: release,
        onPointerCancel: release,
        onBlur: release,
        onKeyDown: (e: React.KeyboardEvent) => (e.key === ' ' || e.key === 'Enter') && !e.repeat && press(),
        onKeyUp: release,
        // The press and hold is the answer; a plain click, from a mouse or a script, answers nothing.
        onClick: (e: React.MouseEvent) => e.preventDefault(),
      }
    : { onClick: () => answerPause(answer) };
  const data = primary ? { 'data-assistant-pause-allow': '' } : { 'data-assistant-pause-mine': answer };
  return (
    <Button variant={primary ? 'contained' : 'outlined'} color={primary ? 'primary' : 'inherit'} size="small" disabled={!armed} data-hold={hold ? '' : undefined} {...data} {...holding} sx={BUTTON_SX}>
      {hold && held ? <span data-assistant-pause-fill="" style={{ position: 'absolute', inset: 0, background: 'currentColor', opacity: 0.18, transformOrigin: 'left', animation: `sb-hold ${HOLD_MS}ms linear forwards` }} /> : null}
      {hold ? `Hold to ${lower(label)}` : label}
    </Button>
  );
}
