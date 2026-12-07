/** The Assistant's pieces of the shell's seams that are more than one line. */
import { AssistantButton, assistantTemplate } from '../AssistantPanel.js';
import { digestTemplate } from '../RunDigestPanel.js';
import { FreeAdventuresSection } from '../FreeAdventuresSection.js';
import { KeyBox } from '../KeyBox.js';
import { IfAddon } from 'tiamat-renderer-host';
import { useAiAvailable } from '../aiKey.js';
import { NEW_PAGE_STRINGS } from 'tiamat-renderer-host';
import { ASSISTANT_TASK_HINT } from './taskWords.js';
import type { AddonSeams } from 'tiamat-renderer-host';
import { AgentWorkspaceGuard } from '../agentWorkspace/AgentWorkspaceGuard.js';
import { readHold, subscribeHold } from '../agentWorkspace/holdFeed.js';
import { spaceCues, subscribe as subscribeCues } from '../taskCue/spaceCues.js';
import { TASK_CUE_STRINGS } from '../taskCue/taskCueMessage.js';

export const accountSettings = () => <IfAddon id="assistant"><FreeAdventuresSection /><KeyBox /></IfAddon>;
export const newPageHint = () => <>{useAiAvailable() === true ? ASSISTANT_TASK_HINT : NEW_PAGE_STRINGS.hint}</>;

/** What the Assistant puts on workspaces and the space row: the workspace its run uses, the cover over it, and the dot on a pill. */
export const workspaceSeams: Pick<AddonSeams, 'workspaceHolds' | 'shellOverlays' | 'pillCues' | 'panelTemplates' | 'leadButtons'> = {
  workspaceHolds: [{ id: 'assistant', read: readHold, subscribe: subscribeHold }],
  shellOverlays: [{ id: 'assistant', Component: AgentWorkspaceGuard }],
  pillCues: [{ id: 'assistant', read: (spaceId) => spaceCues().get(spaceId), subscribe: subscribeCues, say: (cue) => (cue === 'needs' ? TASK_CUE_STRINGS.pillNeeds : TASK_CUE_STRINGS.pillDone) }],
  panelTemplates: [assistantTemplate, digestTemplate],
  leadButtons: [{ id: 'assistant', Component: AssistantButton }],
};
