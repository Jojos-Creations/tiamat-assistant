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
import { lentContext, reversibleSecure as secure } from './support/lent-context.js';
import { setStandInUserData, standInForElectron } from './support/electron-stand-in.js';

// The add-on's modules name `electron`, which plain node has no classes of; the stand-in is in place before they load.
const standIn = standInForElectron();
const { assistantAddon } = await import('../main.js');
const claude = await import('../act/claude.js');
const live = await import('../main/electron/act-live-deps.js');
const { openAiKeyring } = await import('../main/electron/ai-keyring.js');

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

    const { ctx, channels } = lentContext(userData, {
      secure,
      settings: { read: (file: string, fallback: unknown, isValid: (p: unknown) => boolean) => (file in saved && isValid(saved[file]) ? saved[file] : fallback), write: () => {} },
    });
    const before = state();
    await assistantAddon.register(ctx);
    const after = state();
    const settingsChannels = channels.filter((c) => /^(byok|model|effort|consent):/.test(c));

    assert.deepEqual(before, { blocklist: false, ownKey: false, choice: null, cookies: false }, 'control: nothing is in place before the add-on registers');
    assert.deepEqual(after, { blocklist: true, ownKey: true, choice: { model: 'claude-sonnet-5-5', effort: 'high' }, cookies: true });
    assert.ok(settingsChannels.includes('consent:get'), 'control: the registration ran to the settings channels');
  } finally {
    rmSync(userData, { recursive: true, force: true });
  }
});
