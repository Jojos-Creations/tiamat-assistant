/**
 * Stands in for `tiamat-renderer-host` in a test that loads the add-on's window modules. The preference store and the
 * bridge follow the contract in host/renderer-host.d.ts: preferences live in memory, and `bridge()` is the
 * `window.phonuxApp` a test installs. Nothing else here draws or stores anything: a Browser component renders nothing
 * and a Browser registry reads empty, so a test that needs the Browser's real window code belongs to the Browser.
 */
import { createContext, useCallback, useEffect, useState, useSyncExternalStore, type ReactNode } from 'react';

const nothing = (): null => null;
const noop = (): void => {};
const unlisten = (): (() => void) => noop;

export const AppColumnContext = createContext<unknown>(null);
export const AppWorkspaceContext = createContext<unknown>(null);
export const LiveWebview = nothing;
export const PanelShell = nothing;
export const MONEY_RED = '#c62828';
export const MONEY_RED_BG = '#fdecea';
export const MONEY_RED_TEXT = '#b71c1c';
export const NEW_PAGE_STRINGS: Record<string, string> = {};
export const VIEW_PENDING = Symbol('view-pending');
export const WEB_VIEW = 'web';

type Def<T> = { key: string; fallback: T; parse(stored: unknown): T | null };
const defs: Def<unknown>[] = [];
const stored = new Map<string, unknown>();
const changed = new Set<() => void>();
let loaded = false;
const announce = (): void => changed.forEach((l) => l());
export const prefs = {
  get: <T>(def: Def<T>): T => (stored.has(def.key) ? (stored.get(def.key) as T) : def.fallback),
  set<T>(def: Def<T>, value: T | null): void {
    const parsed = value === null ? null : def.parse(value);
    if (parsed === null) stored.delete(def.key);
    else stored.set(def.key, parsed);
    announce();
  },
  load: (): Promise<void> => {
    loaded = true;
    return Promise.resolve();
  },
  subscribe(listener: () => void): () => void {
    changed.add(listener);
    return () => void changed.delete(listener);
  },
  isLoaded: (): boolean => loaded,
  forget(): void {
    stored.clear();
    loaded = false;
    announce();
  },
};
export const allPrefs = (): Def<unknown>[] => [...defs];
export const definePref = <T>(spec: Def<T>): Def<T> => {
  if (defs.some((d) => d.key === spec.key)) throw new Error(`the preference ${spec.key} is already defined`);
  defs.push(spec as Def<unknown>);
  return spec;
};
export const usePref = <T>(def: Def<T>): T => useSyncExternalStore(prefs.subscribe, () => prefs.get(def));

/** The bridge a test installed on the window; throws without one, as the Browser's does in a window with no desktop shell. */
export const bridge = (): Record<string, any> => {
  const app = (globalThis as { window?: { phonuxApp?: Record<string, unknown> } }).window?.phonuxApp;
  if (!app) throw new Error('no bridge: the test installed none');
  return app;
};
export const tryBridge = <T>(use: (b: Record<string, any>) => T): T | undefined => {
  try {
    return use(bridge());
  } catch {
    return undefined;
  }
};
/** The ids `bridge().addons.list()` reports; a bridge with no `addons` lists the Assistant, so a test that installs a bridge for one component need not also list it, and a window with no bridge, or a list that fails, lists nothing. */
export const loadedAddons = async (): Promise<readonly string[]> => {
  try {
    const api = bridge().addons as { list(): Promise<readonly string[]> } | undefined;
    return api ? await api.list() : ['assistant'];
  } catch {
    return [];
  }
};
/** Draws `children` only while add-on `id` is loaded, as renderer-host.d.ts says: nothing until the list has been read, and nothing when it does not name `id`. */
export const IfAddon = ({ id, children }: { id: string; children?: ReactNode }): ReactNode => {
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    let live = true;
    void loadedAddons().then((ids) => live && setLoaded(ids.includes(id)));
    return () => {
      live = false;
    };
  }, [id]);
  return loaded ? (children ?? null) : null;
};
export const listeners = new Set<() => void>();
export const guests = new Map<string, { id: number | null; url: string | null }>();
export const useOtherPages = (): unknown[] => [];
export const openPagesBeside = (): unknown[] => [];
export const webviewsOf = (): unknown[] => [];
/** The account status the bridge's `tiamatAccount` reports, read when the hook mounts and on `refresh`; the Browser's also reads on a timer and on focus. */
export const useAccountStatus = (): { status: Record<string, any> | null; refresh(): Promise<void>; setBusy(on: boolean): void } => {
  const [status, setStatus] = useState<Record<string, any> | null>(null);
  const refresh = useCallback(async () => {
    try {
      const read = await bridge().tiamatAccount?.status();
      if (read) setStatus(read);
    } catch {
      // No bridge, or the main process is busy: keep what was shown.
    }
  }, []);
  useEffect(() => void refresh(), [refresh]);
  return { status, refresh, setBusy: noop };
};
/** Nobody has read the money warning, and writing that it was read stores nothing, which the contract reports as `false`. */
export const useMoneyWarned = (): boolean => false;
export const markMoneyWarned = async (): Promise<boolean> => false;
export const showNotice = noop;
export const hideNotice = noop;
export const beginFirstPageLoad = noop;
export const endFirstPageLoad = noop;
export const commandPanel = noop;
/** The workspaces `openNewPage` was asked to open a page in, and who each page was then shown to, so a test reads what the add-on asked for. */
export const newPagesOpened: unknown[] = [];
export const newPagesShownTo: string[] = [];
export const openNewPage = (workspace: unknown): { show(source: string): void } => {
  newPagesOpened.push(workspace);
  return { show: (source) => void newPagesShownTo.push(source) };
};
/** As renderer-host.d.ts describes it: the Tiamat menu's button when the page has one, else the account sign-in itself. */
export const openTiamatMenu = (): void => {
  const button = document.querySelector<HTMLElement>('[data-tiamat-account]');
  if (button) button.click();
  else void bridge().tiamatAccount?.signIn().catch(() => undefined);
};
export const pinWhenDrawn = noop;
export const homeIndexOf = (): number => 0;
export const withPanelKind = <T>(kind: T): T => kind;
export const chordLabel = (): string => '';
export const isTextEntry = (): boolean => false;
export const matchesChord = (): boolean => false;
export const isWebUrl = (url: string): boolean => /^https?:/i.test(url);
export const webLib = { isWebUrl, siteNameOf: (): null => null, searchUrl: (q: string): string => q, searchEngines: [], mistypedEndings: new Set<string>() };
