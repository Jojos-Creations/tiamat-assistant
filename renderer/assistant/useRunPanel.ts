import { createElement, useEffect, useState } from 'react';
import { useWorkspace } from 'phonux';
import { cancelRun, useLatestRun, usePendingGoal } from '../actRuns.js';
import { useAiAvailable } from '../aiKey.js';
import { DEFAULT_RUN_CHOICES, type RunChoices } from '../runChoices.js';
import type { RunPanel, RunPanelArgs } from 'tiamat-renderer-host';
import { showRunPanels } from './openAssistant.js';
import { pinState } from './pinState.js';
import { useRunLauncher } from './useRunLauncher.js';
import { useSpreadWhenDone } from './useSpreadWhenDone.js';
import { ActStatusBar } from '../ActStatusBar.js';
import { RunViewLayer } from './RunViewLayer.js';
import { describeWall } from './describeWall.js';

/** What the Assistant gives a web panel: its goal, the run on the page, and the pin, stop, view layer and status bar that follow from it. */
export function useRunPanel(a: RunPanelArgs): RunPanel {
  const { key, panelId, panelTitle, initialGoal, url, currentUrl, webContentsId } = a;
  const workspace = useWorkspace();
  const ai = useAiAvailable();
  const [pendingGoal, setPendingGoal] = useState(
    initialGoal ? { goal: initialGoal.goal, choices: { ...DEFAULT_RUN_CHOICES, allowSecrets: initialGoal.allowSecrets, allowAdult: initialGoal.allowAdult } } : null,
  );
  const run = useLatestRun(key);
  const requestedGoal = usePendingGoal(key);
  useRunLauncher({ key, ai, url, currentUrl, webContentsId, pendingGoal, setPendingGoal, requestedGoal });
  const running = run?.phase === 'browsing';
  // A run's own reading of the page wins while it has one: the address follows the run.
  const headerUrl = run?.receipt.at(-1)?.digestSummary.url ?? currentUrl ?? null;
  const { pinned, toggleThisPin } = pinState(key, run, running, headerUrl, panelTitle);
  // A run opens its Assistant panel beside this panel, and its digest when it ends with pinned pages.
  useEffect(() => {
    if (run && workspace) showRunPanels(workspace, run, panelId);
  }, [run, workspace, panelId]);
  useSpreadWhenDone(run);
  return {
    running,
    headerUrl,
    pinned: running ? pinned : null,
    toggleThisPin,
    stop: running ? cancelRun : undefined,
    withGoal: ai === true,
    submitGoal: (goal, choices) => setPendingGoal({ goal, choices: { ...DEFAULT_RUN_CHOICES, ...(choices as Partial<RunChoices>) } }),
    viewLayer: (p) => createElement(RunViewLayer, p),
    statusBar: createElement(ActStatusBar, { receipt: run?.receipt ?? [], phase: run?.phase, notice: describeWall(run?.wall ?? null) }),
  };
}
