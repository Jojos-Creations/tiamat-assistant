/**
 * Everything funded turns may spend in one UTC day, across all accounts: one Durable Object, so the cap is exact.
 * A reservation a crashed request never settles stays held until the day ends, which errs on the side of spending less.
 */

import type { DurableObjectState } from './env.js';
import { Serial } from './serial.js';

interface State {
  day: string;
  spentNano: number;
  reservedNano: number;
  /** Sign-in emails sent today, against the mail service's daily quota. */
  emails?: number;
  /** The part of today's spending that guest profiles made, held to its own smaller cap. */
  guestSpentNano?: number;
  guestReservedNano?: number;
  /** Turns today's cap turned away, the guests' share of them, and when the first was. */
  refused?: number;
  guestRefused?: number;
  firstRefusedAt?: number;
}

export type BudgetOp =
  | { op: 'reserve'; nano: number; capNano: number; guestCapNano?: number; now: number }
  | { op: 'settle'; reservedNano: number; actualNano: number; guest?: boolean; now: number }
  | { op: 'read'; now: number }
  | { op: 'email'; cap: number; now: number };

export type BudgetReply = {
  ok: boolean;
  spentNano: number;
  reservedNano: number;
  guestFull?: boolean;
  /** The day the numbers are for, which a read just after midnight needs to know. */
  day: string;
  guestSpentNano: number;
  refused: number;
  guestRefused: number;
  firstRefusedAt?: number;
};

const day = (now: number) => new Date(now).toISOString().slice(0, 10);

export class GlobalBudget {
  private readonly serial = new Serial();

  constructor(private readonly state: DurableObjectState) {}

  async fetch(request: Request): Promise<Response> {
    const op = (await request.json()) as BudgetOp;
    return Response.json(await this.serial.run(() => this.apply(op)));
  }

  private async apply(op: BudgetOp): Promise<BudgetReply> {
    let s = (await this.state.storage.get<State>('state')) ?? { day: day(op.now), spentNano: 0, reservedNano: 0 };
    if (s.day !== day(op.now)) s = { day: day(op.now), spentNano: 0, reservedNano: 0 };
    // A read stores nothing: a reader whose clock is a moment behind must not roll a day that has already begun back.
    if (op.op === 'read') return this.reply(s, true, false);
    let ok = true;
    let guestFull = false;
    if (op.op === 'reserve') {
      ok = s.spentNano + s.reservedNano + op.nano <= op.capNano;
      // A guest's turn must also fit the guests' share; only that refusal is one signing in would lift.
      if (ok && op.guestCapNano !== undefined) {
        guestFull = (s.guestSpentNano ?? 0) + (s.guestReservedNano ?? 0) + op.nano > op.guestCapNano;
        ok = !guestFull;
        if (ok) s.guestReservedNano = (s.guestReservedNano ?? 0) + op.nano;
      }
      if (ok) s.reservedNano += op.nano;
      else {
        s.refused = (s.refused ?? 0) + 1;
        if (guestFull) s.guestRefused = (s.guestRefused ?? 0) + 1;
        s.firstRefusedAt ??= op.now;
      }
    } else if (op.op === 'email') {
      ok = (s.emails ?? 0) < op.cap;
      if (ok) s.emails = (s.emails ?? 0) + 1;
    } else if (op.op === 'settle') {
      s.reservedNano = Math.max(0, s.reservedNano - op.reservedNano);
      s.spentNano += op.actualNano;
      if (op.guest) {
        s.guestReservedNano = Math.max(0, (s.guestReservedNano ?? 0) - op.reservedNano);
        s.guestSpentNano = (s.guestSpentNano ?? 0) + op.actualNano;
      }
    }
    await this.state.storage.put('state', s);
    return this.reply(s, ok, guestFull);
  }

  private reply(s: State, ok: boolean, guestFull: boolean): BudgetReply {
    return {
      ok,
      spentNano: s.spentNano,
      reservedNano: s.reservedNano,
      ...(guestFull ? { guestFull } : {}),
      day: s.day,
      guestSpentNano: s.guestSpentNano ?? 0,
      refused: s.refused ?? 0,
      guestRefused: s.guestRefused ?? 0,
      ...(s.firstRefusedAt !== undefined ? { firstRefusedAt: s.firstRefusedAt } : {}),
    };
  }
}
