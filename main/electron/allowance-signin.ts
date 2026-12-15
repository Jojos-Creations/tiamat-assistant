/**
 * Sign-in for free adventures. Google and Apple run in the system browser and come back to a one-off server on
 * 127.0.0.1: Google's code goes to the allowance server with a PKCE verifier, and Apple's is exchanged by the server
 * itself, which hands back a one-use ticket. Email sends a six-digit code. Every request is signed by this device.
 * No Electron import, so tests drive it with a fake browser.
 */

import type { KeyObject } from 'node:crypto';
import { type AuthorizationServer, calculatePKCECodeChallenge, generateRandomCodeVerifier, generateRandomState } from 'oauth4webapi';
import { signedRequest } from './allowance-client.js';
import { awaitRedirect, readRedirect } from './allowance-redirect.js';

const GOOGLE_AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const SIGN_IN_TIMEOUT_MS = 5 * 60_000;

export interface SignInOptions {
  serverUrl: string;
  deviceKey: KeyObject;
  /** The raw Ed25519 public key, base64url, the session is issued to. */
  devicePublicKey: string;
  /** A session this device already holds, such as a guest's: signing in keeps that profile and what it has left. */
  heldToken?: string;
  fetchImpl?: typeof fetch;
}

export interface BrowserSignInOptions extends SignInOptions {
  openExternal: (url: string) => Promise<void>;
  timeoutMs?: number;
}

export interface GoogleSignInOptions extends BrowserSignInOptions {
  clientId: string;
  authUrl?: string;
}

export interface Session {
  token: string;
  adventuresLeft: number;
  /** A profile that has not signed in yet. */
  guest: boolean;
}

const post = (o: SignInOptions, path: string, body: unknown, sessionToken?: string) =>
  signedRequest({ baseUrl: o.serverUrl, deviceKey: o.deviceKey, sessionToken, fetchImpl: o.fetchImpl }, 'POST', path, body, 30_000);

const sessionFrom = (json: Record<string, unknown>): Session | null =>
  typeof json.token === 'string'
    ? { token: json.token, adventuresLeft: typeof json.adventuresLeft === 'number' ? json.adventuresLeft : 0, guest: json.guest === true }
    : null;

async function session(o: SignInOptions, body: Record<string, string>): Promise<Session> {
  const { status, json } = await post(o, '/v1/session', { ...body, deviceKey: o.devicePublicKey }, o.heldToken);
  const made = status === 200 ? sessionFrom(json) : null;
  if (made) return made;
  if (json.error === 'wrong_code') throw new Error('That code is not right. Check the email and try again.');
  if (json.error === 'expired' || json.error === 'missing') throw new Error('That code has expired. Ask for a new one.');
  throw new Error(`The Tiamat Browser server refused the sign-in (${status}).`);
}

/** Runs the whole flow and returns the session the server issued. Throws with a sentence a person can read. */
export async function signInWithGoogle(o: GoogleSignInOptions): Promise<Session> {
  const verifier = generateRandomCodeVerifier();
  const challenge = await calculatePKCECodeChallenge(verifier);
  const state = generateRandomState();
  const url = new URL(o.authUrl ?? GOOGLE_AUTH_URL);
  // Google's issuer is its authorize endpoint's origin. Its iss is checked when present but not required: the state
  // already ties the redirect to this one-off server, and no other provider redirects to it.
  const google: AuthorizationServer = { issuer: url.origin, authorization_endpoint: url.href };
  const redirect = awaitRedirect((q) => readRedirect(google, { client_id: o.clientId }, q, state, 'code'), o.timeoutMs ?? SIGN_IN_TIMEOUT_MS);
  try {
    const port = await redirect.listening;
    const redirectUri = `http://127.0.0.1:${port}/callback`;
    url.search = new URLSearchParams({
      client_id: o.clientId,
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: 'openid',
      code_challenge: challenge,
      code_challenge_method: 'S256',
      state,
      prompt: 'select_account',
    }).toString();
    await o.openExternal(url.toString());
    const r = await redirect.result;
    if ('error' in r) throw new Error(r.error);
    return await session(o, { provider: 'google', code: r.value, codeVerifier: verifier, redirectUri });
  } finally {
    redirect.close();
  }
}

/** Apple: the server starts the flow, so it can exchange the code with its own key, and hands back a ticket for this device. */
export async function signInWithApple(o: BrowserSignInOptions): Promise<Session> {
  let state = '';
  // The hand-back comes from the allowance server, which started this flow for this device's key.
  const allowance: AuthorizationServer = { issuer: new URL(o.serverUrl).origin };
  const redirect = awaitRedirect((q) => readRedirect(allowance, { client_id: o.devicePublicKey }, q, state, 'ticket'), o.timeoutMs ?? SIGN_IN_TIMEOUT_MS);
  try {
    const port = await redirect.listening;
    const start = await post(o, '/v1/apple/start', { deviceKey: o.devicePublicKey, port: String(port) });
    if (start.status !== 200 || typeof start.json.authUrl !== 'string' || typeof start.json.state !== 'string') {
      throw new Error(`The Tiamat Browser server could not start an Apple sign-in (${start.status}).`);
    }
    // The server may be one a developer pointed the app at, so its address is not opened unless it is a web page.
    if (!start.json.authUrl.startsWith('https://')) throw new Error('The Tiamat Browser server sent an Apple sign-in address that is not a secure web page.');
    state = start.json.state;
    await o.openExternal(start.json.authUrl);
    const r = await redirect.result;
    if ('error' in r) throw new Error(r.error);
    return await session(o, { provider: 'apple', state, ticket: r.value });
  } finally {
    redirect.close();
  }
}

/**
 * A guest profile for a device that has not signed in, so a few adventures work before any sign-in. The server
 * returns this device's existing guest profile if it has one. Refused, it gives the server's reason instead.
 */
export async function startGuestProfile(o: SignInOptions): Promise<Session | { refused: string; status: number }> {
  const { status, json } = await post(o, '/v1/profile', { deviceKey: o.devicePublicKey });
  const made = status === 200 ? sessionFrom(json) : null;
  return made ?? { refused: typeof json.error === 'string' ? json.error : '', status };
}

/** Email, step one: the server sends a six-digit code to the address. */
export async function startEmailSignIn(o: SignInOptions, email: string): Promise<void> {
  const { status, json } = await post(o, '/v1/email/start', { email, deviceKey: o.devicePublicKey });
  if (status === 200) return;
  const why: Record<string, string> = {
    bad_email: 'That does not look like an email address.',
    throwaway_email: 'Use an email address you keep. Throwaway inboxes cannot sign in.',
    too_soon: 'A code was just sent. Wait a minute before asking for another.',
    too_many_today: 'That address has had too many codes today. Try again tomorrow.',
    too_many_emails: 'This device has asked for too many codes today. Try again tomorrow.',
    too_many_emails_from_ip: 'Too many codes were asked for from this connection today. Try Google or Apple, or try again tomorrow.',
    email_daily_cap: 'Sign-in emails are paused for today. Try Google or Apple, or try again tomorrow.',
  };
  throw new Error(why[String(json.error)] ?? `The Tiamat Browser server could not send the code (${status}).`);
}

/** Email, step two: the code from the email becomes a session for this device. */
export function finishEmailSignIn(o: SignInOptions, email: string, code: string): Promise<Session> {
  return session(o, { provider: 'email', email, code: code.trim() });
}
