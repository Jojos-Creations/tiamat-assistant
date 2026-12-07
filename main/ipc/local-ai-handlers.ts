/**
 * IPC for AI servers already running on this computer: `local-ai:find|use`. Finding them only talks to 127.0.0.1;
 * using one saves it in the keyring like a company key, with no key in it, so the active-key switch covers it.
 */
import type { HostIpc } from '../../host-types.js';
import { findLocalAi, isLocalAiServer, LOCAL_AI_KEY, probeLocalAi, type FoundLocalAi, type LocalAiServer } from '../../act/local-ai.js';
import type { AiKeyring } from '../electron/ai-keyring.js';

export interface LocalAiHandlersDeps {
  keyring: () => AiKeyring;
  /** Pushes the keyring's active entry into the acting loop; called after every change. */
  apply: () => void;
  /** Stands in for the loopback servers in tests. */
  fetchImpl?: typeof fetch;
}

export type UseLocalAiResult = { used: true; server: LocalAiServer; model: string } | { used: false; message: string };

export function registerLocalAiHandlers(ipcMain: HostIpc, deps: LocalAiHandlersDeps): void {
  ipcMain.handle('local-ai:find', (): Promise<FoundLocalAi[]> => findLocalAi(deps.fetchImpl));

  // Probes again rather than trusting the renderer's list, so a server that stopped since is never saved.
  ipcMain.handle('local-ai:use', async (_e, rawServer: unknown, rawModel: unknown): Promise<UseLocalAiResult> => {
    if (!isLocalAiServer(rawServer)) return { used: false, message: 'Unknown AI app.' };
    const found = await probeLocalAi(rawServer, deps.fetchImpl);
    if (!found) return { used: false, message: 'That AI app is not answering. Open it and try again.' };
    const model = typeof rawModel === 'string' && found.models.some((m) => m.id === rawModel) ? rawModel : found.picked;
    if (!model) return { used: false, message: `${found.name} has no model that can run the Assistant. Download a chat model in it first.` };
    const keyring = deps.keyring();
    keyring.save(rawServer, LOCAL_AI_KEY, model);
    keyring.activate(rawServer);
    deps.apply();
    return { used: true, server: rawServer, model };
  });
}
