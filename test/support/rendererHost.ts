/**
 * Stands in for `tiamat-renderer-host` in a test that loads the add-on's window modules to call their plain functions
 * (labels, messages). Nothing here draws or stores anything: a component renders nothing and a store reads empty, so a
 * test that needs the Browser's real window code belongs to the Browser.
 */
import { createContext, type ReactNode } from 'react';

const nothing = (): null => null;
const noop = (): void => {};
const unlisten = (): (() => void) => noop;

export const AppColumnContext = createContext<unknown>(null);
export const AppWorkspaceContext = createContext<unknown>(null);
export const IfAddon = ({ children }: { id?: string; children?: ReactNode }): ReactNode => children ?? null;
export const LiveWebview = nothing;
export const PanelShell = nothing;
export const MONEY_RED = '#c62828';
export const MONEY_RED_BG = '#fdecea';
export const MONEY_RED_TEXT = '#b71c1c';
export const NEW_PAGE_STRINGS: Record<string, string> = {};
export const VIEW_PENDING = Symbol('view-pending');
export const WEB_VIEW = 'web';

export const prefs = { get: (): undefined => undefined, set: noop, subscribe: unlisten };
export const allPrefs = (): unknown[] => [];
export const definePref = <T extends { key?: string }>(spec: T): T => spec;
export const usePref = (def: { fallback?: unknown; default?: unknown }): [unknown, () => void] => [def.fallback ?? def.default, noop];

export const bridge = (): Record<string, unknown> => ({});
export const tryBridge = <T>(use: (b: Record<string, unknown>) => T): T | undefined => use(bridge());
export const loadedAddons = (): string[] => [];
export const listeners = new Map<unknown, unknown>();
export const guests = new Map<unknown, unknown>();
export const useOtherPages = (): unknown[] => [];
export const openPagesBeside = (): unknown[] => [];
export const webviewsOf = (): unknown[] => [];
export const useAccountStatus = (): null => null;
export const useMoneyWarned = (): [boolean, () => void] => [false, noop];
export const markMoneyWarned = noop;
export const showNotice = noop;
export const hideNotice = noop;
export const beginFirstPageLoad = noop;
export const endFirstPageLoad = noop;
export const commandPanel = noop;
export const openNewPage = noop;
export const openTiamatMenu = noop;
export const pinWhenDrawn = noop;
export const homeIndexOf = (): number => 0;
export const withPanelKind = <T>(kind: T): T => kind;
export const chordLabel = (): string => '';
export const isTextEntry = (): boolean => false;
export const matchesChord = (): boolean => false;
export const isWebUrl = (url: string): boolean => /^https?:/i.test(url);
export const webLib = { isWebUrl, siteNameOf: (): null => null, searchUrl: (q: string): string => q, searchEngines: [], mistypedEndings: new Set<string>() };
