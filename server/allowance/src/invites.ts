/**
 * Alpha places. The codes themselves live in the ALPHA_INVITE_CODES secret; this object remembers which account
 * claimed each one, by the code's hash, so one code lets in one person. It also hands out the ALPHA_OPEN_SEATS places
 * that need no code, one per account, in the order accounts first ask, and the friends each tester lets in with their own
 * invite code, within limits the tester never sees.
 */

import { constantTimeEqual, sha256Hex } from './auth.js';
import type { DurableObjectState } from './env.js';
import { Serial } from './serial.js';

/** Wrong or used codes one account may try per UTC day before it is told to wait. */
export const INVITE_TRIES_PER_DAY = 5;

export const inviteHash = (code: string) => sha256Hex(new TextEncoder().encode(code.trim()));

/**
 * The hashes of the codes in ALPHA_INVITE_CODES: each entry is either a plain code or `sha256:<hex>` of one, so the
 * secret can hold hashes only.
 */
export async function inviteHashes(list: string | undefined): Promise<string[]> {
  const entries = (list ?? '').split(',').map((c) => c.trim()).filter((c) => c.length > 0);
  return Promise.all(entries.map((e) => (e.startsWith('sha256:') ? Promise.resolve(e.slice('sha256:'.length).toLowerCase()) : inviteHash(e))));
}

/** Whether `codeHash` is one of `hashes`; every entry is compared, so timing says nothing about which. */
export function matchesInvite(codeHash: string, hashes: readonly string[]): boolean {
  let found = false;
  for (const h of hashes) found = constantTimeEqual(codeHash, h) || found;
  return found;
}

/** The hidden limits on friends a tester's invite code lets in: per UTC day and in all per tester, and for everyone. */
export interface FriendLimits {
  perDay: number;
  perTester: number;
  total: number;
}

export type InviteOp =
  | { op: 'claim'; codeHash: string; accountId: string }
  | { op: 'seat'; accountId: string; seats: number }
  | { op: 'friend'; inviterId: string; accountId: string; day: string; limits: FriendLimits }
  | { op: 'counts' };
export type InviteReply = { ok: true } | { ok: false; reason: 'invite_used' | 'seats_full' | 'friends_full' | 'friends_today' };
/** How many places are taken, as totals only: open seats, invite codes claimed, friends let in and the most by one tester. */
export interface InviteCounts {
  seatsTaken: number;
  codesClaimed: number;
  friendsAdmitted: number;
  mostFriendsByOne: number;
}

export class AlphaInvites {
  private readonly serial = new Serial();

  constructor(private readonly state: DurableObjectState) {}

  async fetch(request: Request): Promise<Response> {
    const op = (await request.json()) as InviteOp;
    return Response.json(await this.serial.run(() => this.apply(op)));
  }

  private async apply(op: InviteOp): Promise<InviteReply | InviteCounts> {
    if (op.op === 'counts') {
      const claims = await this.state.storage.list<string>({ prefix: 'claim:' });
      const byTester = await this.state.storage.list<number>({ prefix: 'friendsBy:' });
      return {
        seatsTaken: (await this.state.storage.get<number>('seatsTaken')) ?? 0,
        codesClaimed: claims.size,
        friendsAdmitted: (await this.state.storage.get<number>('friendsAdmitted')) ?? 0,
        mostFriendsByOne: Math.max(0, ...byTester.values()),
      };
    }
    if (op.op === 'seat') return this.seat(op.accountId, op.seats);
    if (op.op === 'friend') return this.friend(op);
    const key = `claim:${op.codeHash}`;
    const holder = await this.state.storage.get<string>(key);
    // Claiming again from the same account succeeds, so a retried request does not lock its owner out.
    if (holder !== undefined && holder !== op.accountId) return { ok: false, reason: 'invite_used' };
    if (holder === undefined) await this.state.storage.put(key, op.accountId);
    return { ok: true };
  }

  private async seat(accountId: string, seats: number): Promise<InviteReply> {
    // Asking again from a seated account succeeds, so a retried request does not lose its place.
    if ((await this.state.storage.get<true>(`seat:${accountId}`)) === true) return { ok: true };
    const taken = (await this.state.storage.get<number>('seatsTaken')) ?? 0;
    if (taken >= seats) return { ok: false, reason: 'seats_full' };
    await this.state.storage.put('seatsTaken', taken + 1);
    await this.state.storage.put(`seat:${accountId}`, true);
    return { ok: true };
  }

  private async friend(op: Extract<InviteOp, { op: 'friend' }>): Promise<InviteReply> {
    // A friend already let in succeeds again, so a retried request does not use up a second place.
    if ((await this.state.storage.get<string>(`friend:${op.accountId}`)) !== undefined) return { ok: true };
    const admitted = (await this.state.storage.get<number>('friendsAdmitted')) ?? 0;
    const byTester = (await this.state.storage.get<number>(`friendsBy:${op.inviterId}`)) ?? 0;
    if (admitted >= op.limits.total || byTester >= op.limits.perTester) return { ok: false, reason: 'friends_full' };
    const today = (await this.state.storage.get<{ day: string; n: number }>(`friendsDay:${op.inviterId}`)) ?? { day: op.day, n: 0 };
    const n = today.day === op.day ? today.n : 0;
    if (n >= op.limits.perDay) return { ok: false, reason: 'friends_today' };
    await this.state.storage.put(`friend:${op.accountId}`, op.inviterId);
    await this.state.storage.put('friendsAdmitted', admitted + 1);
    await this.state.storage.put(`friendsBy:${op.inviterId}`, byTester + 1);
    await this.state.storage.put(`friendsDay:${op.inviterId}`, { day: op.day, n: n + 1 });
    return { ok: true };
  }
}
