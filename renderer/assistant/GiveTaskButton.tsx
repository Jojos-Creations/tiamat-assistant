import * as React from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import AutoAwesomeIcon from '@mui/icons-material/AutoAwesome';
import { useGiveTask } from './useGiveTask.js';

/**
 * "Give me a task" in web panel `panelId`'s footer. Under a page that did not load (`wide`) it takes the footer's spare
 * width and, while the Assistant cannot run, leaves that width empty so the menu stays at the right.
 */
export function GiveTaskButton({ panelId, variant }: { panelId: string; variant: 'wide' | 'compact' }): React.JSX.Element | null {
  const giveTask = useGiveTask(panelId);
  if (!giveTask) return variant === 'wide' ? <Box sx={{ flex: 1 }} /> : null;
  const wide = variant === 'wide';
  return (
    <Button
      size={wide ? undefined : 'small'}
      data-give-task=""
      aria-label="Give me a task"
      startIcon={<AutoAwesomeIcon sx={{ color: 'primary.main' }} />}
      onClick={giveTask}
      sx={wide
        ? { flex: 1, minWidth: 0, justifyContent: 'flex-start', color: 'text.primary', textTransform: 'none', fontSize: 14, borderRadius: 999, border: 1, borderColor: 'divider', px: 1.5 }
        : { color: 'text.primary', textTransform: 'none', fontSize: 14, borderRadius: 999, px: 1.5 }}
    >
      Give me a task
    </Button>
  );
}
