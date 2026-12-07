/** The workspace the run in flight uses, as the shell's workspace-hold seam reads it; AgentWorkspaceGuard keeps it current. */
import type { WorkspaceHold } from 'tiamat-renderer-host';

let hold: WorkspaceHold | null = null;
const listeners = new Set<() => void>();

export function publishHold(next: WorkspaceHold | null): void {
  if (hold?.workspaceId === next?.workspaceId && hold?.inView === next?.inView) return;
  hold = next;
  for (const l of [...listeners]) l();
}

export const readHold = (): WorkspaceHold | null => hold;

export function subscribeHold(changed: () => void): () => void {
  listeners.add(changed);
  return () => void listeners.delete(changed);
}
