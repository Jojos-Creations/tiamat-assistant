/** Opens the Assistant panel of a page: one per page, beside it. */
import type { JsonValue, ViewWorkspace, WorkspaceHandle } from 'phonux';
import type { ActRun } from '../actRuns.js';
import { openDigestWhenDone } from '../RunDigestPanel.js';
import { ASSISTANT_TEMPLATE_ID, assistantFor, focusComposer, noteAssistant, type AssistantParams } from './pageAssistants.js';

/** The part of a workspace this needs; a view's workspace and the app's own handle both give it. */
export interface AssistantHost {
  get: ViewWorkspace['panels']['get'];
  addPanel: WorkspaceHandle['addPanel'];
}

// A panel id is at most 48 characters, so it is not built from the page's id.
let opens = 0;

/**
 * Shows the Assistant panel of web panel `page`: the one already open for it, else a new one to the right of the page.
 * With `focus`, the keyboard goes to its field. Returns the Assistant panel's id.
 */
export function openAssistantFor(panels: AssistantHost, page: string, options: { focus?: boolean; source?: 'code' | 'person' } = {}): string {
  const source = options.source ?? 'person';
  const existing = assistantFor(page);
  const handle = existing ? panels.get(existing) : undefined;
  let id: string;
  if (handle && handle.getState().status !== 'closed') {
    handle.show(source);
    id = handle.id;
  } else {
    const params: AssistantParams = { page };
    const opened = panels.addPanel(ASSISTANT_TEMPLATE_ID, { id: `assistant-${Date.now().toString(36)}-${++opens}`, params: params as unknown as JsonValue });
    noteAssistant(page, opened.id);
    opened.place({ anchor: { panel: page, position: 'right' } });
    opened.show(source);
    id = opened.id;
  }
  if (options.focus) focusComposer(id);
  return id;
}

const shown = new Set<string>();

/**
 * What a page does for its run: the Assistant panel opens beside it when the run starts, and the digest when it ends with
 * pinned pages. A page that remounts mid-run does not bring back a panel the person closed.
 */
export function showRunPanels(workspace: ViewWorkspace, run: ActRun, anchor: string): void {
  if (!shown.has(run.uid)) {
    shown.add(run.uid);
    openAssistantFor(workspace.panels, run.panelId, { source: 'code' });
  }
  openDigestWhenDone(workspace, run, anchor);
}
