// What a running Browser lends the Assistant when it registers it, for a probe that loads the built modules itself. Run by
// electron: `buildDir` is the built app (dist-electron). Nothing here reaches the system's secure storage.
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const NO_KEYCHAIN = {
  isEncryptionAvailable: () => false,
  getSelectedStorageBackend: () => 'basic_text',
  encryptString: () => {
    throw new Error('no secure storage in a probe');
  },
  decryptString: () => {
    throw new Error('no secure storage in a probe');
  },
};

/** The lent library over the built modules, for a probe that registers the add-on with its own context. */
export async function builtLibrary(buildDir, userData = '/nonexistent-user-data') {
  const load = (rel) => import(pathToFileURL(join(buildDir, rel)).href);
  const [{ createAddonLib }, { sealedSecrets }, emulation, { sendGlobalPrivacyControl }] = await Promise.all([load('electron/addons/lib.js'), load('electron/sealed-secrets.js'), load('electron/device-emulation.js'), load('electron/gpc.js')]);
  return createAddonLib({ userData, sealed: sealedSecrets(NO_KEYCHAIN, 'linux', {}), baked: () => null, identity: { emulateDesktop: emulation.emulateDesktopDevice, panelViewport: emulation.panelViewport, pinViewport: emulation.pinViewport, setSessionUserAgent: emulation.setSessionUserAgent, sendGlobalPrivacyControl } });
}

/** Lends the built library and the Browser's settings files to the add-on's code, as register does. */
export async function lendBuilt(buildDir, userData) {
  const load = (rel) => import(pathToFileURL(join(buildDir, rel)).href);
  const [lib, host, store] = await Promise.all([builtLibrary(buildDir, userData), load('addons/assistant/host-lib.js'), load('electron/user-data-store.js')]);
  host.lendHost({ lib, settings: { read: store.readJsonSetting, write: store.writeJsonSetting } });
}
