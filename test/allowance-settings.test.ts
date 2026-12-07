/** Where the app finds its allowance server: what a release baked in, and the environment laid over it. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { resolveAllowanceSettings } from '../main/electron/allowance-settings.js';

const url = 'https://allowance.example.workers.dev';

test('the app reads baked settings when the environment names no server', () => {
  const baked = { allowanceUrl: url, googleClientId: 'gid', providers: ['google'], accountOrigin: 'https://account.example.test' };
  assert.deepEqual(resolveAllowanceSettings({}, baked), { serverUrl: url, googleClientId: 'gid', listedProviders: ['google'] });
  assert.equal(resolveAllowanceSettings({}, null), null);
  assert.equal(resolveAllowanceSettings({}, { allowanceUrl: 42 }), null);
});

test('the environment overrides baked settings', () => {
  const baked = { allowanceUrl: url, googleClientId: 'gid', providers: ['google'] };
  assert.deepEqual(resolveAllowanceSettings({ SB_ALLOWANCE_URL: 'https://dev.local', SB_ALLOWANCE_PROVIDERS: 'email' }, baked), {
    serverUrl: 'https://dev.local',
    googleClientId: '',
    listedProviders: ['email'],
  });
});
