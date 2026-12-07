/**
 * Every type the add-on takes from the Browser, in one place. The declarations themselves are vendored in
 * host/browser-api.d.ts, so nothing here reaches outside this repository; the names are the add-on's own list.
 */
export type { Addon } from '@host/electron/addons/host';
export type { AddonContext, SettingsFiles } from '@host/electron/addons/context';
export type { LentContext, BlocklistLookup } from '@host/electron/addons/lent';
export type { AddonLib } from '@host/electron/addons/lib';
export type { LinkAsk } from '@host/electron/addons/account-link';
export type { DevEntry } from '@host/electron/addons/dev-entries';
export type { TermsGuard } from '@host/electron/alpha-terms';
export type { HostIpc } from '@host/electron/ipc/host-only';
export type { PlaybackStore } from '@host/electron/playback-store';
export type { ManagedPlaybackStore } from '@host/electron/playback-store-manage';
export type { GestureTracker } from '@host/electron/reload-gate';
export type { SealedSecrets } from '@host/electron/sealed-secrets';
export type { SecureStorage } from '@host/electron/tiamat-account-stores';
export type { Block, Inline, SimpleDocument } from '@host/src/model';
export type { BlockHit } from '@host/src/safe-browsing/blocklist';
export type { SearchEngine } from '@host/src/search-engines';
export type { WebLib } from '@host/src/addon-web-lib';
/** The manifest the packer writes beside the add-on's files. */
export type { AddonManifest } from './host/package.js';
