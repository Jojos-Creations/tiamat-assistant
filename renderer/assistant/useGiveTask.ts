import { useWorkspace } from 'phonux';
import { useAiAvailable } from '../aiKey.js';
import { openAssistantFor } from './openAssistant.js';

/** What "Give me a task" on web panel `page` does: its Assistant panel opens with the keyboard in the field. Undefined while the Assistant cannot run. */
export function useGiveTask(page: string): (() => void) | undefined {
  const workspace = useWorkspace();
  const available = useAiAvailable();
  if (!available || !workspace) return undefined;
  return () => void openAssistantFor(workspace.panels, page, { focus: true });
}
