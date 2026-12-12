/**
 * main/electron/allowance-signin.ts for Apple and email, end to end: a fake system browser follows the real redirects
 * (Apple's to the worker's callback, the worker's back to the app's loopback server), with Apple and Resend mocked.
 */

import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { finishEmailSignIn, signInWithApple, startEmailSignIn } from '../main/electron/allowance-signin.js';
import worker from '../server/allowance/src/worker.js';
import { b64url } from '../server/allowance/src/auth.js';
import { makeEnv } from './allowance-fakes.js';

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

function device() {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  return { privateKey, pub: publicKey.export({ format: 'der', type: 'spki' }).subarray(12).toString('base64url') };
}

const pem = generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({ format: 'pem', type: 'pkcs8' }).toString();
const toWorker = (env: ReturnType<typeof makeEnv>) => ((u: RequestInfo | URL, i?: RequestInit) => worker.fetch(new Request(String(u), i), env)) as typeof fetch;

test('an Apple sign-in from the app ends with a session for this device', async () => {
  const env = makeEnv({ APPLE_PRIVATE_KEY: pem });
  const dev = device();
  let nonce: string | null = null;
  globalThis.fetch = (async () => {
    const claims = { iss: 'https://appleid.apple.com', aud: env.APPLE_SERVICES_ID, sub: 'apple-1', nonce, exp: Date.now() / 1000 + 600 };
    const part = (o: unknown) => b64url(new TextEncoder().encode(JSON.stringify(o)));
    return Response.json({ id_token: `${part({})}.${part(claims)}.x` });
  }) as typeof fetch;

  const session = await signInWithApple({
    serverUrl: 'https://allowance.test',
    deviceKey: dev.privateKey,
    devicePublicKey: dev.pub,
    fetchImpl: toWorker(env),
    openExternal: async (url) => {
      const u = new URL(url);
      nonce = u.searchParams.get('nonce');
      // Apple sends the person to the worker's callback, which redirects to the app's loopback page.
      const cb = new URL(u.searchParams.get('redirect_uri')!);
      cb.search = new URLSearchParams({ code: 'apple-code', state: u.searchParams.get('state')! }).toString();
      const hop = await worker.fetch(new Request(cb), env);
      assert.equal(hop.status, 302);
      const page = await realFetch(hop.headers.get('location')!);
      assert.match(await page.text(), /Signed in/);
    },
  });
  assert.equal(session.adventuresLeft, 25);
  assert.match(session.token, /^v1\./);
});

test('an Apple sign-in the person cancels says so and does not sign in', async () => {
  const env = makeEnv({ APPLE_PRIVATE_KEY: pem });
  const dev = device();
  await assert.rejects(
    signInWithApple({
      serverUrl: 'https://allowance.test',
      deviceKey: dev.privateKey,
      devicePublicKey: dev.pub,
      fetchImpl: toWorker(env),
      openExternal: async (url) => {
        const u = new URL(url);
        const cb = new URL(u.searchParams.get('redirect_uri')!);
        cb.search = new URLSearchParams({ error: 'user_cancelled_authorize', state: u.searchParams.get('state')! }).toString();
        const hop = await worker.fetch(new Request(cb), env);
        await realFetch(hop.headers.get('location')!);
      },
    }),
    /user_cancelled_authorize/,
  );
});

test('an Apple sign-in address that is not https is never opened', async () => {
  const dev = device();
  for (const authUrl of ['http://apple.test/auth', 'file:///etc/passwd', 'ms-msdt:/?id=x']) {
    let opened = 0;
    await assert.rejects(
      signInWithApple({
        serverUrl: 'https://allowance.test',
        deviceKey: dev.privateKey,
        devicePublicKey: dev.pub,
        timeoutMs: 200,
        fetchImpl: (async () => Response.json({ authUrl, state: 's' })) as typeof fetch,
        openExternal: async () => {
          opened += 1;
        },
      }),
      /not a secure web page/,
      authUrl,
    );
    assert.equal(opened, 0, authUrl);
  }
});

test('an email sign-in from the app: the code from the email signs this device in, and a wrong one says why', async () => {
  const env = makeEnv();
  const dev = device();
  let mail = '';
  globalThis.fetch = (async (_u: RequestInfo | URL, init?: RequestInit) => {
    mail = JSON.parse(String(init?.body)).text;
    return Response.json({ id: 'm' });
  }) as typeof fetch;
  const o = { serverUrl: 'https://allowance.test', deviceKey: dev.privateKey, devicePublicKey: dev.pub, fetchImpl: toWorker(env) };
  await startEmailSignIn(o, 'joe@example.com');
  await assert.rejects(startEmailSignIn(o, 'joe@example.com'), /Wait a minute/);
  await assert.rejects(startEmailSignIn(o, 'x@mailinator.com'), /Throwaway/);
  const code = /\b(\d{6})\b/.exec(mail)![1]!;
  await assert.rejects(finishEmailSignIn(o, 'joe@example.com', code === '000000' ? '111111' : '000000'), /not right/);
  const session = await finishEmailSignIn(o, 'joe@example.com', ` ${code} `);
  assert.equal(session.adventuresLeft, 25);
});

test("an Apple hand-back that repeats the state does not sign in", async () => {
  const env = makeEnv({ APPLE_PRIVATE_KEY: pem });
  const dev = device();
  let nonce: string | null = null;
  globalThis.fetch = (async () => {
    const claims = { iss: 'https://appleid.apple.com', aud: env.APPLE_SERVICES_ID, sub: 'apple-1', nonce, exp: Date.now() / 1000 + 600 };
    const part = (o: unknown) => b64url(new TextEncoder().encode(JSON.stringify(o)));
    return Response.json({ id_token: `${part({})}.${part(claims)}.x` });
  }) as typeof fetch;
  let page = '';
  await assert.rejects(
    signInWithApple({
      serverUrl: 'https://allowance.test',
      deviceKey: dev.privateKey,
      devicePublicKey: dev.pub,
      fetchImpl: toWorker(env),
      openExternal: async (url) => {
        const u = new URL(url);
        nonce = u.searchParams.get('nonce');
        const cb = new URL(u.searchParams.get('redirect_uri')!);
        cb.search = new URLSearchParams({ code: 'apple-code', state: u.searchParams.get('state')! }).toString();
        const back = new URL((await worker.fetch(new Request(cb), env)).headers.get('location')!);
        assert.ok(back.searchParams.get('ticket'), 'the worker handed back a ticket');
        back.searchParams.append('state', 'other');
        page = await (await realFetch(back)).text();
      },
    }),
    /did not finish/,
  );
  assert.match(page, /did not finish/);
});
