/** IPC for `allowance:daily-limit`: the renderer sends whole credits, checked here before the main process uses them. */
import type { HostIpc } from '../../host-types.js';
import { MAX_DAILY_LIMIT_CREDITS } from '../electron/allowance-daily-limit.js';

export function registerAllowanceDailyLimitHandlers<S>(ipcMain: HostIpc, deps: { setDailyLimit(credits: number): Promise<S> }): void {
  ipcMain.handle('allowance:daily-limit', (_e, credits: unknown) => {
    if (!Number.isInteger(credits) || (credits as number) < 0 || (credits as number) > MAX_DAILY_LIMIT_CREDITS) throw new Error('Choose a daily limit from the list.');
    return deps.setDailyLimit(credits as number);
  });
}
