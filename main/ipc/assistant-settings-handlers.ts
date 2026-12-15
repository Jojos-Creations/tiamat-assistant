/**
 * The Assistant's settings channels: `byok:status`, `model:*`, `effort:*` and `consent:*`. A key never comes back
 * through here, only whether one is set.
 */
import type { HostIpc } from '../../host-types.js';
import { devEnv } from '../../act/dev-env.js';

/** A persisted setting the person can read and change. */
interface Setting<T> {
  get: () => T;
  set: (value: unknown) => void;
}

/** What the settings channels read and change. */
export interface AssistantSettingsDeps {
  /** The active AI key, or null; used only to say whether one is set. */
  loadByokApiKey: () => string | null;
  /** Whether adventures run on TiamatBrowser's allowance (a session, or a guest profile to ask for); without it, the AI views need a key. */
  allowanceFunded: () => boolean;
  actModel: Setting<string | null>;
  actEffort: Setting<string | null>;
  /** Whether the person may pick the model and effort: their own key, or bought tokens. Free and guest runs use the defaults. */
  canChooseModel: () => boolean | Promise<boolean>;
  consent: Setting<boolean>;
}

/** Registers the settings channels on the host-only IPC. */
export function registerAssistantSettingsHandlers(host: HostIpc, deps: AssistantSettingsDeps): void {
  // envKey lets the renderer show the AI panels for an environment key, which only an unpackaged app reads.
  host.handle('byok:status', () => ({
    hasKey: deps.loadByokApiKey() !== null,
    envKey: Boolean(devEnv('ANTHROPIC_API_KEY')?.trim()),
    funded: deps.allowanceFunded() === true,
  }));

  host.handle('model:get', () => deps.actModel.get());
  host.handle('model:set', (_e, model: unknown) => deps.actModel.set(model));
  host.handle('model:can-choose', async () => (await deps.canChooseModel()) === true);
  host.handle('effort:get', () => deps.actEffort.get());
  host.handle('effort:set', (_e, effort: unknown) => deps.actEffort.set(effort));

  host.handle('consent:get', () => deps.consent.get());
  host.handle('consent:set', (_e, on: unknown) => deps.consent.set(on));
}
