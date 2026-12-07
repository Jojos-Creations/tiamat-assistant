/**
 * The app's guest flow against the real worker: addons/assistant/main/electron/allowance-signin.ts asks for a guest profile, the allowance
 * client runs it out and gets the sign-in sentence, and an email sign-in that carries the guest session keeps it.
 */

import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { finishEmailSignIn, startEmailSignIn, startGuestProfile } from '../main/electron/allowance-signin.js';
import { createAllowanceClient } from '../main/electron/allowance-client.js';
import worker from '../server/allowance/src/worker.js';
import { SIGN_IN_REQUIRED_MESSAGE } from '../act/allowance-messages.js';
import { ClaudeActionError } from '../act/claude.js';
import { makeEnv } from './allowance-fakes.js';

const realFetch = globalThis.fetch;
let mail: string[] = [];
beforeEach(() => {
  mail = [];
  globalThis.fetch = (async (u: RequestInfo | URL, init?: RequestInit) => {
    if (String(u) === 'https://resend.test/emails') {
      mail.push(JSON.parse(String(init?.body)).text);
      return Response.json({ id: 'mail' });
    }
    return Response.json({
      type: 'message',
      stop_reason: 'tool_use',
      content: [{ type: 'tool_use', input: { type: 'click', ref: 'r1' } }],
      usage: { input_tokens: 4_000, output_tokens: 300 },
    });
  }) as typeof fetch;
});
afterEach(() => {
  globalThis.fetch = realFetch;
});

function device() {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  return { deviceKey: privateKey, devicePublicKey: publicKey.export({ format: 'der', type: 'spki' }).subarray(12).toString('base64url') };
}

const TURN = {
  goal: 'Find the opening hours',
  digest: { url: 'https://example.com/', title: 'Example', excerpt: 'A page.', elements: [{ ref: 'r1', role: 'link', name: 'Hours', visible: true, enabled: true }] },
  history: [],
} as unknown as Parameters<ReturnType<typeof createAllowanceClient>['fundedTurn']>[0];

test('a guest runs its adventures, is asked to sign in, and keeps the profile when it does', async () => {
  const env = makeEnv({ GUEST_ADVENTURES: '1', GUEST_DAILY_CAP_USD: '1' });
  const fetchImpl = ((u: RequestInfo | URL, i?: RequestInit) => worker.fetch(new Request(String(u), i), env)) as typeof fetch;
  const dev = device();
  const o = { serverUrl: 'https://allowance.test', fetchImpl, ...dev };

  const g = await startGuestProfile(o);
  assert.ok(!('refused' in g), 'a new device gets a guest profile');
  assert.equal(g.guest, true);
  assert.equal(g.adventuresLeft, 1);

  const client = createAllowanceClient({ baseUrl: o.serverUrl, sessionToken: g.token, deviceKey: dev.deviceKey, fetchImpl });
  const first = await client.fundedTurn(TURN, { runId: 'local-1', mode: 'fast', fallback: false, timeoutMs: 5_000 });
  assert.equal(first.action.type, 'click');
  await assert.rejects(
    client.fundedTurn(TURN, { runId: 'local-2', mode: 'fast', fallback: false, timeoutMs: 5_000 }),
    (e: unknown) => e instanceof ClaudeActionError && e.message === SIGN_IN_REQUIRED_MESSAGE && e.status === 402,
  );

  await startEmailSignIn(o, 'joe@example.com');
  const code = /\b(\d{6})\b/.exec(mail.at(-1)!)![1]!;
  const signedIn = await finishEmailSignIn({ ...o, heldToken: g.token }, 'joe@example.com', code);
  assert.equal(signedIn.guest, false);
  assert.equal(signedIn.adventuresLeft, 25, 'the guest had none left, and the welcome is added');
  assert.equal(signedIn.token.split('.')[1], g.token.split('.')[1], 'the session names the guest profile it signed in from');
  const after = createAllowanceClient({ baseUrl: o.serverUrl, sessionToken: signedIn.token, deviceKey: dev.deviceKey, fetchImpl });
  assert.equal(await after.adventuresLeft(), 25);

  const again = await startGuestProfile(o);
  assert.deepEqual(again, { refused: 'sign_in_required', status: 402 }, 'signed out, the device does not get the account back as a guest');
});
