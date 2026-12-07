/** Puts the Assistant's screens into the shell's add-on seams: the renderer entry the Browser calls once the Assistant is loaded. */
import { AssistantSettings } from '../AssistantSettings.js';
import { refreshAiKey } from '../aiKey.js';
import { type RendererHost, webLib } from 'tiamat-renderer-host';
import { lendWebLib } from '../../host-lib.js';
import { assistantAccountPerks } from './accountPerks.js';
import { GiveTaskButton } from './GiveTaskButton.js';
import { accountSettings, newPageHint, workspaceSeams } from './seamParts.js';
import { assistantTaskWords } from './taskWords.js';
import { useAskAssistant } from './useAskAssistant.js';
import { useRunPanel } from './useRunPanel.js';

const seams: Parameters<RendererHost['registerSeams']>[0] = {
  ...workspaceSeams,
  runPanels: [{ id: 'assistant', useRunPanel }], footerButtons: [{ id: 'assistant', Component: GiveTaskButton }],
  taskIntents: [{ id: 'assistant', useTask: useAskAssistant, words: assistantTaskWords }],
  newPageHints: [{ id: 'assistant', Component: newPageHint }],
  accountChanged: [{ id: 'assistant', run: () => void refreshAiKey() }],
  accountPerks: [assistantAccountPerks],
  adPlacements: [{
    id: 'loading',
    firstRun: { title: 'A full screen while an adventure loads', detail: 'Shown only while Tiamat is working for you' },
    settings: { label: 'Ad while an adventure loads', detail: "A full-screen ad covers the wait for an adventure's first page. Close it any time; clicking it opens the ad's page in a new space." },
  }],
  termsPoints: [{ id: 'ai', lead: 'I know the Assistant is AI', rest: ', it makes mistakes, and it acts as me where I am signed in.' }],
  settingsSections: [
    { id: 'assistant-account', title: 'Free adventures and AI key', after: 'account', Component: accountSettings },
    { id: 'assistant', title: 'Assistant', Component: AssistantSettings },
  ],
};

/** Registers the Assistant's seams; a test that cleared them calls it again. */
export const registerAssistantSeams = (host: RendererHost): void => {
  lendWebLib(webLib);
  host.registerSeams(seams);
};

export default { id: 'assistant', register: registerAssistantSeams };
