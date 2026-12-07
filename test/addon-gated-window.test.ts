/**
 * The Assistant's window code answers to the list of add-ons the main process loaded: the AI is available only for a
 * loaded Assistant that has a key (or an environment key, or a free-adventures session), and its Settings draw nothing
 * without the add-on. The list and the draw-only-while-loaded rule are the Browser's; the stand-in in
 * test/support/rendererHost.ts follows their declaration, so this is what the add-on does with a conforming host.
 * Harness import stays FIRST.
 */
import { bridgeLog, cleanup, installFakeBridge, mount, recording, settle } from './support/dom-harness.js';
import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { resetAiKeyForTests, useAiAvailable } from '../renderer/aiKey.js';
import { AssistantSettings } from '../renderer/AssistantSettings.js';
import { accountSettings } from '../renderer/assistant/seamParts.js';

type Api = { phonuxApp: Record<string, unknown> };
const api = () => (window as unknown as Api).phonuxApp;

interface Status {
  hasKey: boolean;
  envKey: boolean;
  funded: boolean;
}
const noKey: Status = { hasKey: false, envKey: false, funded: false };

function Probe() {
  return createElement('p', { id: 'out' }, `available=${useAiAvailable()}`);
}

/** What the AI-availability hook reports for a bridge whose main process loaded `loaded` and holds `status`; a failing list or status is passed as an Error. */
async function available(loaded: string[] | Error, status: Status | Error): Promise<string> {
  installFakeBridge();
  api().byok = { status: async (...args: unknown[]) => (recording('byok.status')(...args), status instanceof Error ? Promise.reject(status) : status) };
  api().addons = { list: () => (loaded instanceof Error ? Promise.reject(loaded) : Promise.resolve(loaded)) };
  resetAiKeyForTests();
  const root = await mount(createElement(Probe));
  await settle();
  await settle();
  return root.querySelector('#out')!.textContent ?? '';
}

beforeEach(() => resetAiKeyForTests());
afterEach(async () => {
  await cleanup();
  resetAiKeyForTests();
});

test('with the Assistant loaded, a saved key, an environment key or a free-adventures sign-in each make the AI available, and none of them does not', async () => {
  assert.equal(await available(['assistant'], { ...noKey, hasKey: true }), 'available=true');
  await cleanup();
  assert.equal(await available(['assistant'], { ...noKey, envKey: true }), 'available=true');
  await cleanup();
  assert.equal(await available(['assistant'], { ...noKey, funded: true }), 'available=true');
  await cleanup();
  assert.equal(await available(['assistant'], noKey), 'available=false', 'control: loaded alone is not enough');
});

test('with no Assistant loaded the AI is unavailable though a key is saved, and the key\'s status is never asked of an add-on that is not there', async () => {
  assert.equal(await available([], { ...noKey, hasKey: true }), 'available=false');
  assert.deepEqual(bridgeLog.filter((c) => c.name === 'byok.status'), []);
  await cleanup();
  assert.equal(await available(['another'], { ...noKey, hasKey: true }), 'available=false', 'another add-on loaded is not the Assistant');
  await cleanup();
  assert.equal(await available(['assistant'], { ...noKey, hasKey: true }), 'available=true');
  assert.equal(bridgeLog.filter((c) => c.name === 'byok.status').length, 1, 'control: with the Assistant loaded the status is asked');
});

test('a list that cannot be read, or a key status that cannot be read, leaves the AI unavailable', async () => {
  assert.equal(await available(new Error('no'), { ...noKey, hasKey: true }), 'available=false');
  await cleanup();
  assert.equal(await available(['assistant'], new Error('the main process is busy')), 'available=false');
});

async function settingsHtml(loaded: string[], component: () => ReturnType<typeof createElement> | null = () => createElement(AssistantSettings)): Promise<string> {
  installFakeBridge();
  api().byok = { status: async () => noKey };
  api().addons = { list: async () => loaded };
  const root = await mount(createElement(component));
  await settle();
  await settle();
  return root.innerHTML;
}

test('AssistantSettings draws nothing without the add-on, and something with it', async () => {
  const without = await settingsHtml([]);
  assert.equal(without, '');
  await cleanup();
  const withIt = await settingsHtml(['assistant']);
  assert.notEqual(withIt, '', 'control: with the Assistant loaded the same component draws its sections');
  await cleanup();
  assert.equal(await settingsHtml(['another']), '', 'another add-on loaded is not the Assistant');
});

test('the Assistant\'s share of the account settings, the free-adventures and key sections, draws nothing without the add-on, and something with it', async () => {
  assert.equal(await settingsHtml([], accountSettings), '');
  await cleanup();
  const withIt = await settingsHtml(['assistant'], accountSettings);
  assert.notEqual(withIt, '', 'control: with the Assistant loaded the same entry draws');
});
