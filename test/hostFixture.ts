/**
 * Stand-ins for what the Browser lends the add-on at register time, so a test runs with no Browser and no Electron.
 * Importing it lends them. Each follows the contract in HOST_API.md rather than the Browser's own code, so a test here
 * shows what the add-on does with a conforming host, and a host that stops conforming is the Browser's test to catch.
 */
import { writeFileSync } from 'node:fs';
import { getDomain } from 'tldts';
import type { AddonLib, GestureTracker, SealedSecrets, SearchEngine, SettingsFiles, SimpleDocument, WebLib } from '../host-types.js';
import { lendHost } from '../host-lib.js';

const SEARCH_ENGINES = [
  { id: 'duckduckgo', label: 'DuckDuckGo', home: 'https://duckduckgo.com/', search: 'https://duckduckgo.com/?q=' },
  { id: 'google', label: 'Google', home: 'https://www.google.com/', search: 'https://www.google.com/search?q=' },
  { id: 'bing', label: 'Bing', home: 'https://www.bing.com/', search: 'https://www.bing.com/search?q=' },
  { id: 'brave', label: 'Brave Search', home: 'https://search.brave.com/', search: 'https://search.brave.com/search?q=' },
] as const;

/** The address helpers as `WebLib` documents them. */
export const fakeWebLib: WebLib = {
  isWebUrl(url) {
    try {
      const { protocol } = new URL(url);
      return protocol === 'http:' || protocol === 'https:';
    } catch {
      return false;
    }
  },
  siteNameOf(url) {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      return null;
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    const host = parsed.hostname.replace(/\.$/, '');
    return host ? (getDomain(host, { allowPrivateDomains: true }) ?? host) : null;
  },
  searchUrl: (query, engine: SearchEngine) => `${SEARCH_ENGINES.find((e) => e.id === engine)!.search}${encodeURIComponent(query.trim())}`,
  searchEngines: SEARCH_ENGINES,
  mistypedEndings: new Set(['com', 'net', 'org', 'edu', 'gov', 'io']),
};

/** The search address for `query` on `engine` (DuckDuckGo by default), as the lent address helpers build it. */
export const searchUrl = (query: string, engine: SearchEngine = 'duckduckgo'): string => fakeWebLib.searchUrl(query, engine);

/** Secure storage that is never available, so no test reaches the system's keychain. */
const NO_SECURE_STORAGE: SealedSecrets = {
  available: () => false,
  read: () => null,
  write: (_path, _text, refusal) => {
    throw new Error(refusal);
  },
  deviceKey: () => null,
};

/** Settings kept in memory, so a test needs no user-data folder. */
export function memorySettings(initial: Record<string, unknown> = {}): SettingsFiles {
  const files = new Map(Object.entries(initial));
  return {
    read: <T>(filename: string, fallback: T, isValid: (parsed: unknown) => parsed is T): T => (files.has(filename) && isValid(files.get(filename)) ? (files.get(filename) as T) : fallback),
    write: (filename, value) => void files.set(filename, value),
  };
}

/** A reader document with nothing in it, as `lib.reader.parseHtml` returns for a page with no content; a test pushes the blocks it needs. */
export function emptyDocument(url: string): SimpleDocument {
  let source = url;
  try {
    source = new URL(url).hostname.replace(/^www\./, '');
  } catch {
    // Not an address: the document names the text it was given, as the Browser's does.
  }
  return {
    // The time is fixed so that a test's expected output does not change from run to run.
    meta: { title: '', source, canonicalUrl: url, retrieved: new Date(0).toISOString(), kind: 'unknown' },
    navigation: { groups: [], trimmed: 0 },
    account: { items: [], signedIn: false },
    outline: [],
    blocks: [],
    references: [],
    omissions: [],
  };
}

/** A gesture tracker that remembers a gesture per page and counts it for five seconds: what the add-on may rely on of the Browser's. */
export function fakeGestureTracker(): GestureTracker {
  const last = new Map<number, number>();
  return {
    recordGesture: (pageId: number, now: number) => void last.set(pageId, now),
    hasRecentGesture: (pageId: number, now: number) => last.has(pageId) && now - last.get(pageId)! < 5_000,
    forget: (pageId: number) => void last.delete(pageId),
  } as unknown as GestureTracker;
}

/** Page identity needs Electron's Chromium, so a test that reaches it fails here instead of reading a wrong one. */
const NO_ELECTRON: AddonLib['identity'] = {
  emulateDesktop: () => Promise.reject(new Error('page identity needs Electron')),
  panelViewport: () => null,
  pinViewport: () => Promise.reject(new Error('page identity needs Electron')),
  setSessionUserAgent: () => {
    throw new Error('page identity needs Electron');
  },
  sendGlobalPrivacyControl: () => Promise.reject(new Error('page identity needs Electron')),
};

const refused = new WeakMap<object, string>();

const PERMISSION_WORDS: Record<string, string> = { geolocation: 'location', notifications: 'notifications', media: 'camera or microphone', 'display-capture': 'screen capture', 'clipboard-read': 'clipboard read', midi: 'MIDI devices', midiSysex: 'MIDI devices' };
const remark = (permission: string): string => `${PERMISSION_WORDS[permission] ?? permission} denied, nothing shared`;

/** The lent library with every group a test can reach, and `overrides` laid over it group by group. */
export function lentLibrary(overrides: Partial<AddonLib> = {}): AddonLib {
  return {
    web: fakeWebLib,
    browsing: { webPartition: 'persist:test-web', pickSearchEngine: async () => 'duckduckgo', isAppNavigation: () => false },
    reader: { parseHtml: () => Promise.reject(new Error('the Browser\'s reader is not in a test: pass `reader` in the overrides')) },
    identity: NO_ELECTRON,
    permissions: {
      noteRefused: (contents, permission) => void refused.set(contents, permission),
      takeRefused: (contents) => {
        const permission = refused.get(contents);
        refused.delete(contents);
        return permission;
      },
      withRemark: (returned, permission) => (returned ? `${remark(permission)}\n${returned}` : remark(permission)),
    },
    files: { writeFileAtomic: (path, data) => writeFileSync(path, data), sealed: NO_SECURE_STORAGE },
    release: { baked: () => null },
    recording: { enabled: () => false },
    window: { sendEvent: (target, channel, payload) => target.send('addons:event', channel, payload) },
    ...overrides,
  };
}

/** Lends `lentLibrary(overrides)` and `settings` to the add-on's code; returns what was lent. */
export function lendFixture(overrides: Partial<AddonLib> = {}, settings: SettingsFiles = memorySettings()): AddonLib {
  const lib = lentLibrary(overrides);
  lendHost({ lib, settings });
  return lib;
}

lendFixture();
