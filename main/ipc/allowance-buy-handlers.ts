/** IPC for `allowance:buy`: the renderer names what to buy and how many packs, checked here before the main process uses them. */
import type { HostIpc } from '../../host-types.js';
import { type BuyItem, MAX_PACKS } from '../electron/allowance-credits.js';

export function registerAllowanceBuyHandlers(ipcMain: HostIpc, deps: { buy(item: BuyItem | `lite${'' | '-renew-on' | '-renew-off'}`, quantity: number): Promise<void> }): void {
  ipcMain.handle('allowance:buy', (_e, item: unknown, quantity: unknown) => {
    if (typeof item !== 'string' || !/^(pack|lite(-quarter|-year|-renew-on|-renew-off)?|plan-\d{1,4})$/.test(item)) throw new Error('That is not on sale.');
    const n = item === 'pack' ? quantity : 1;
    if (!Number.isInteger(n) || (n as number) < 1 || (n as number) > MAX_PACKS) throw new Error(`Choose 1 to ${MAX_PACKS} packs.`);
    return deps.buy(item as Parameters<typeof deps.buy>[0], n as number);
  });
}
