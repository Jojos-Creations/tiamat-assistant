import * as React from 'react';
import { usePauseHint } from './PauseCard.js';
import Box from '@mui/material/Box';
import InputBase from '@mui/material/InputBase';
import Link from '@mui/material/Link';
import { useWorkspace, type PanelViewProps } from 'phonux';
import { requestGoal, useActRuns } from '../actRuns.js';
import { runInFlight } from '../agentWorkspace/agentWorkspace.js';
import { DEFAULT_RUN_CHOICES } from '../runChoices.js';
import { holdFocus } from './holdFocus.js'; import { useDraft } from './composerDraft.js';
import { assistantPageOf, setComposerChoices, useComposer } from './pageAssistants.js';

/** What the field says it is for: the app runs one task at a time, so a task on any page holds every Assistant's field. */
export function fieldHint(state: { pageOpen: boolean; working: 'here' | 'elsewhere' | null; asked: boolean }): string {
  if (!state.pageOpen) return 'This page is closed';
  if (state.working === 'here') return 'Working on it…';
  if (state.working === 'elsewhere') return 'Working on another page…';
  return state.asked ? 'What next?' : 'Give me a task';
}

/** The Assistant panel's footer, below the panel: the field for the next task on its page. */
export function AssistantFooter({ panel, handle }: PanelViewProps): React.JSX.Element {
  const workspace = useWorkspace();
  const runs = useActRuns();
  const composer = useComposer(handle.id);
  const [goal, setGoal] = useDraft(handle.id);
  const inputRef = React.useRef<HTMLInputElement | null>(null);
  const page = assistantPageOf(panel);
  const pageHandle = page ? workspace?.panels.get(page) : undefined;
  const pageOpen = pageHandle !== undefined && pageHandle.getState().status !== 'closed';
  const inFlight = runInFlight(runs);
  const working = inFlight ? (inFlight.panelId === page ? 'here' : 'elsewhere') : null;
  const off = working !== null || !pageOpen;

  React.useEffect(() => (composer.focus > 0 && inputRef.current ? holdFocus(inputRef.current) : undefined), [composer.focus]);

  const submit = (e: { preventDefault: () => void }) => {
    e.preventDefault();
    const trimmed = goal.trim();
    if (!trimmed || off || !page || !pageHandle) return;
    requestGoal(page, trimmed, composer.choices);
    pageHandle.show('person');
    setGoal('');
    setComposerChoices(handle.id, DEFAULT_RUN_CHOICES);
  };

  return (
    <Box component="form" data-assistant-footer="" onSubmit={submit} sx={{ display: 'flex', flex: 1, minWidth: 0, alignItems: 'center', gap: 0.25 }}>
      <Box sx={{ flex: 1, minWidth: 0, display: 'flex', alignItems: 'center', borderRadius: 3, bgcolor: 'action.hover', px: 1 }}>
        <InputBase
          inputRef={inputRef}
          value={goal}
          onChange={(e) => setGoal(e.target.value)}
          placeholder={usePauseHint(fieldHint({ pageOpen, working, asked: runs.some((r) => r.panelId === page) }), working === 'here')}
          disabled={off}
          sx={{ flex: 1, minWidth: 0, fontSize: 13 }}
          inputProps={{ 'aria-label': 'Assistant goal' }}
        />
      </Box>
      <Link
        component="button"
        type="submit"
        underline="none"
        aria-label="Send goal"
        disabled={off}
        sx={{ border: 0, background: 'none', font: 'inherit', fontSize: 13, cursor: 'pointer', fontWeight: 700, color: 'primary.light', px: 1, '&:disabled': { color: 'text.disabled', cursor: 'default' } }}
      >
        Send
      </Link>
    </Box>
  );
}
