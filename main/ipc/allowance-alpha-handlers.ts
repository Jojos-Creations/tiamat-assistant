/** IPC for `allowance:join-alpha`, the invite and promo code field: the renderer sends only the code, checked here before the main process uses it. */
import type { HostIpc } from '../../host-types.js';

export function registerAllowanceAlphaHandlers<S>(ipcMain: HostIpc, deps: { joinAlpha(code: string): Promise<S> }): void {
  ipcMain.handle('allowance:join-alpha', (_e, code: unknown) => {
    if (typeof code !== 'string' || code.trim().length === 0 || code.length > 64) throw new Error('Enter the code you were sent.');
    return deps.joinAlpha(code);
  });
}
