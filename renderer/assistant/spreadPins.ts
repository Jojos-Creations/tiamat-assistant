import type { WorkspaceColumnHandle } from 'phonux';
import { whenWorkspaceReady } from '../whenWorkspaceReady.js';
import { pinWhenDrawn } from 'tiamat-renderer-host';
import type { ActRun } from '../actRuns.js';
import { WEB_VIEW } from 'tiamat-renderer-host';

const spread = new Set<string>();
let opened = 0;
const NAME_CHARS = 40;

/**
 * Once `run` has ended after the Assistant asked to spread its pins, opens each pinned page in a new workspace of its own, in pin order
 * below the run's workspace, with the page pinned there. A run spreads once; the current workspace does not change.
 */
export async function spreadPinsWhenDone(column: WorkspaceColumnHandle, run: ActRun): Promise<void> {
  if (run.phase === 'browsing' || !run.spread || run.pins.length === 0 || spread.has(run.uid)) return;
  spread.add(run.uid);
  const from = column.workspaces.findIndex((w) => w.panels.get(run.panelId) !== undefined);
  let index = (from >= 0 ? from : column.current) + 1;
  for (const pin of run.pins) {
    const name = (pin.title.trim() || new URL(pin.url).hostname).slice(0, NAME_CHARS);
    const workspace = column.addWorkspace({ index: index++, name });
    if (!(await whenWorkspaceReady(workspace))) {
      column.removeWorkspace(workspace);
      continue;
    }
    // A panel of a `multiple` template opened from code needs its own id.
    const id = `spread-${Date.now().toString(36)}-${++opened}`;
    workspace.addPanel(WEB_VIEW, { id, params: { url: pin.url } });
    await pinWhenDrawn(workspace, id);
  }
}
