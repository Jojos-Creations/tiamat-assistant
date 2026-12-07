/** The hidden windows the Assistant works in, and the phone size they take their shape from. */

import { app, BrowserWindow, type Session, type WebContents } from 'electron';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { confineActuationWindow } from './actuation-confine.js';
import { evalMain } from './frame-eval.js';
import { desktopSizeLike, resolveActuationSize, type PersistedPhoneSize } from './phone-actuation-size.js';
import { hostLib } from '../../host-lib.js';

const isPhoneSize = (v: unknown): v is PersistedPhoneSize => {
  const p = v as Partial<PersistedPhoneSize> | null;
  return !!p && typeof p.modelId === 'string' && typeof p.width === 'number' && typeof p.height === 'number';
};

function readUserDataJson(name: string): unknown {
  const path = join(app.getPath('userData'), name);
  if (!existsSync(path)) return undefined;
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch (e) {
    console.warn(`[actuate] ${name} was unreadable; ignoring it`, e);
    return undefined;
  }
}

/**
 * The phone size the person chose in Settings: `phoneSize` in the shell's prefs.json, else the older phone-size.json
 * the prefs store migrates from, else null (resolveActuationSize then uses its default).
 */
function loadPersistedPhoneSizeForActuation(): PersistedPhoneSize | null {
  const prefs = readUserDataJson('prefs.json');
  const chosen = typeof prefs === 'object' && prefs !== null ? (prefs as Record<string, unknown>).phoneSize : undefined;
  if (isPhoneSize(chosen)) return chosen;
  const legacy = readUserDataJson('phone-size.json');
  return isPhoneSize(legacy) ? legacy : null;
}

// Desktop width in the phone's aspect: the Assistant sees the desktop layout, and a picture of the window still
// fits the phone frame it is shown in (objectFit:cover would otherwise crop real page content). The phone size is
// the person's choice in Settings (client/src/phoneSize.ts), or 390x700 for anyone who has never made one.
export function openActuationWindow(partition: string): BrowserWindow {
  const { width, height } = desktopSizeLike(resolveActuationSize(loadPersistedPhoneSizeForActuation()));
  const win = hiddenWindow({ partition }, width, height);
  void hostLib().identity.sendGlobalPrivacyControl(win.webContents);
  win.webContents.once('dom-ready', () => {
    const [, got = height] = win.isDestroyed() ? [] : win.getContentSize();
    if (got < height) void hostLib().identity.pinViewport(win.webContents, width, height);
  });
  return win;
}

function hiddenWindow(webPreferences: Electron.WebPreferences, width: number, height: number): BrowserWindow {
  const win = new BrowserWindow({
    show: false,
    useContentSize: true,
    width,
    height,
    webPreferences: {
      ...webPreferences,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  confineActuationWindow(win.webContents);
  return win;
}

/** Hidden drivers and the panels they work for. A driver is never shown, even for a wall: the person clears it in the panel. */
export const driverPhones = new WeakMap<WebContents, WebContents>();

/**
 * The window the Assistant drives while `phone` stays what the person sees: desktop width in the panel's aspect, the same
 * session (so sign-ins carry over; `own` names another, and the panel to size from) and the desktop identity. Never shown.
 */
export async function openDesktopDriver(phone: WebContents, own?: { session: Session; sizeFrom: WebContents }): Promise<WebContents> {
  let viewport = hostLib().identity.panelViewport(own?.sizeFrom ?? phone);
  if (!viewport) {
    try {
      const [w = 0, h = 0] = (await evalMain(own?.sizeFrom ?? phone, '[innerWidth, innerHeight]', 2_000)) as number[];
      if (w > 0 && h > 0) viewport = { width: w, height: h };
    } catch {
      // The panel has no page to ask yet; the default phone shape stands in.
    }
  }
  const { width, height } = desktopSizeLike(viewport ?? resolveActuationSize(null));
  const win = hiddenWindow({ session: own?.session ?? phone.session }, width, height);
  driverPhones.set(win.webContents, phone);
  await hostLib().identity.emulateDesktop(win.webContents, { width, height });
  // After the emulation's about:blank, so the commands are acknowledged before the driver's first real page.
  await hostLib().identity.sendGlobalPrivacyControl(win.webContents);
  return win.webContents;
}
