import * as React from 'react';
import { useContext, useEffect, useRef } from 'react';
import { AppWorkspaceContext } from 'tiamat-renderer-host';
import Box from '@mui/material/Box';
import AutoAwesomeIcon from '@mui/icons-material/AutoAwesome';
import { definePanel, PanelFrame, useWorkspace, type PanelViewProps } from 'phonux';
import { PanelShell } from 'tiamat-renderer-host';
import { withPanelKind } from 'tiamat-renderer-host';
import { describeActStatus, lastRunIssue } from './ActStatusBar.js';
import { endMoneyMode, useActRuns, type ActRun } from './actRuns.js';
import { MONEY_RING_SX, MoneyModeBar } from './terms/MoneyModeBar.js';
import { AssistantFooter } from './assistant/AssistantFooter.js';
import { AssistantRun, StopButton } from './assistant/AssistantRun.js';
import { Unpaused } from './assistant/PauseCard.js';
import { isPauseNotice } from '../act/pay-step.js';
import { ASSISTANT_TEMPLATE_ID, assistantPageOf, noteAssistant, setComposerChoices, useComposer } from './assistant/pageAssistants.js';

export { AssistantButton } from './assistant/AssistantButton.js';
export { ASSISTANT_TEMPLATE_ID };
import { openRunDigest } from './RunDigestPanel.js';
import { needsSignIn } from './SignInPrompt.js';
import { SIGN_IN_REQUIRED_MESSAGE } from '../act/allowance-messages.js';
import { useAiAvailable } from './aiKey.js';
import { DISCLOSURE, RunChoiceSwitches } from './runChoices.js';
import { PanelDisclosure } from './recordings/RecordingLine.js';
import { describeWall } from './assistant/describeWall.js';
import { useDraftMatches } from './assistant/composerDraft.js';
import { OtherPagesBox } from './OtherPagesBox.js';
import { NamedSitesBox } from './NamedSitesBox.js';
import { SiteGuardSwitch } from './SiteGuardSwitch.js';
import { mentionsOpenPages } from './openPagesHint.js';
import { useOtherPages } from 'tiamat-renderer-host';

/** What a run's last line says: the wall it waits on, the outcome, or nothing while it works. */
export function describeRunOutcome(run: ActRun): string | null {
  const wall = describeWall(run.wall);
  if (wall) return wall;
  if (run.phase === 'browsing') return null;
  if (needsSignIn(run)) return SIGN_IN_REQUIRED_MESSAGE;
  // A run that ended at the pause before paying says so in its own words, whatever else ended it.
  const notice = run.receipt.at(-1)?.notice;
  if (notice !== undefined && isPauseNotice(notice)) return notice;
  const ended = run.receipt.at(-1)?.stuckReason;
  if (run.phase === 'stuck' && (ended === 'cap' || ended === 'timeout')) {
    return run.mode === 'fast' ? 'Stuck — out of steps. Accurate has more, for lists and comparisons' : 'Stuck — out of steps';
  }
  const walled = run.phase === 'stuck' ? run.receipt.at(-1)?.wallKind : undefined;
  if (walled) return walled === 'login' ? 'Stuck — the page wants a sign-in' : 'Stuck — the page is checking for a bot';
  return describeActStatus(run.phase, run.phase === 'stuck' ? lastRunIssue(run.receipt) : undefined);
}

/**
 * The Assistant panel of one page: every task given for that page, each with what was asked, its steps and its answer,
 * and Stop while one works. The field for the next task is the panel's footer (AssistantFooter).
 */
function AssistantView({ panel, handle }: PanelViewProps) {
  const workspace = useWorkspace();
  const available = useAiAvailable();
  const page = assistantPageOf(panel);
  const runs = useActRuns().filter((run) => run.panelId === page);
  const composer = useComposer(handle.id);
  const otherPages = useOtherPages(useContext(AppWorkspaceContext), page ?? '');
  const mentionsPages = useDraftMatches(handle.id, mentionsOpenPages);
  const feedRef = useRef<HTMLDivElement | null>(null);

  // The panel exists only while there is a key, and only for a page: clearing the key in Settings closes it, and so does
  // coming back from a saved workspace as the one Assistant panel that had no page of its own.
  // Deferred: closing flushes the row synchronously, which React refuses inside an effect.
  useEffect(() => {
    if (available !== false && page !== null) return;
    const timer = setTimeout(() => handle.close('code'), 0);
    return () => clearTimeout(timer);
  }, [available, page, handle]);

  useEffect(() => (page ? noteAssistant(page, handle.id) : undefined), [page, handle.id]);

  const last = runs.at(-1);
  const steps = last?.receipt.length ?? 0;
  // The feed's own scrollTop, not scrollIntoView: that also scrolls the column, which slides the spaces out from under it when the run's space is away.
  useEffect(() => {
    const feed = feedRef.current;
    if (feed) feed.scrollTop = feed.scrollHeight;
  }, [runs.length, steps, last?.phase]);

  const running = last?.phase === 'browsing';
  const moneyMode = running && last?.money === true;
  // Beside the run's own page while it is still open, else beside the Assistant.
  const openDigest = (run: ActRun) => {
    if (!workspace) return;
    const target = workspace.panels.get(run.panelId);
    openRunDigest(workspace, run, target && target.getState().status !== 'closed' ? run.panelId : handle.id);
  };

  return (
    <PanelShell panel={panel} title="Assistant" plain>
      <PanelFrame data-assistant-panel="" data-assistant-page={page ?? ''} sx={{ display: 'flex', flexDirection: 'column', gap: 1, py: 'var(--panel-chrome-inset, 0px)', ...(moneyMode ? MONEY_RING_SX : {}) }}>
        {moneyMode && last ? <MoneyModeBar onTurnOff={() => endMoneyMode(last.id)} /> : null}
        <Box ref={feedRef} data-assistant-list="" sx={{ flex: 1, minHeight: 0, overflowY: 'auto', p: 1.5, display: 'flex', flexDirection: 'column', gap: 2 }}>
          {runs.length === 0 ? (
            <Box sx={{ m: 'auto', textAlign: 'center', fontSize: 13, color: 'text.disabled', px: 2 }}>
              Tell me what to do on this page, and I'll do it for you.
            </Box>
          ) : (
            runs.map((run) => <AssistantRun key={run.id} run={run} outcome={describeRunOutcome(run)} onOpenDigest={openDigest} />)
          )}
        </Box>
        {running ? (
          <Box sx={{ display: 'flex', flexDirection: 'column', pb: 1.5 }}>
            <Unpaused><StopButton /></Unpaused>
          </Box>
        ) : (
          <>
            <PanelDisclosure text={DISCLOSURE} />
            <SiteGuardSwitch page={page} />
            <NamedSitesBox assistantId={handle.id} page={page} removed={composer.choices.removedSites ?? []} onChange={(removedSites) => setComposerChoices(handle.id, { ...composer.choices, removedSites })} />
            <OtherPagesBox
              pages={otherPages}
              ticked={composer.choices.readPages ?? []}
              hint={mentionsPages}
              onChange={(readPages) => setComposerChoices(handle.id, { ...composer.choices, readPages })}
            />
            <RunChoiceSwitches value={composer.choices} onChange={(next) => setComposerChoices(handle.id, next)} />
          </>
        )}
      </PanelFrame>
    </PanelShell>
  );
}

/** One Assistant panel per page: it opens beside the page it works on (openAssistant), never from "+". */
export const assistantTemplate = withPanelKind(
  definePanel({
    id: ASSISTANT_TEMPLATE_ID,
    view: AssistantView,
    footer: AssistantFooter,
    settings: {
      title: 'Assistant',
      multiple: true,
      hostCreatable: false,
    },
  }),
  { thumbnailIcon: <AutoAwesomeIcon /> },
);
