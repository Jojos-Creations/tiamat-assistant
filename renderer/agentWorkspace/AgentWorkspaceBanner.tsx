/** The banner over the workspace the Assistant is using: what it is doing there, and a large Cancel. */
import * as React from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Paper from '@mui/material/Paper';
import Typography from '@mui/material/Typography';
import SmartToyIcon from '@mui/icons-material/SmartToy';
import { cancelRun } from '../actRuns.js';
import { usePayPause } from '../assistant/payPause.js';
import { useBesidePanel } from './besidePanel.js';
import { useAboveFullscreen } from './stopOnTop.js';

export const AGENT_WORKSPACE_STRINGS = {
  working: 'The Assistant is using this space',
  waiting: 'The Assistant is waiting for you to sign in or finish the check on its page',
  asking: 'The Assistant has a question for you in its tab',
  askingHint: 'Answer it there, or Cancel to stop the task with nothing pressed.',
  hint: 'Cancel to use it again. You can ask the Assistant to start over any time.',
  cancel: 'Cancel',
} as const;

export { inReach, useStopInReach } from './stopOnTop.js';

export function AgentWorkspaceBanner({ waiting, pageId }: { waiting: boolean; pageId?: string }): React.JSX.Element {
  const lifted = React.useRef<HTMLDivElement>(null);
  useAboveFullscreen(lifted);
  const asking = usePayPause() !== null;
  const left = useBesidePanel(lifted, asking ? pageId : undefined);
  return (
    <Paper
      ref={lifted}
      role="status"
      elevation={6}
      data-agent-workspace-banner={asking ? 'asking' : waiting ? 'waiting' : 'working'}
      sx={{
        position: 'fixed',
        top: 'calc(var(--row-above, 0px) + 12px)',
        left: left ?? '50%',
        transform: 'translateX(-50%)',
        // In the top layer the browser would centre it with its own insets and margin.
        right: 'auto',
        bottom: 'auto',
        m: 0,
        overflow: 'visible',
        zIndex: (theme) => theme.zIndex.modal - 1,
        maxWidth: 'calc(100vw - 32px)',
        display: 'flex',
        alignItems: 'center',
        gap: 1.5,
        pl: 2,
        pr: 1,
        py: 1,
        borderRadius: 999,
        border: 2,
        borderColor: 'secondary.main',
      }}
    >
      <SmartToyIcon sx={{ color: 'secondary.main' }} />
      <Box sx={{ minWidth: 0 }}>
        <Typography sx={{ fontSize: 14, fontWeight: 600 }}>{asking ? AGENT_WORKSPACE_STRINGS.asking : waiting ? AGENT_WORKSPACE_STRINGS.waiting : AGENT_WORKSPACE_STRINGS.working}</Typography>
        <Typography sx={{ fontSize: 12, color: 'text.secondary' }}>{asking ? AGENT_WORKSPACE_STRINGS.askingHint : AGENT_WORKSPACE_STRINGS.hint}</Typography>
      </Box>
      <Button variant="contained" color="error" size="large" data-agent-workspace-cancel="" onClick={cancelRun} sx={{ flexShrink: 0, borderRadius: 999, px: 3, fontWeight: 700 }}>
        {AGENT_WORKSPACE_STRINGS.cancel}
      </Button>
    </Paper>
  );
}

