/** IPC for `allowance:success-rate`: the public success rate, read in the main process, which knows the server. */
import type { HostIpc } from '../../host-types.js';

export function registerAllowanceSuccessHandlers<R>(ipcMain: HostIpc, deps: { successRate(): Promise<R> }): void {
  ipcMain.handle('allowance:success-rate', () => deps.successRate());
}
