/**
 * The stern money warning, shown the first time on this computer that the person lets the Assistant see passwords and
 * card numbers. Keep it off is the main answer; turning it on needs the box ticked first.
 */
import * as React from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Checkbox from '@mui/material/Checkbox';
import Modal from '@mui/material/Modal';
import { MONEY_RED, MONEY_RED_TEXT } from 'tiamat-renderer-host';
import { ALPHA_MONEY_LINE } from './moneyLine.js';
import type { Theme } from '@mui/material/styles';

/** Red words on the window's own background: the light red reads on dark, a deep red on light. */
export const moneyRedOnPaper = (t: Theme): string => (t.palette.mode === 'dark' ? MONEY_RED_TEXT : '#b4232a');

export function MoneyWarning({ onKeepOff, onTurnOn }: { onKeepOff: () => void; onTurnOn: () => void }): React.JSX.Element {
  const [understood, setUnderstood] = React.useState(false);
  return (
    <Modal open onClose={onKeepOff} slotProps={{ backdrop: { sx: { bgcolor: 'rgba(8, 9, 10, 0.82)' } } }} data-money-warning="">
      <Box
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="money-warning-head"
        sx={{ position: 'absolute', top: '50%', left: '50%', transform: 'translate(-50%, -50%)', width: 380, maxWidth: 'calc(100vw - 24px)', bgcolor: 'background.paper', border: `2px solid ${MONEY_RED}`, borderRadius: '18px', p: '18px', outline: 'none' }}
      >
        <Box component="h2" id="money-warning-head" sx={{ m: '0 0 8px', fontSize: 19, fontWeight: 700, color: moneyRedOnPaper }}>
          You could lose money
        </Box>
        <Box sx={{ fontSize: 13.5, lineHeight: 1.5, display: 'flex', flexDirection: 'column', gap: '8px' }}>
          <Box component="b">This is an alpha. {ALPHA_MONEY_LINE}</Box>
          <Box>With this on, the Assistant can read passwords and card numbers on the pages it works on. It can buy the wrong thing, buy too much, pay the wrong person or start a subscription. We cannot refund anything bought on another site.</Box>
          <Box>If you go ahead, use a card with a low limit, and check every order yourself.</Box>
        </Box>
        <Box component="label" sx={{ display: 'flex', alignItems: 'flex-start', gap: '4px', mt: '10px', fontSize: 13, cursor: 'pointer' }}>
          <Checkbox size="small" checked={understood} onChange={(e) => setUnderstood(e.target.checked)} sx={{ p: '3px', color: MONEY_RED, '&.Mui-checked': { color: MONEY_RED } }} slotProps={{ input: { 'data-money-warning-tick': '' } as React.InputHTMLAttributes<HTMLInputElement> }} />
          <Box sx={{ pt: '3px' }}>I understand I could lose money, and Tiamat will not pay it back.</Box>
        </Box>
        <Box sx={{ display: 'flex', gap: 1, mt: '12px' }}>
          <Button variant="contained" data-money-warning-keep-off="" onClick={onKeepOff} sx={{ flex: 1, textTransform: 'none', fontWeight: 600, borderRadius: '8px' }}>
            Keep it off
          </Button>
          <Button variant="outlined" disabled={!understood} data-money-warning-turn-on="" onClick={onTurnOn} sx={{ flex: 1, textTransform: 'none', fontWeight: 600, borderRadius: '8px', color: moneyRedOnPaper, borderColor: MONEY_RED, '&:hover': { borderColor: MONEY_RED } }}>
            Turn it on anyway
          </Button>
        </Box>
      </Box>
    </Modal>
  );
}
