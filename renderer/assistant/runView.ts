import { useCallback, useEffect, useState } from 'react';
import { tryBridge } from '../assistantBridge.js';

/** What the bridge adds for a panel's run view; absent from older bridges. */
export interface RunViewApi {
  /** Subscribe to a panel's run view opening (`open`) and closing, with the page it ended on. */
  onRunView?(callback: (view: { panelWebContentsId: number; open: boolean; url?: string }) => void): () => void;
}

/** The run's own session, which its view in a panel works in. */
export const RUN_VIEW_PARTITION = 'assistant-run';

/**
 * Whether the run for the panel `webContentsId` shows its own view over the panel's page, and where that view ended
 * when the run did. `leftAt` stays until the person takes it up or dismisses it, or another run starts.
 */
export function useRunView(webContentsId: number | null): { open: boolean; leftAt: string | null; dismiss: () => void } {
  const [state, setState] = useState<{ open: boolean; leftAt: string | null }>({ open: false, leftAt: null });
  useEffect(() => {
    if (webContentsId == null) return;
    return tryBridge((b) =>
      b.act.onRunView?.((view) => {
        if (view.panelWebContentsId === webContentsId) setState({ open: view.open, leftAt: view.open ? null : (view.url ?? null) });
      }),
    );
  }, [webContentsId]);
  const dismiss = useCallback(() => setState((s) => ({ ...s, leftAt: null })), []);
  return { ...state, dismiss };
}
