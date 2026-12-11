/** What removing the Assistant clears besides its code: everything it saved on this computer. */
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import type { AddonContext } from '../../host-types.js';
import type { ManagedPlaybackStore } from '../../host-types.js';

/**
 * The Assistant's own files in the Browser's data folder, deleted outright on removal whatever they hold: a file that
 * can no longer be decrypted is removed as surely as one that can.
 */
export const ASSISTANT_FILES = {
  /** The keyring, and the single-key file earlier builds wrote. */
  keys: ['ai-keys.enc', 'byok-api-key.enc'],
  /** The allowance session and this device's allowance key, the identity the server counts this computer by. */
  device: ['allowance-session.enc', 'allowance-device.enc'],
  guardedSites: ['guarded-sites.json'],
  /** The model, effort, cookie, share-the-site's-name and paying choices. */
  settings: ['act-model.json', 'act-effort.json', 'accept-cookies-when-needed.json', 'share-adventure-domains.json', 'assistant-paying.json'],
} as const;

export interface AssistantStores {
  /** Saved runs and their recordings are one store. */
  playback: Pick<ManagedPlaybackStore, 'clear'>;
  /** Points the acting loop at what the keyring holds, so a deleted key leaves memory too. */
  keys: { apply(): void };
  /** Ends the Assistant's sign-in with its server. */
  signOut(): void;
  /** Forgets the list held in memory for runs. */
  guardedSites: { clear(): void };
}

/** Deletes each of `names` in `dir`, trying every one; a missing file is already gone. Throws after, when any could not be deleted. */
function deleteFiles(dir: string, names: readonly string[]): void {
  const failed: string[] = [];
  for (const name of names) {
    try {
      rmSync(join(dir, name), { force: true });
    } catch {
      failed.push(name);
    }
  }
  if (failed.length) throw new Error(`could not delete ${failed.join(', ')}`);
}

/** Registers each store with the Browser, which clears them all before it deletes the add-on. */
export function registerAssistantRemoval(ctx: Pick<AddonContext, 'registerRemovalHook' | 'userData'>, stores: AssistantStores): void {
  const id = 'assistant';
  const dir = ctx.userData;
  ctx.registerRemovalHook(id, 'saved runs and recordings', () => stores.playback.clear());
  ctx.registerRemovalHook(id, 'AI keys', () => {
    try {
      deleteFiles(dir, ASSISTANT_FILES.keys);
    } finally {
      stores.keys.apply(); // a key already deleted from disk must leave memory even when another file could not be
    }
  });
  ctx.registerRemovalHook(id, 'sign-in and device key', () => {
    try {
      stores.signOut();
    } finally {
      deleteFiles(dir, ASSISTANT_FILES.device);
    }
  });
  ctx.registerRemovalHook(id, 'guarded sites', () => {
    try {
      stores.guardedSites.clear();
    } finally {
      deleteFiles(dir, ASSISTANT_FILES.guardedSites);
    }
  });
  ctx.registerRemovalHook(id, 'settings', () => deleteFiles(dir, ASSISTANT_FILES.settings));
}
