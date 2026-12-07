/**
 * A context the Browser lends the add-on at register time, kept in memory: it records every channel opened and every
 * seam used, so a test can register the add-on and read what it asked the Browser for. Each part follows the contract
 * in HOST_API.md; `over` replaces parts a test needs to control.
 */
import type { LentContext, SecureStorage } from '../../host-types.js';
import { lentLibrary, memorySettings } from '../hostFixture.js';

/** Sealing that is only a reversible stand-in, so nothing touches a system keychain. */
export const reversibleSecure = { available: () => true, encrypt: (text: string) => Buffer.from(`sealed:${text}`), decrypt: (data: Buffer) => data.toString().slice('sealed:'.length) } as unknown as SecureStorage;

export interface RecordedContext {
  ctx: LentContext;
  /** Every channel the add-on opened, on the host or on `ipcMain`. */
  channels: string[];
  /** The pages-driven checks the add-on registered. */
  drivenPageChecks: Array<(pageId: number) => boolean>;
  /** What each seam was called with, as `seam:first-argument`. */
  calls: string[];
  /** The removal hooks, by what they clear. */
  removalHooks: string[];
}

export function lentContext(userData: string, over: Partial<Record<keyof LentContext, unknown>> = {}): RecordedContext {
  const channels: string[] = [];
  const drivenPageChecks: Array<(pageId: number) => boolean> = [];
  const calls: string[] = [];
  const removalHooks: string[] = [];
  const ipc = { handle: (c: string) => void channels.push(c), on: (c: string) => void channels.push(c), removeHandler: () => {} };
  const nothing = new Proxy({}, { get: (_t, key) => (key === 'then' || typeof key === 'symbol' ? undefined : () => undefined) });
  const noted = (name: string) => (...args: unknown[]) => void calls.push(`${name}:${typeof args[0] === 'object' && args[0] ? ((args[0] as { partition?: string; flag?: string }).partition ?? (args[0] as { flag?: string }).flag ?? '') : String(args[0] ?? '')}`);
  const ctx = {
    id: 'assistant',
    userData,
    secure: reversibleSecure,
    settings: memorySettings(),
    lib: lentLibrary(),
    host: ipc,
    ipcMain: ipc,
    getMainWindow: () => null,
    playbackStore: nothing,
    gestureTracker: nothing,
    terms: { accepted: () => true, moneyWarned: () => true },
    blocklist: { check: async () => null, adultListAvailable: () => false },
    loadContentBlocker: async () => undefined,
    registerRemovalHook: (_id: string, what: string) => (removalHooks.push(what), () => {}),
    registerDrivenPageCheck: (check: (pageId: number) => boolean) => (drivenPageChecks.push(check), () => {}),
    registerDevEntry: noted('devEntry'),
    registerStartupTask: noted('startupTask'),
    registerAccountLink: noted('accountLink'),
    registerWebviewPartition: noted('webviewPartition'),
    ...over,
  } as unknown as LentContext;
  return { ctx, channels, drivenPageChecks, calls, removalHooks };
}
