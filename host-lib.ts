/**
 * The Browser's own helpers, taken from the add-on's context once at register time. The add-on's code is shared with its
 * window and its tests, which have no `ctx`, so it reads them from here instead of importing the Browser's modules.
 */
import type { AddonLib, SettingsFiles, WebLib } from './host-types.js';

let lent: { lib: AddonLib; settings: SettingsFiles } | null = null;
let web: WebLib | null = null;

const missing = (what: string): never => {
  throw new Error(`The Browser's ${what} has not been lent yet: register the add-on first, or import test/hostFixture.ts in a test`);
};

/** Keeps what `ctx` lends for the add-on's main process; the first thing `register` does. */
export function lendHost(ctx: { lib: AddonLib; settings: SettingsFiles }): void {
  lent = ctx;
  web = ctx.lib.web;
}

/** Keeps the address helpers for the add-on's window code, which receives them from the renderer host API. */
export function lendWebLib(next: WebLib): void {
  web = next;
}

/** The lent library; only after `lendHost`. */
export const hostLib = (): AddonLib => (lent ?? missing('library')).lib;

/** The lent settings files; only after `lendHost`. */
export const hostSettings = (): SettingsFiles => (lent ?? missing('settings')).settings;

const webLib = (): WebLib => web ?? missing('address helpers');

/** The helpers below call `WebLib` at use, so a module that imports them loads with nothing lent. */
export const isWebUrl = (url: string): boolean => webLib().isWebUrl(url);
export const siteNameOf = (url: string): string | null => webLib().siteNameOf(url);
export const searchUrl: WebLib['searchUrl'] = (query, engine) => webLib().searchUrl(query, engine);
export const searchEngines = (): WebLib['searchEngines'] => webLib().searchEngines;
export const mistypedEndings = (): ReadonlySet<string> => webLib().mistypedEndings;
