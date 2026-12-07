/**
 * IPC for free adventures: `allowance:status`, `:sign-in` (also the answer after a Tiamat sign-in), `:email-start`,
 * `:email-finish`, `:sign-out`, and for learning from adventures `:outcome`, `:report` and `:share-domains`. The
 * session never reaches the renderer, and the renderer's arguments are checked before use.
 */
import type { HostIpc } from '../../host-types.js';

type Status = { configured: boolean; signedIn: boolean; adventuresLeft: number | null; providers: string[]; shareDomains?: boolean };

export interface AllowanceHandlersDeps {
  status(): Promise<Status>;
  signIn(provider: 'apple' | 'google' | 'tiamat-keep' | 'tiamat-separate'): Promise<string | void>;
  emailStart(email: string): Promise<void>;
  emailFinish(email: string, code: string): Promise<void>;
  signOut(): void;
  /** Validated again in the main process: only fields the server counts are sent. */
  outcome(summary: unknown, startUrl: unknown): Promise<void>;
  report(report: unknown): Promise<void>;
  setShareDomains(on: boolean): void;
}

const text = (v: unknown, max: number): string => {
  if (typeof v !== 'string' || v.length === 0 || v.length > max) throw new Error('Invalid sign-in details.');
  return v;
};

export function registerAllowanceHandlers(ipcMain: HostIpc, deps: AllowanceHandlersDeps): void {
  ipcMain.handle('allowance:status', () => deps.status());
  ipcMain.handle('allowance:sign-in', async (_e, provider: unknown) => {
    if (provider !== 'apple' && provider !== 'google' && provider !== 'tiamat-keep' && provider !== 'tiamat-separate') throw new Error('Unknown sign-in provider.');
    const note = await deps.signIn(provider);
    return note ? { ...(await deps.status()), codeMessage: note } : deps.status();
  });
  ipcMain.handle('allowance:email-start', (_e, email: unknown) => deps.emailStart(text(email, 254)));
  ipcMain.handle('allowance:email-finish', async (_e, email: unknown, code: unknown) => {
    await deps.emailFinish(text(email, 254), text(code, 12));
    return deps.status();
  });
  ipcMain.handle('allowance:outcome', (_e, summary: unknown, startUrl: unknown) => deps.outcome(summary, startUrl));
  ipcMain.handle('allowance:report', (_e, report: unknown) => deps.report(report));
  ipcMain.handle('allowance:share-domains', (_e, on: unknown) => {
    if (typeof on !== 'boolean') throw new Error('Invalid setting.');
    deps.setShareDomains(on);
    return deps.status();
  });
  ipcMain.handle('allowance:sign-out', () => {
    deps.signOut();
    return deps.status();
  });
}
