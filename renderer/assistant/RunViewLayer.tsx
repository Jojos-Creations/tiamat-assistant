import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import { LiveWebview } from 'tiamat-renderer-host';
import { RUN_VIEW_PARTITION, useRunView } from './runView.js';

/**
 * What a panel shows of a signed-out run: the run's own view stacked over the panel's page, which the person's session
 * never loads for the run. When the run ends the view goes, the panel's page is as the person left it, and a button
 * offers the page the run ended on.
 */
export function RunViewLayer({ webContentsId, preloadPath, onGuestSize, openHere }: {
  webContentsId: number | null;
  preloadPath: string | null | undefined;
  onGuestSize: (webContentsId: number, width: number, height: number) => void;
  openHere: (url: string) => void;
}) {
  const { open, leftAt, dismiss } = useRunView(webContentsId);
  if (open && preloadPath !== undefined) {
    return (
      <Box data-run-view="" sx={{ position: 'absolute', inset: 0, zIndex: 4, bgcolor: 'background.paper', display: 'flex', flexDirection: 'column' }}>
        <LiveWebview src="about:blank" partition={RUN_VIEW_PARTITION} preloadPath={preloadPath} onGuestSize={onGuestSize} />
      </Box>
    );
  }
  if (!leftAt) return null;
  return (
    <Box data-run-view-left="" sx={{ position: 'absolute', top: 8, left: 8, right: 8, zIndex: 5, display: 'flex', justifyContent: 'center' }}>
      <Button
        variant="contained"
        size="small"
        onClick={() => {
          openHere(leftAt);
          dismiss();
        }}
      >
        Open this page here
      </Button>
    </Box>
  );
}
