import { useEffect, useSyncExternalStore } from 'react';
import { loadedAddons } from 'tiamat-renderer-host';
import { bridge } from './assistantBridge.js';

/** What the main process says about the acting loop's key. It never sends the key itself. */
export interface AiKeyStatus {
  hasKey: boolean;
  envKey: boolean;
  /** Signed in for free adventures on the TiamatBrowser server. */
  funded: boolean;
}

let status: AiKeyStatus | null = null;
let loading: Promise<void> | null = null;
const listeners = new Set<() => void>();

function publish(next: AiKeyStatus | null): void {
  status = next;
  for (const l of [...listeners]) l();
}

/** Asks the main process again; Settings calls this after a save or a clear so every gated view updates at once. With the add-on not loaded there is nothing to act with, so no key. */
export function refreshAiKey(): Promise<void> {
  loading = (async () => {
    try {
      const s = (await loadedAddons()).includes('assistant') ? await bridge().byok.status() : { hasKey: false, envKey: false, funded: false };
      publish({ hasKey: s.hasKey, envKey: s.envKey === true, funded: s.funded === true });
    } catch {
      publish({ hasKey: false, envKey: false, funded: false });
    }
  })();
  return loading;
}

/** Forgets the cached status, so a test's fresh bridge is asked again. */
export function resetAiKeyForTests(): void {
  loading = null;
  publish(null);
}

/** The key's status, or null until the main process has answered. */
export function useAiKeyStatus(): AiKeyStatus | null {
  const current = useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => status,
    () => status,
  );
  useEffect(() => {
    if (!loading) void refreshAiKey();
  }, []);
  return current;
}

/** Whether the AI views show: true with a saved or environment key or a free-adventures session, null while unknown. */
export function useAiAvailable(): boolean | null {
  const s = useAiKeyStatus();
  return s === null ? null : s.hasKey || s.envKey || s.funded;
}
