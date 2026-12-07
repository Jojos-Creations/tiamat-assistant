import { useCallback, useContext, useEffect } from 'react';
import { AppWorkspaceContext } from 'tiamat-renderer-host';
import { openPagesBeside, webviewsOf } from 'tiamat-renderer-host';
import { beginFirstPageLoad, endFirstPageLoad } from 'tiamat-renderer-host';
import { startRun, takeRequest } from '../actRuns.js';
import type { RunChoices } from '../runChoices.js';

interface PendingGoal {
  goal: string;
  choices: RunChoices;
}

/** Starts the goals a panel is waiting to run (from its params or its Assistant panel) once its webview exists; returns the starter. */
export function useRunLauncher({ key, ai, url, currentUrl, webContentsId, pendingGoal, setPendingGoal, requestedGoal }: {
  key: string;
  ai: boolean | null;
  url: string | null;
  currentUrl: string | null;
  webContentsId: number | null;
  pendingGoal: PendingGoal | null;
  setPendingGoal: (goal: PendingGoal | null) => void;
  requestedGoal: unknown;
}) {
  const workspace = useContext(AppWorkspaceContext);
  // The other pages are gathered when the run starts, so it reads the workspace as the person left it.
  const runAct = useCallback(
    (goal: string, startUrl: string, target: number, choices: RunChoices) => startRun(key, goal, startUrl, target, choices, openPagesBeside(workspace, key), webviewsOf(choices.readPages ?? [])),
    [key, workspace],
  );

  // A goal waits for this panel's webview, so the run acts on the visible page rather than a hidden window.
  // Without a key the goal is dropped: the AI views are hidden, so nothing could show the run.
  useEffect(() => {
    if (ai === null || !currentUrl || webContentsId == null) return;
    const request = pendingGoal ?? (requestedGoal ? takeRequest(key) : null);
    if (pendingGoal) setPendingGoal(null);
    if (request && ai) runAct(request.goal, currentUrl, webContentsId, request.choices);
  }, [ai, pendingGoal, requestedGoal, currentUrl, webContentsId, key, runAct]);

  // A goal that waits on a page still loading is an adventure starting: the loading ad, when on, covers it until then.
  useEffect(() => {
    if (pendingGoal && url) beginFirstPageLoad(key);
  }, [pendingGoal, url, key]);
  useEffect(() => () => endFirstPageLoad(key), [key]);
  return runAct;
}
