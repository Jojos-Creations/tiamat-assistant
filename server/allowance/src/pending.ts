/**
 * Short-lived sign-in state, as a Durable Object per flow: an Apple sign-in between its start and the app's
 * session request, or the code emailed to one address. Everything here expires within minutes.
 */

import type { DurableObjectState } from './env.js';
import { Serial } from './serial.js';

/** How long an emailed code works, how often one address may be sent a code, and how many each day. */
export const EMAIL_CODE_TTL_MS = 10 * 60_000;
export const EMAIL_RESEND_MS = 60_000;
export const EMAIL_SENDS_PER_DAY = 5;
/**
 * Wrong guesses one address allows per day, across all its codes; six digits and five tries is a 1 in 200,000
 * chance a day. A new code does not reset them, or each resend would buy five more.
 */
export const EMAIL_MAX_TRIES = 5;

interface Flow {
  value: Record<string, unknown>;
  exp: number;
}

interface EmailState {
  codeHash?: string;
  deviceKey?: string;
  exp?: number;
  tries: number;
  lastSent: number;
  day: string;
  sentToday: number;
}

export type PendingOp =
  | { op: 'put'; value: Record<string, unknown>; exp: number }
  | { op: 'take'; now: number }
  | { op: 'emailIssue'; codeHash: string; deviceKey: string; now: number }
  | { op: 'emailCheck'; codeHash: string; deviceKey: string; now: number };

export type PendingReply =
  | { ok: true; value?: Record<string, unknown> }
  | { ok: false; reason: 'missing' | 'too_soon' | 'too_many_today' | 'wrong_code' | 'expired' };

const day = (now: number) => new Date(now).toISOString().slice(0, 10);

export class PendingStore {
  private readonly serial = new Serial();

  constructor(private readonly state: DurableObjectState) {}

  async fetch(request: Request): Promise<Response> {
    const op = (await request.json()) as PendingOp;
    return Response.json(await this.serial.run(() => this.apply(op)));
  }

  private async apply(op: PendingOp): Promise<PendingReply> {
    const storage = this.state.storage;
    if (op.op === 'put') {
      await storage.put<Flow | null>('flow', { value: op.value, exp: op.exp });
      return { ok: true };
    }
    if (op.op === 'take') {
      const flow = await storage.get<Flow | null>('flow');
      // One use: whatever happens next, this flow cannot be taken again.
      await storage.put<Flow | null>('flow', null);
      if (!flow || flow.exp <= op.now) return { ok: false, reason: 'missing' };
      return { ok: true, value: flow.value };
    }

    const s = (await storage.get<EmailState>('email')) ?? { tries: 0, lastSent: 0, day: '', sentToday: 0 };
    if (op.op === 'emailIssue') {
      if (s.day !== day(op.now)) {
        s.day = day(op.now);
        s.sentToday = 0;
        s.tries = 0;
      }
      if (op.now - s.lastSent < EMAIL_RESEND_MS) return { ok: false, reason: 'too_soon' };
      if (s.sentToday >= EMAIL_SENDS_PER_DAY || s.tries >= EMAIL_MAX_TRIES) return { ok: false, reason: 'too_many_today' };
      Object.assign(s, { codeHash: op.codeHash, deviceKey: op.deviceKey, exp: op.now + EMAIL_CODE_TTL_MS, lastSent: op.now });
      s.sentToday += 1;
      await storage.put('email', s);
      return { ok: true };
    }

    if (!s.codeHash || s.deviceKey !== op.deviceKey) return { ok: false, reason: 'missing' };
    if ((s.exp ?? 0) <= op.now || s.tries >= EMAIL_MAX_TRIES) return { ok: false, reason: 'expired' };
    if (s.codeHash !== op.codeHash) {
      s.tries += 1;
      await storage.put('email', s);
      return { ok: false, reason: 'wrong_code' };
    }
    s.codeHash = undefined;
    s.tries = 0;
    await storage.put('email', s);
    return { ok: true };
  }
}
