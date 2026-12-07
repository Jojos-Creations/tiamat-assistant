/**
 * What the Assistant hands its acting loop when the Browser loads it: the Browser's blocklist, the saved AI key and each
 * saved choice (model, speed, cookies). The state is read from the acting loop itself, before and after `register`: a
 * choice already in place before it could not pass for one the startup applied.
 */
import './hostFixture.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { LentContext, SecureStorage } from '../host-types.js';
import { lentLibrary } from './hostFixture.js';
import { setStandInUserData, standInForElectron } from './support/electron-stand-in.js';

// The add-on's modules name `electron`, which plain node has no classes of; the stand-in is in place before they load.
const standIn = standInForElectron();
const { assistantAddon } = await import('../main.js');
const claude = await import('../act/claude.js');
const live = await import('../main/electron/act-live-deps.js');
const { openAiKeyring } = await import('../main/electron/ai-keyring.js');

// Sealing is a reversible stand-in, so nothing touches a system keychain.
const secure = { available: () => true, encrypt: (text: string) => Buffer.from(`sealed:${text}`), decrypt: (data: Buffer) => data.toString().slice('sealed:'.length) } as unknown as SecureStorage;

test('control: the stand-in names the electron classes the add-on imports', () => {
  assert.ok(standIn.includes('app') && standIn.includes('BrowserWindow'), `the stand-in covers ${standIn.join(', ')}`);
});

test('registering the Assistant applies the Browser\'s blocklist, the saved key and the saved model, speed and cookie choice', async () => {
  delete process.env.ANTHROPIC_API_KEY;
  const userData = mkdtempSync(join(tmpdir(), 'assistant-startup-'));
  setStandInUserData(userData);
  try {
    openAiKeyring(join(userData, 'ai-keys.enc'), join(userData, 'byok-api-key.enc'), secure).save('anthropic', `sk-ant-api03-${'x'.repeat(93)}AA`);
    const saved: Record<string, unknown> = { 'act-model.json': 'claude-sonnet-5-5', 'act-effort.json': 'high', 'accept-cookies-when-needed.json': true };
    const state = () => ({ blocklist: live.currentBlocklist() !== null, ownKey: claude.usingOwnKey(), choice: claude.chosenActChoice(), cookies: live.acceptsCookiesWhenNeeded() });

    const channels: string[] = [];
    const ipc = { handle: (c: string) => void channels.push(c), on: (c: string) => void channels.push(c), removeHandler: () => {} };
    const nothing = new Proxy({}, { get: (_t, key) => (key === 'then' || typeof key === 'symbol' ? undefined : () => undefined) });
    const before = state();
    await assistantAddon.register({
      id: 'assistant',
      host: ipc, ipcMain: ipc, getMainWindow: () => null, playbackStore: nothing, gestureTracker: nothing,
      terms: { accepted: () => true, moneyWarned: () => true },
      userData, secure, lib: lentLibrary(),
      settings: { read: (file: string, fallback: unknown, isValid: (p: unknown) => boolean) => (file in saved && isValid(saved[file]) ? saved[file] : fallback), write: () => {} },
      blocklist: { check: async () => null, adultListAvailable: () => false },
      registerDrivenPageCheck: () => () => {}, registerDevEntry: () => {}, registerRemovalHook: () => {}, registerStartupTask: () => {},
      registerAccountLink: () => {}, registerWebviewPartition: () => {}, loadContentBlocker: async () => {},
    } as unknown as LentContext);
    const after = state();
    const settingsChannels = channels.filter((c) => /^(byok|model|effort|consent):/.test(c));

    assert.deepEqual(before, { blocklist: false, ownKey: false, choice: null, cookies: false }, 'control: nothing is in place before the add-on registers');
    assert.deepEqual(after, { blocklist: true, ownKey: true, choice: { model: 'claude-sonnet-5-5', effort: 'high' }, cookies: true });
    assert.ok(settingsChannels.includes('consent:get'), 'control: the registration ran to the settings channels');
  } finally {
    rmSync(userData, { recursive: true, force: true });
  }
});
