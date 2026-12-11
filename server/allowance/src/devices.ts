/**
 * Which accounts have signed in on one device key, as a Durable Object named by that key. Only the first few
 * accounts on a device get the welcome adventures, so making new accounts on one machine earns nothing.
 */

import type { DurableObjectState } from './env.js';
import { Serial } from './serial.js';

/** Accounts on one device that still get the welcome adventures. */
export const WELCOMED_ACCOUNTS_PER_DEVICE = 2;

/** Sign-in codes one device may have emailed per day, whatever the addresses. */
export const EMAILS_PER_DEVICE_PER_DAY = 10;

/** New guest profiles one internet address may start per day. The same registry, named by the address's hash, counts them. */
export const GUEST_PROFILES_PER_IP_PER_DAY = 3;

/** Sign-in codes one internet address may have emailed per day, whatever the devices and inboxes. */
export const EMAILS_PER_IP_PER_DAY = 5;

interface State {
  accounts: string[];
  nonces: Record<string, number>;
  emailDay?: string;
  emailsToday?: number;
  /** The one guest profile this device key was given; asking again returns it rather than a new grant. */
  guestProfile?: string;
  /** Outcomes and failure reports sent today, by kind, against server/allowance/src/stats.ts's daily caps (per key, or per address in a registry named by one). */
  quotaDay?: string;
  quotas?: Record<string, number>;
  /** For a registry named by an address: guest profiles started, and sign-in codes emailed, from it today. */
  guestDay?: string;
  guestsToday?: number;
  ipEmailDay?: string;
  ipEmailsToday?: number;
  /** This device key passed the bot check on a request that asks for one. */
  human?: boolean;
}

export type DeviceOp =
  | { op: 'signIn'; accountId: string; nonce: string; forgetAt: number; now: number }
  | { op: 'spendNonce'; nonce: string; forgetAt: number; now: number }
  | { op: 'emailSend'; now: number }
  | { op: 'guest'; profileId?: string }
  | { op: 'ipGuest'; now: number }
  | { op: 'ipEmail'; now: number }
  | { op: 'human'; set?: boolean }
  /** Whether this key was given a guest profile or signed in to an account; reads only, so an unknown key leaves nothing behind. */
  | { op: 'known' }
  | { op: 'quota'; kind: 'outcome' | 'report'; cap: number; now: number };
export type DeviceReply =
  | { ok: true; welcomed: boolean; profileId?: string; human?: boolean; known?: boolean }
  | { ok: false; reason: 'replayed' | 'too_many_emails' | 'too_many_emails_from_ip' | 'too_many_guests' | 'too_many_today' };

export class DeviceRegistry {
  private readonly serial = new Serial();

  constructor(private readonly state: DurableObjectState) {}

  async fetch(request: Request): Promise<Response> {
    const op = (await request.json()) as DeviceOp;
    return Response.json(await this.serial.run(() => this.apply(op)));
  }

  private async apply(op: DeviceOp): Promise<DeviceReply> {
    const s = (await this.state.storage.get<State>('state')) ?? { accounts: [], nonces: {} };
    if (op.op === 'known') return { ok: true, welcomed: false, known: s.accounts.length > 0 || s.guestProfile !== undefined };
    if (op.op === 'guest') {
      if (!s.guestProfile && op.profileId) {
        s.guestProfile = op.profileId;
        await this.state.storage.put('state', s);
      }
      return { ok: true, welcomed: false, ...(s.guestProfile ? { profileId: s.guestProfile } : {}) };
    }
    if (op.op === 'human') {
      if (op.set && !s.human) {
        s.human = true;
        await this.state.storage.put('state', s);
      }
      return { ok: true, welcomed: false, human: s.human === true };
    }
    if (op.op === 'quota') {
      const day = new Date(op.now).toISOString().slice(0, 10);
      if (s.quotaDay !== day) {
        s.quotaDay = day;
        s.quotas = {};
      }
      const used = s.quotas?.[op.kind] ?? 0;
      if (used >= op.cap) return { ok: false, reason: 'too_many_today' };
      s.quotas = { ...s.quotas, [op.kind]: used + 1 };
      await this.state.storage.put('state', s);
      return { ok: true, welcomed: false };
    }
    if (op.op === 'ipGuest') {
      const today = new Date(op.now).toISOString().slice(0, 10);
      if (s.guestDay !== today) {
        s.guestDay = today;
        s.guestsToday = 0;
      }
      if ((s.guestsToday ?? 0) >= GUEST_PROFILES_PER_IP_PER_DAY) return { ok: false, reason: 'too_many_guests' };
      s.guestsToday = (s.guestsToday ?? 0) + 1;
      await this.state.storage.put('state', s);
      return { ok: true, welcomed: false };
    }
    if (op.op === 'ipEmail') {
      const today = new Date(op.now).toISOString().slice(0, 10);
      if (s.ipEmailDay !== today) {
        s.ipEmailDay = today;
        s.ipEmailsToday = 0;
      }
      if ((s.ipEmailsToday ?? 0) >= EMAILS_PER_IP_PER_DAY) return { ok: false, reason: 'too_many_emails_from_ip' };
      s.ipEmailsToday = (s.ipEmailsToday ?? 0) + 1;
      await this.state.storage.put('state', s);
      return { ok: true, welcomed: false };
    }
    if (op.op === 'emailSend') {
      const today = new Date(op.now).toISOString().slice(0, 10);
      if (s.emailDay !== today) {
        s.emailDay = today;
        s.emailsToday = 0;
      }
      if ((s.emailsToday ?? 0) >= EMAILS_PER_DEVICE_PER_DAY) return { ok: false, reason: 'too_many_emails' };
      s.emailsToday = (s.emailsToday ?? 0) + 1;
      await this.state.storage.put('state', s);
      return { ok: true, welcomed: false };
    }
    // No prototype, so a nonce spelled like one of its properties is read and written as itself.
    s.nonces = Object.assign(Object.create(null), s.nonces);
    for (const [n, t] of Object.entries(s.nonces)) if (t <= op.now) delete s.nonces[n];
    if (s.nonces[op.nonce] !== undefined) return { ok: false, reason: 'replayed' };
    s.nonces[op.nonce] = op.forgetAt;
    if (op.op === 'spendNonce') {
      await this.state.storage.put('state', s);
      return { ok: true, welcomed: false };
    }
    let index = s.accounts.indexOf(op.accountId);
    if (index < 0) {
      s.accounts.push(op.accountId);
      index = s.accounts.length - 1;
    }
    await this.state.storage.put('state', s);
    return { ok: true, welcomed: index < WELCOMED_ACCOUNTS_PER_DEVICE };
  }
}
