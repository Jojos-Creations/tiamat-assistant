/** What removing the Assistant clears besides its code: everything it saved on this computer. */
import type { AddonContext } from '../../host-types.js';
import type { AiKeyring } from './ai-keyring.js';
import type { ManagedPlaybackStore } from '../../host-types.js';

export interface AssistantStores {
  /** Saved runs and their recordings are one store. */
  playback: Pick<ManagedPlaybackStore, 'clear'>;
  keys: { keyring(): Pick<AiKeyring, 'list' | 'remove'>; apply(): void };
  /** Ends the Assistant's sign-in with its server. */
  signOut(): void;
  guardedSites: { clear(): void };
}

/** Registers each store with the Browser, which clears them all before it deletes the add-on. */
export function registerAssistantRemoval(ctx: Pick<AddonContext, 'registerRemovalHook'>, stores: AssistantStores): void {
  const id = 'assistant';
  ctx.registerRemovalHook(id, 'saved runs and recordings', () => stores.playback.clear());
  ctx.registerRemovalHook(id, 'AI keys', () => {
    try {
      const ring = stores.keys.keyring();
      for (const { company } of ring.list()) ring.remove(company);
    } finally {
      stores.keys.apply(); // a key already deleted from disk must leave memory even when a later one failed
    }
  });
  ctx.registerRemovalHook(id, 'sign-in', () => stores.signOut());
  ctx.registerRemovalHook(id, 'guarded sites', () => stores.guardedSites.clear());
}
