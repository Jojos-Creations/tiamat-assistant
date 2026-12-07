/**
 * IPC for the AI key box: `keys:list|save|activate|remove`. A key crosses from the renderer once, inside `save`, and
 * never comes back; `list` answers with the company, the last four characters and which key is active.
 */
import type { HostIpc } from '../../host-types.js';
import { checkAiKey, companyInfo, detectCompany, isAdminKey, isAiCompany, pickModel, type AiCompany } from '../../act/ai-keys.js';
import type { AiKeyring } from '../electron/ai-keyring.js';

/** What the key handlers need from the main process. */
export interface AiKeyHandlersDeps {
  keyring: () => AiKeyring;
  /** Pushes the keyring's active key into the acting loop; called after every change. */
  apply: () => void;
  /** Stands in for the network in tests. */
  fetchImpl?: typeof fetch;
}

/** What `keys:save` answers; `saved: false` carries the sentence the box shows. */
export type SaveKeyResult = { saved: true; company: AiCompany } | { saved: false; message: string };

/** Registers the four `keys:` channels on the host-only IPC; a key is saved only after its company accepts it. */
export function registerAiKeyHandlers(ipcMain: HostIpc, deps: AiKeyHandlersDeps): void {
  ipcMain.handle('keys:list', () => deps.keyring().list());

  // Checks first, so a key the company refuses is never stored.
  ipcMain.handle('keys:save', async (_e, rawKey: unknown, rawCompany: unknown): Promise<SaveKeyResult> => {
    const key = typeof rawKey === 'string' ? rawKey.trim() : '';
    if (!key) return { saved: false, message: 'Paste a key first.' };
    if (isAdminKey(key)) return { saved: false, message: 'That is an admin key, which can manage billing. Make an ordinary API key and paste that instead.' };
    const company = isAiCompany(rawCompany) ? rawCompany : detectCompany(key)[0];
    if (!company) return { saved: false, message: 'Pick the company this key is from.' };
    if (companyInfo(company).local) return { saved: false, message: 'An AI on this computer needs no key. Pick it under "AI on this computer" instead.' };
    const check = await checkAiKey(company, key, deps.fetchImpl);
    if (!check.ok) return { saved: false, message: check.message };
    const model = pickModel(company, check.models); // null when no offered model has a known price: a spend limit needs one
    if (!model) return { saved: false, message: `Tiamat Browser doesn't know the prices of ${companyInfo(company).name}'s current models yet. Update Tiamat Browser and try again.` };
    deps.keyring().save(company, key, company === 'anthropic' ? undefined : model);
    deps.apply();
    return { saved: true, company };
  });

  ipcMain.handle('keys:activate', (_e, company: unknown) => {
    if (!isAiCompany(company)) throw new Error('Unknown company');
    deps.keyring().activate(company);
    deps.apply();
  });

  ipcMain.handle('keys:remove', (_e, company: unknown) => {
    if (!isAiCompany(company)) throw new Error('Unknown company');
    deps.keyring().remove(company);
    deps.apply();
  });
}
