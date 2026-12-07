/**
 * addons/assistant/main/electron/allowance-signin.ts end to end: a fake system browser follows Google's redirect to the real loopback
 * server, and the code reaches the real allowance server code in-process, with Google's token endpoint mocked.
 */

import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync } from 'node:crypto';
import { signInWithGoogle } from '../main/electron/allowance-signin.js';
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

test('a Google sign-in from the app ends with a session for this device, and the PKCE pair matches', async () => {
  const env = makeEnv();
  const dev = device();
  let challenge = '';
  let verifierSeen = '';
  // Only the server's call to Google's token endpoint goes through the global fetch; the loopback redirect uses realFetch.
  globalThis.fetch = (async (_u: RequestInfo | URL, init?: RequestInit) => {
    const form = new URLSearchParams(String(init?.body));
    verifierSeen = form.get('code_verifier') ?? '';
    const claims = { iss: 'https://accounts.google.com', aud: env.GOOGLE_CLIENT_ID, sub: 'person-1', exp: Date.now() / 1000 + 600 };
    const part = (o: unknown) => b64url(new TextEncoder().encode(JSON.stringify(o)));
    return Response.json({ id_token: `${part({})}.${part(claims)}.x` });
  }) as typeof fetch;

  const session = await signInWithGoogle({
    serverUrl: 'https://allowance.test',
    clientId: env.GOOGLE_CLIENT_ID,
    deviceKey: dev.privateKey,
    devicePublicKey: dev.pub,
    fetchImpl: ((u: RequestInfo | URL, i?: RequestInit) => worker.fetch(new Request(String(u), i), env)) as typeof fetch,
    openExternal: async (url) => {
      const u = new URL(url);
      assert.equal(u.origin + u.pathname, 'https://accounts.google.com/o/oauth2/v2/auth');
      assert.equal(u.searchParams.get('scope'), 'openid');
      assert.equal(u.searchParams.get('code_challenge_method'), 'S256');
      challenge = u.searchParams.get('code_challenge') ?? '';
      const back = new URL(u.searchParams.get('redirect_uri')!);
      assert.equal(back.hostname, '127.0.0.1');
      // Google names itself in the redirect (RFC 9207).
      back.search = new URLSearchParams({ code: 'the-code', state: u.searchParams.get('state')!, iss: 'https://accounts.google.com' }).toString();
      const page = await realFetch(back);
      assert.match(await page.text(), /Signed in/);
    },
  });
  assert.equal(session.adventuresLeft, 25);
  assert.match(session.token, /^v1\./);
  assert.equal(createHash('sha256').update(verifierSeen).digest('base64url'), challenge);
});

test('a redirect with the wrong state does not sign in', async () => {
  const dev = device();
  await assert.rejects(
    signInWithGoogle({
      serverUrl: 'https://allowance.test',
      clientId: 'c',
      deviceKey: dev.privateKey,
      devicePublicKey: dev.pub,
      fetchImpl: (() => assert.fail('nothing reaches the server')) as typeof fetch,
      openExternal: async (url) => {
        const back = new URL(new URL(url).searchParams.get('redirect_uri')!);
        back.search = new URLSearchParams({ code: 'stolen', state: 'not-the-state' }).toString();
        await realFetch(back);
      },
    }),
    /did not finish/,
  );
});

/** Starts a Google sign-in whose redirect carries `query(state)`, and returns how it ended. Nothing reaches the server. */
async function googleRedirect(query: (state: string) => string): Promise<Error> {
  const dev = device();
  let page = '';
  const failed = await signInWithGoogle({
    serverUrl: 'https://allowance.test',
    clientId: 'c',
    deviceKey: dev.privateKey,
    devicePublicKey: dev.pub,
    fetchImpl: (() => assert.fail('nothing reaches the server')) as typeof fetch,
    openExternal: async (url) => {
      const u = new URL(url);
      const back = new URL(u.searchParams.get('redirect_uri')!);
      back.search = query(u.searchParams.get('state')!);
      page = await (await realFetch(back)).text();
    },
  }).then(
    () => assert.fail('signed in'),
    (e: Error) => e,
  );
  assert.match(page, /did not finish/);
  return failed;
}

test('a redirect that repeats the state does not sign in, even when the first one is right', async () => {
  const e = await googleRedirect((s) => `code=the-code&state=${s}&state=other`);
  assert.match(e.message, /did not finish/);
});

test('a redirect that carries two codes does not sign in', async () => {
  const e = await googleRedirect((s) => `code=one&code=two&state=${s}`);
  assert.match(e.message, /did not finish/);
});

test('a redirect with an empty code does not sign in', async () => {
  const e = await googleRedirect((s) => `code=&state=${s}`);
  assert.match(e.message, /did not finish/);
});

test('an error redirect for this sign-in says what Google said, even with a code beside it', async () => {
  assert.match((await googleRedirect((s) => `error=access_denied&state=${s}`)).message, /^access_denied$/);
  assert.match((await googleRedirect((s) => `code=the-code&error=access_denied&state=${s}`)).message, /^access_denied$/);
});

test('an error redirect with the wrong state does not put its words in front of the person', async () => {
  const e = await googleRedirect(() => 'error=Call+this+number&state=not-the-state');
  assert.equal(e.message, 'The sign-in page did not finish.');
});

test("a redirect naming an issuer other than Google's does not sign in", async () => {
  const e = await googleRedirect((s) => `code=the-code&state=${s}&iss=${encodeURIComponent('https://evil.example')}`);
  assert.match(e.message, /did not finish/);
});
