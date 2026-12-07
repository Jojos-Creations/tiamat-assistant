import * as React from 'react';
import IconButton from '@mui/material/IconButton';
import AutoAwesomeIcon from '@mui/icons-material/AutoAwesome';
import type { WorkspaceHandle } from 'phonux';
import { AppWorkspaceContext } from 'tiamat-renderer-host';
import { useAiAvailable } from '../aiKey.js';
import { commandPanel } from 'tiamat-renderer-host';
import { SignInPrompt } from '../SignInPrompt.js';
import { WEB_VIEW, openNewPage } from 'tiamat-renderer-host';
import { openAssistantFor } from './openAssistant.js';
import { assistantChordLabel } from './useAssistantShortcut.js';

/** Whether web panel `id` shows a site: one still on the new page has nothing for the Assistant to work on. */
const showsSite = (id: string): boolean => document.querySelector(`[data-extra-webview][data-panel-id="${CSS.escape(id)}"] webview`) !== null;

/** The page in `workspace` the person is on: the one they last used, else the first that shows a site. Null when none does. */
export function currentPage(workspace: WorkspaceHandle): string | null {
  const live = workspace.panels
    .getSnapshot()
    .panels.filter((p) => p.status === 'live' && p.templateId === WEB_VIEW && showsSite(p.id))
    .sort((a, b) => (a.index ?? Number.MAX_SAFE_INTEGER) - (b.index ?? Number.MAX_SAFE_INTEGER));
  const used = commandPanel({ command: 'find', webContentsId: null });
  return live.find((p) => p.id === used)?.id ?? live[0]?.id ?? null;
}

/** Opens the Assistant for the page the person is on with the keyboard in its field; with no such page, a new page, whose field takes a task. */
export function assistantForCurrentPage(workspace: WorkspaceHandle): void {
  const page = currentPage(workspace);
  if (page === null) return void openNewPage(workspace).show('person');
  openAssistantFor({ get: (id) => workspace.panels.get(id), addPanel: (t, o) => workspace.addPanel(t, o) }, page, { focus: true });
}

/**
 * History's header button for the Assistant; it renders nothing until adventures can run (a key, or free adventures).
 * It also carries the sign-in pop-up: a dialog needs no place of its own, and this is mounted whenever adventures can run.
 */
export function AssistantButton() {
  const workspace = React.useContext(AppWorkspaceContext);
  const available = useAiAvailable();
  if (!available) return null;
  return (
    <>
      <SignInPrompt />
      <IconButton
        size="small"
        aria-label="Assistant"
        aria-keyshortcuts="Alt+A"
        title={`Assistant (${assistantChordLabel()})`}
        data-assistant-button=""
        onClick={() => workspace && assistantForCurrentPage(workspace)}
        sx={{ color: 'common.white' }}
      >
        <AutoAwesomeIcon fontSize="small" />
      </IconButton>
    </>
  );
}
