import * as React from 'react';
import Box from '@mui/material/Box';
import FormControlLabel from '@mui/material/FormControlLabel';
import Switch from '@mui/material/Switch';
import ToggleButton from '@mui/material/ToggleButton';
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup';
import { RUN_MODES, type RunMode } from '../act/run-modes.js';
import { assistantRunMode } from './runModePref.js';
import { prefs } from 'tiamat-renderer-host';
import { usePref } from 'tiamat-renderer-host';
import { markMoneyWarned, useMoneyWarned } from 'tiamat-renderer-host';
import { MoneyWarning } from './terms/MoneyWarning.js';

/** What the person chooses when starting an adventure; each choice starts off and applies to that one run only. */
export interface RunChoices {
  /** Let the model see password, card and one-time-code values on the pages it works on. */
  allowSecrets: boolean;
  /** Let the run land on sites on the adult-content list. */
  allowAdult: boolean; /** Finish a stuck run on Sonnet, paid from credits. */ rescue?: boolean; /** Other web panels, by panel id, whose address and text the Assistant may read. */ readPages?: readonly string[]; /** Sites taken off those the task may use without asking. */ removedSites?: readonly string[];
}

export const DEFAULT_RUN_CHOICES: RunChoices = { allowSecrets: false, allowAdult: false };

/** The options `act.start` takes, from the person's choices. Fast or Accurate is the remembered choice, not a per-run one. */
export function toRunOptions(choices: RunChoices): { allowSecrets: boolean; allowAdult: boolean; mode: RunMode; rescue?: boolean; removedSites?: string[] } {
  return { allowSecrets: choices.allowSecrets, allowAdult: choices.allowAdult, mode: prefs.get(assistantRunMode), ...(choices.rescue ? { rescue: true } : {}), ...(choices.removedSites?.length ? { removedSites: [...choices.removedSites] } : {}) };
}

/** Fast or Accurate, kept until the person changes it. */
function RunModeToggle() {
  const mode = usePref(assistantRunMode);
  const current = RUN_MODES.find((m) => m.id === mode) ?? RUN_MODES[0];
  return (
    <Box sx={{ mb: 0.5 }}>
      <ToggleButtonGroup
        size="small"
        exclusive
        value={mode}
        onChange={(_e, next: RunMode | null) => next && prefs.set(assistantRunMode, next)}
        aria-label="Fast or Accurate"
      >
        {RUN_MODES.map((m) => (
          <ToggleButton key={m.id} value={m.id} sx={{ py: 0.25, px: 1.5, fontSize: 12, textTransform: 'none' }}>
            {m.label}
          </ToggleButton>
        ))}
      </ToggleButtonGroup>
      <Box sx={{ fontSize: 11, color: 'text.secondary', mt: 0.25 }}>{current.note}</Box>
    </Box>
  );
}

/** What a goal field tells the person about where page content goes. */
export const DISCLOSURE =
  'Text and screenshots of the pages the Assistant works on are sent to Anthropic. Passwords, card numbers and codes are hidden from it unless you allow them below. On bank, health, tax and insurance pages, amounts, names and account numbers are hidden too.';

/** The Fast or Accurate choice and the switches under a goal field. */
export function RunChoiceSwitches({ value, onChange }: { value: RunChoices; onChange: (next: RunChoices) => void }) {
  const warned = useMoneyWarned();
  const [warning, setWarning] = React.useState(false);
  // The first time on this computer, turning it on goes through the money warning; until it is read, the switch stays off.
  const setSecrets = (on: boolean) => (on && !warned ? setWarning(true) : onChange({ ...value, allowSecrets: on }));
  return (
    <Box data-run-choices="" sx={{ mx: 1.5, mb: 1, display: 'flex', flexDirection: 'column' }}>
      {warning ? (
        <MoneyWarning
          onKeepOff={() => setWarning(false)}
          onTurnOn={() => {
            setWarning(false);
            void markMoneyWarned().then((ok) => ok && onChange({ ...value, allowSecrets: true }));
          }}
        />
      ) : null}
      <RunModeToggle />
      <FormControlLabel
        control={
          <Switch
            size="small"
            checked={value.allowSecrets}
            onChange={(e) => setSecrets(e.target.checked)}
            slotProps={{ input: { 'aria-label': 'Allow passwords and cards' } }}
          />
        }
        label={<Box sx={{ fontSize: 12 }}>Allow passwords and cards</Box>}
      />
      <Box sx={{ fontSize: 11, color: 'text.secondary' }}>
        Password, card and code values are otherwise hidden from the model. On, this task runs in money mode.
      </Box>
      <FormControlLabel
        control={
          <Switch
            size="small"
            checked={value.allowAdult}
            onChange={(e) => onChange({ ...value, allowAdult: e.target.checked })}
            slotProps={{ input: { 'aria-label': 'Allow adult sites' } }}
          />
        }
        label={<Box sx={{ fontSize: 12 }}>Allow adult sites</Box>}
      />
    </Box>
  );
}
