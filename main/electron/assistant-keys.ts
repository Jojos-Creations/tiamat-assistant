/**
 * The Assistant's saved AI keys. Both the add-on's startup and the Browser's removal of the add-on need the same
 * keyring, so one is opened per user-data folder and shared.
 */
import { join } from 'node:path';
import { openAiKeyring, type AiKeyring } from './ai-keyring.js';
import type { SecureStorage } from '../../host-types.js';
import { setByokApiKey, setCompanyKey } from '../../act/claude.js';

/** What opening the keyring needs from the Browser. */
export interface KeyHost {
  userData: string;
  secure: SecureStorage;
}

/** The keyring and the push of its active key into the acting loop. */
export interface AssistantKeys {
  keyring(): AiKeyring;
  /** Points the acting loop at the active key: Anthropic's own path for Claude, the AI SDK for any other company. */
  apply(): void;
}

const opened = new Map<string, AssistantKeys>();

/** The keys kept in `host.userData`; the same object on every call for the same folder, opened on first use. */
export function assistantKeys(host: KeyHost): AssistantKeys {
  const have = opened.get(host.userData);
  if (have) return have;
  let ring: AiKeyring | null = null;
  const keyring = (): AiKeyring => (ring ??= openAiKeyring(join(host.userData, 'ai-keys.enc'), join(host.userData, 'byok-api-key.enc'), host.secure, (msg) => console.warn(msg)));
  const made: AssistantKeys = {
    keyring,
    apply() {
      const active = keyring().active();
      setByokApiKey(active?.company === 'anthropic' ? active.key : null);
      setCompanyKey(active && active.company !== 'anthropic' ? { company: active.company, key: active.key, model: active.model } : null);
    },
  };
  opened.set(host.userData, made);
  return made;
}
