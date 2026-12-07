/**
 * Free adventures through the Tiamat sign-in: the nonce a Tiamat sign-in starts with, and the ID token it returns
 * sent to the allowance server. A held signed-in session (not a guest's) is linked only after the person says yes,
 * so on a shared computer one person's credits never pass to another's Tiamat account unasked. No Electron import,
 * so tests drive it against the real server code.
 */

import { createHash, type KeyObject, randomBytes } from 'node:crypto';
import type { LinkAsk } from '../../host-types.js';
import { signedRequest } from './allowance-client.js';

export interface HeldSession {
  token: string;
  guest: boolean;
  /** Set on a session this module saved: the Tiamat account it belongs to. */
  tiamatSub?: string;
}

/**
 * - `off`: no ID token or nothing to send it to; the Tiamat sign-in leaves free adventures alone.
 * - `asked`: a signed-in session is held, so the person is asked first.
 * - `kept-apart`: the Tiamat account already had free adventures of its own; the held ones stayed on their sign-in.
 * - `unavailable`: the allowance server cannot check Tiamat tokens yet; the held session is kept.
 */
export type LinkOutcome = 'off' | 'linked' | 'asked' | 'kept-apart' | 'unavailable' | 'refused';

export interface TiamatLinkDeps {
  /** The allowance server, or null in a build without one. */
  serverUrl(): string | null;
  deviceKey(): KeyObject | null;
  devicePublicKey(key: KeyObject): string;
  held(): HeldSession | null;
  save(session: { token: string; tiamatSub: string }): void;
  forget(): void;
  /** The held session's balance, for the ask; null fields when it cannot be read. */
  balance(): Promise<LinkAsk>;
  fetchImpl?: typeof fetch;
}

/** The nonce for `deviceKey` and `challenge`; server/allowance/src/tiamat-id.ts's tiamatNonce makes the same. */
export const tiamatNonce = (deviceKey: string, challenge: string): string =>
  createHash('sha256').update(`tiamat-allowance\n${deviceKey}\n${challenge}`).digest('base64url');

export const ANSWER_EXPIRED = 'That sign-in is too old to finish. Sign in to Tiamat again from the Tiamat menu.';
export const KEPT_APART = 'Your Tiamat account already had free adventures of its own, so it keeps those. The ones on this computer stay with the sign-in they came from.';

export function createTiamatLink(deps: TiamatLinkDeps) {
  let challenge: string | null = null;
  let pending: { idToken: string; challenge: string; sub: string; ask: LinkAsk } | null = null;

  async function send(idToken: string, ch: string, sub: string, heldToken: string | undefined): Promise<LinkOutcome> {
    const serverUrl = deps.serverUrl();
    const key = deps.deviceKey();
    if (!serverUrl || !key) return 'off';
    const body = { provider: 'tiamat', idToken, challenge: ch, deviceKey: deps.devicePublicKey(key) };
    const { status, json } = await signedRequest({ baseUrl: serverUrl, deviceKey: key, sessionToken: heldToken, fetchImpl: deps.fetchImpl }, 'POST', '/v1/session', body, 30_000);
    if (status === 503 && json.error === 'tiamat_unavailable') return 'unavailable';
    if (status !== 200 || typeof json.token !== 'string') return 'refused';
    deps.save({ token: json.token, tiamatSub: sub });
    return json.linked === false ? 'kept-apart' : 'linked';
  }

  return {
    /** The nonce for the Tiamat sign-in about to start, or null when there is no allowance server or device key. */
    nonce(): string | null {
      const key = deps.serverUrl() ? deps.deviceKey() : null;
      if (!key) return null;
      challenge = randomBytes(16).toString('base64url');
      pending = null;
      return tiamatNonce(deps.devicePublicKey(key), challenge);
    },

    /** After the Tiamat sign-in: links straight away, or holds the token for the ask. Never throws. */
    async finish(idToken: string | null, sub: string | null): Promise<LinkOutcome> {
      const ch = challenge;
      challenge = null;
      if (!idToken || !sub || !ch) return 'off';
      const held = deps.held();
      if (held && !held.guest && held.tiamatSub !== sub) {
        const ask = await deps.balance().catch((): LinkAsk => ({ freeUsesLeft: null, credits: 0 }));
        pending = { idToken, challenge: ch, sub, ask };
        return 'asked';
      }
      return send(idToken, ch, sub, held?.token).catch((): LinkOutcome => 'refused');
    },

    /** The question waiting for the person, if any. */
    ask: (): LinkAsk | null => pending?.ask ?? null,

    /**
     * The person's answer. Yes links the held profile to the Tiamat account; no signs this computer in to the Tiamat
     * account's own free adventures and leaves the held ones on the sign-in they came from.
     */
    async answer(keep: boolean): Promise<LinkOutcome> {
      const p = pending;
      pending = null;
      if (!p) throw new Error(ANSWER_EXPIRED);
      const outcome = await send(p.idToken, p.challenge, p.sub, keep ? deps.held()?.token : undefined);
      if (outcome === 'refused') throw new Error(ANSWER_EXPIRED);
      if (outcome === 'unavailable') throw new Error('Free adventures cannot join your Tiamat account just now. Your free adventures here are unchanged.');
      return outcome;
    },

    /** Signing out of Tiamat ends the free adventures it opened; the device key stays. */
    signedOut(): void {
      challenge = null;
      pending = null;
      if (deps.held()?.tiamatSub) deps.forget();
    },
  };
}

export type TiamatLink = ReturnType<typeof createTiamatLink>;
