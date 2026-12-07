/** IPC for `allowance:reward-roll`: the renderer sends nothing, since the server makes the roll. */
import type { HostIpc } from '../../host-types.js';

export function registerAllowanceRewardHandlers<R>(ipcMain: HostIpc, deps: { rollReward(): Promise<R> }): void {
  ipcMain.handle('allowance:reward-roll', () => deps.rollReward());
}
