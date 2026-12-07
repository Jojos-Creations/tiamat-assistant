import * as React from 'react';
import Box from '@mui/material/Box';
import { RECORDINGS as T } from './recordingsStrings.js';
import { useRecordingKeepDays } from './useRecordingKeepDays.js';

type LineSx = React.ComponentProps<typeof Box>['sx'];

/** One line saying pictures of each step are kept, drawn only once recording is known to be on. */
export function RecordingLine({ sx }: { sx?: LineSx }): React.JSX.Element | null {
  const days = useRecordingKeepDays();
  if (!days) return null;
  return (
    <Box data-recording-line="" sx={sx}>
      {T.goalLine(days)}
    </Box>
  );
}

/** What a goal field says about where page content goes, with the recording line after it. */
export function PanelDisclosure({ text }: { text: string }): React.JSX.Element {
  const sx = { mx: 1.5, fontSize: 11, color: 'text.secondary' } as const;
  return (
    <>
      <Box data-run-disclosure="" sx={sx}>
        {text}
      </Box>
      <RecordingLine sx={{ ...sx, mt: 0.5 }} />
    </>
  );
}
