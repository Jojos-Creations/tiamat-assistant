/**
 * The person's phone panel and the Assistant's hidden desktop view stay on the same pages. The panel follows the
 * view's navigations and never replays its clicks; a page the person opens in the panel is loaded in the view too.
 */
import type { WebContents } from 'electron';
import { isWebUrl } from '../../host-lib.js';
import type { FollowGate, FollowHooks } from './follow-gate.js';

type Side = Pick<WebContents, 'id' | 'on' | 'removeListener' | 'getURL' | 'loadURL' | 'isDestroyed'>;

/** Returns the stop function. */
export function followPhone<S extends Side>(driver: Side, phone: S, hooks: FollowHooks<S> = {}, gate?: FollowGate): () => void {
  // Loads this side started for the other: the navigations they cause (redirects included) must not bounce back.
  let phoneLoads = 0;
  let driverLoads = 0;

  const toPhone = (url: string): void => {
    phoneLoads += 1;
    hooks.beforePhoneLoad?.(phone);
    phone.loadURL(url).then(() => (phoneLoads -= 1), () => (phoneLoads -= 1));
  };
  const toDriver = (url: string): void => {
    driverLoads += 1;
    driver.loadURL(url).then(() => (driverLoads -= 1), () => (driverLoads -= 1));
  };

  const onDriver = (_e: unknown, url: string) => {
    if (driverLoads > 0 || !isWebUrl(url) || phone.isDestroyed() || url === phone.getURL()) return;
    if (gate && !gate.mayShow(url)) return;
    toPhone(url);
  };
  const onPhone = (_e: unknown, url: string) => {
    if (phoneLoads > 0 || !isWebUrl(url) || driver.isDestroyed() || url === driver.getURL()) return;
    if (gate && !gate.panelMoved(url, hooks.isAppMove?.(phone) === true)) return;
    toDriver(url);
  };
  // In-page events also fire for subframes (a boolean after the url says which); only the main frame is a page.
  const inPage = (handler: typeof onDriver) => (e: unknown, url: string, isMainFrame?: boolean) => {
    if (isMainFrame !== false) handler(e, url);
  };
  const driverInPage = inPage(onDriver);
  const phoneInPage = inPage(onPhone);

  if (gate) gate.show = (url) => void (!phone.isDestroyed() && url !== phone.getURL() && toPhone(url));
  driver.on('did-navigate', onDriver);
  driver.on('did-navigate-in-page', driverInPage);
  phone.on('did-navigate', onPhone);
  phone.on('did-navigate-in-page', phoneInPage);
  return () => {
    if (gate) gate.show = undefined;
    for (const [side, a, b] of [[driver, onDriver, driverInPage], [phone, onPhone, phoneInPage]] as const) {
      if (side.isDestroyed()) continue;
      side.removeListener('did-navigate', a);
      side.removeListener('did-navigate-in-page', b);
    }
  };
}

export { revealInPhone } from './phone-reveal.js';
export type { FollowGate, FollowHooks } from './follow-gate.js';
