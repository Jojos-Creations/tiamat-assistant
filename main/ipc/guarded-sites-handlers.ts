/** IPC for the guarded-sites list: `guarded-sites:list`, `:add`, `:remove`. Host-only, so a page cannot widen or narrow what the Assistant may open. */
import { guardedSites, installGuardedStore } from '../electron/guarded-sites.js';
import { hostSettings } from '../../host-lib.js';
import type { HostIpc } from '../../host-types.js';

/** One file in this profile's data folder, so the list belongs to the profile and no sync reads it. */
const FILE = 'guarded-sites.json';

export function registerGuardedSitesHandlers(host: HostIpc): void {
  installGuardedStore({ load: () => hostSettings().read<unknown>(FILE, [], (p): p is unknown => true), save: (list) => hostSettings().write(FILE, list) });
  host.handle('guarded-sites:list', () => guardedSites.list());
  host.handle('guarded-sites:add', (_e, site: unknown) => guardedSites.add(site));
  host.handle('guarded-sites:remove', (_e, site: unknown) => guardedSites.remove(site));
}
