import type { WorkspaceHandle } from 'phonux';

/** How long a new workspace gets to be drawn before the caller gives up on it. */
const READY_TIMEOUT_MS = 3000;

/** True once `workspace` is ready; false if it is disposed or does not get there in time. A new workspace is ready only after the column has drawn it. */
export function whenWorkspaceReady(workspace: WorkspaceHandle): Promise<boolean> {
  if (workspace.status === 'ready') return Promise.resolve(true);
  return new Promise((resolve) => {
    let stop = (): void => undefined;
    const timer = setTimeout(() => finish(false), READY_TIMEOUT_MS);
    const finish = (ready: boolean): void => {
      clearTimeout(timer);
      stop();
      resolve(ready);
    };
    stop = workspace.panels.subscribe(() => {
      if (workspace.status === 'ready') finish(true);
      else if (workspace.status === 'disposed') finish(false);
    });
  });
}
