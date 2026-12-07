/**
 * Marks the workspace the Assistant is using while its run is in flight: a cover over the row that takes every click and keystroke,
 * so the person cannot change the pages under the run; the run's own Assistant panel stays usable through a hole in it (coverHole).
 * A banner says so, with a large Cancel button, whenever the panel's own Stop is out of reach: two ways to stop side by side only
 * hide the panel. While the run asks, the banner says a question waits, for the whole ask. While the run waits for the person to sign in or pass a check, the cover lifts and the banner says what it waits for.
 */
import * as React from 'react';
import Box from '@mui/material/Box';
import { alpha } from '@mui/material/styles';
import type { WorkspaceColumnHandle } from 'phonux';
import { usePayPause } from '../assistant/payPause.js';
import { useAssistantShortcut } from '../assistant/useAssistantShortcut.js';
import { AGENT_WORKSPACE_STRINGS, AgentWorkspaceBanner, useStopInReach } from './AgentWorkspaceBanner.js';
import { useAgentWorkspace, waitsOnPerson } from './agentWorkspace.js';
import { staysUsable, useCoverHole } from './coverHole.js';
import { useTaskEndCue } from '../taskCue/useTaskEndCue.js';
import { assistantOf } from './holdRow.js';
import { publishHold } from './holdFeed.js';

export { AGENT_WORKSPACE_STRINGS } from './AgentWorkspaceBanner.js';

export function AgentWorkspaceGuard({ column }: { column: WorkspaceColumnHandle }): React.JSX.Element | null {
  const agent = useAgentWorkspace(column);
  const cover = React.useRef<HTMLDivElement>(null);
  const locked = agent !== null && agent.inView && !waitsOnPerson(agent.run);
  const workspaceId = agent?.workspaceId;
  const pageId = agent?.run.panelId;
  useCoverHole(cover, pageId, locked);
  const stopInReach = useStopInReach(pageId, locked);
  const asking = usePayPause() !== null;
  useAssistantShortcut(column);
  useTaskEndCue(column);
  React.useEffect(() => {
    publishHold(agent ? { workspaceId: agent.workspaceId, inView: agent.inView } : null);
    return () => publishHold(null);
  }, [agent?.workspaceId, agent?.inView]);

  // Focus inside the locked row would let keys reach its pages, so it is sent to the cover instead, or to the card
  // while the run asks: the cover is out of the Tab order, and from the card the next Tab reaches its answers.
  React.useEffect(() => {
    if (!locked || workspaceId === undefined) return;
    const cell = (): Element | null => document.querySelector(`[data-workspace-id="${CSS.escape(workspaceId)}"]`);
    const guard = (target: EventTarget | null): void => {
      if (!(target instanceof Element) || !cell()?.contains(target) || staysUsable(target, pageId)) return;
      const card = asking && pageId !== undefined ? assistantOf(pageId)?.querySelector<HTMLElement>('[data-assistant-pause]') : null;
      (card ?? cover.current)?.focus({ preventScroll: true });
    };
    guard(document.activeElement);
    const onFocus = (event: FocusEvent): void => guard(event.target);
    document.addEventListener('focusin', onFocus, true);
    return () => document.removeEventListener('focusin', onFocus, true);
  }, [locked, workspaceId, pageId, asking]);

  if (!agent || !agent.inView) return null;
  const waiting = waitsOnPerson(agent.run);
  return (
    <>
      {locked && (
        <Box
          ref={cover}
          data-agent-workspace-cover=""
          tabIndex={-1}
          aria-label={AGENT_WORKSPACE_STRINGS.working}
          onKeyDown={(event) => {
            if (event.key !== 'Tab') event.preventDefault();
          }}
          sx={{
            position: 'fixed',
            left: 0,
            right: 0,
            top: 'var(--row-above, 0px)',
            bottom: 'var(--row-below, 0px)',
            zIndex: (theme) => theme.zIndex.modal - 2,
            cursor: 'not-allowed',
            outline: 'none',
            boxShadow: (theme) => `inset 0 0 0 2px ${alpha(theme.palette.secondary.main, 0.85)}, inset 0 0 28px 8px ${alpha(theme.palette.secondary.main, 0.5)}`,
            bgcolor: (theme) => (theme.palette.mode === 'dark' ? 'rgba(0,0,0,0.12)' : 'rgba(255,255,255,0.12)'),
          }}
        />
      )}
      {/* Stop is looked for only under the cover, so a run that waits for the person always shows the banner. An ask keeps it
          steady: whether the card's Stop takes a press changes with every scroll and resize while the person reads. */}
      {(asking || !stopInReach) && <AgentWorkspaceBanner waiting={waiting} pageId={pageId} />}
    </>
  );
}
