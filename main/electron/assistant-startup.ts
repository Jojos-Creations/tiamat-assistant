/** What the Assistant sets up when it loads, before it registers its run and account channels. */
import type { LentContext } from '../../host-types.js';
import { setAcceptCookiesWhenNeeded, setBlocklist } from './act-live-deps.js';
import { createActEffortSetting, createActModelSetting } from './act-model-setting.js';
import { allowanceFunded, allowanceStatus } from './allowance-session.js';
import { createConsentSetting } from './consent-setting.js';
import { canChooseActModel, setActEffort, setActModel } from '../../act/claude.js';
import { registerAssistantSettingsHandlers } from '../ipc/assistant-settings-handlers.js';
import { actProbeEntry } from '../act-probe.js';
import { assistantDrivesPage } from './driven-page.js';
import { assistantKeys, type AssistantKeys } from './assistant-keys.js';

const isString = (p: unknown): p is string => typeof p === 'string';
const isBoolean = (p: unknown): p is boolean => typeof p === 'boolean';

/** What the Browser lends the Assistant at startup. */
export type AssistantStartupContext = Pick<LentContext, 'host' | 'userData' | 'secure' | 'settings' | 'blocklist' | 'registerDrivenPageCheck' | 'registerDevEntry'>;

/**
 * Hands the Browser's blocklists, the active AI key and every saved choice to the acting loop, tells the Browser which
 * page a run drives and which command-line entry it offers, then registers the settings channels. Returns the keys.
 */
export function startAssistant(ctx: AssistantStartupContext): AssistantKeys {
  const { host, settings } = ctx;
  const keys = assistantKeys(ctx);
  // A run's own page is not one the Browser may move into a new tab.
  ctx.registerDrivenPageCheck(assistantDrivesPage);
  ctx.registerDevEntry(actProbeEntry);
  setBlocklist(ctx.blocklist);
  keys.apply();
  // These file names are the ones earlier builds wrote, so a saved choice still loads.
  const actModel = createActModelSetting({
    load: () => settings.read<string | null>('act-model.json', null, isString),
    save: (model) => settings.write('act-model.json', model),
    apply: setActModel,
  });
  const actEffort = createActEffortSetting({
    load: () => settings.read<string | null>('act-effort.json', null, isString),
    save: (effort) => settings.write('act-effort.json', effort),
    apply: setActEffort,
  });
  const consent = createConsentSetting({
    load: () => settings.read<boolean | null>('accept-cookies-when-needed.json', null, isBoolean),
    save: (on) => settings.write('accept-cookies-when-needed.json', on),
    apply: setAcceptCookiesWhenNeeded,
  });
  actModel.hydrate();
  actEffort.hydrate();
  consent.hydrate();
  registerAssistantSettingsHandlers(host, {
    loadByokApiKey: () => keys.keyring().active()?.key ?? null,
    allowanceFunded,
    actModel,
    actEffort,
    consent,
    // Asking the server first, so bought tokens show the picker even before this launch's first adventure.
    canChooseModel: async () => {
      if (!canChooseActModel()) await allowanceStatus().catch(() => undefined);
      return canChooseActModel();
    },
  });
  return keys;
}
