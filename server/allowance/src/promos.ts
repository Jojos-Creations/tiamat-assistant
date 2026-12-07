/**
 * Promo codes: made at run time through the admin routes (ADMIN_TOKEN), so a promotion needs no deploy. A code can
 * add free adventures or bonus credits, raise an account's daily cap on free runs until a day, open the model choice
 * in the alpha, or any of these. Each account redeems a code once, and a code stops at its use limit or its last day. Codes are stored
 * by hash, as invite codes are.
 */

import { constantTimeEqual } from './auth.js';
import type { DurableObjectState } from './env.js';
import { inviteHash } from './invites.js';
import { usdToNano } from './prices.js';
import { Serial } from './serial.js';
import { type SettingsLogEntry, type SettingValues, SETTINGS_LOG_LENGTH } from './settings.js';

/** What redeeming a code gives an account. `until` ends the raised cap; it means nothing without `dailyCapNano`. */
export interface PromoGrant {
  adventures?: number;
  dailyCapNano?: number;
  until: number;
  /** Opens the model choice on the account's alpha runs, within the alpha's daily cap. */
  strongModels?: boolean;
  /** Free bonus credits (cents of price), which never expire and have no cash value. */
  bonusCredits?: number;
}

export interface Promo extends PromoGrant {
  code: string;
  /** The last moment the code can be redeemed. */
  redeemBy: number;
  maxUses: number;
  uses: number;
}

export type PromoOp =
  | { op: 'create'; codeHash: string; promo: Promo }
  | { op: 'redeem'; codeHash: string; now: number }
  | { op: 'release'; codeHash: string }
  | { op: 'list' }
  /** Ties an invite code to the account that shares it; refused when another account already holds the code. */
  | { op: 'refClaim'; codeHash: string; accountId: string }
  /** The account an invite code belongs to. */
  | { op: 'refFind'; codeHash: string }
  | { op: 'settings' }
  /** Overrides the named settings; null takes an override away, back to the deployed value. */
  | { op: 'setSettings'; changes: Record<string, string | null>; now: number };

export type PromoReply =
  | { ok: true; grant?: PromoGrant; promos?: Promo[]; settings?: SettingValues; log?: SettingsLogEntry[]; accountId?: string }
  | { ok: false; reason: 'no_promo' | 'promo_exists' };

/** The raised daily cap while it lasts, else 0. */
export const promoCapNano = (cap: { nano: number; until: number } | undefined, now: number) => (cap && now < cap.until ? cap.nano : 0);

const DAY_MS = 86_400_000;

/**
 * The most a promo can cost in model use if every use is taken and spent in full: each adventure at the free model's
 * run limit, bonus credits at their model cost, and a raised cap used every day it lasts. The alpha model choice is
 * left out, since the alpha's own daily cap bounds it.
 */
export function promoWorstCaseUsd(p: Promo, adventureUsd: number, markup: number, now: number): number {
  const capDays = p.dailyCapNano ? Math.max(0, Math.ceil((p.until - now) / DAY_MS)) : 0;
  const perUse = (p.adventures ?? 0) * adventureUsd + (p.bonusCredits ?? 0) / 100 / markup + ((p.dailyCapNano ?? 0) / 1e9) * capDays;
  return Math.round(perUse * p.maxUses * 100) / 100;
}

/** A UTC day (YYYY-MM-DD) as the moment after it ends, so "until 2026-12-31" includes all of Dec 31. */
function endOfDay(day: unknown): number | undefined {
  if (typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return undefined;
  const t = Date.parse(`${day}T00:00:00Z`);
  return Number.isFinite(t) ? t + DAY_MS : undefined;
}

const whole = (v: unknown, max: number) => (Number.isSafeInteger(v) && (v as number) >= 0 && (v as number) <= max ? (v as number) : undefined);

/**
 * A promo from the admin's JSON: {code, adventures?, bonusCredits?, dailyCapUsd?, capUntil?, alphaModels?, redeemBy, maxUses}. It
 * must give something, and a raised cap needs its last day. Returns a sentence saying what is wrong otherwise.
 */
export function parsePromo(raw: unknown): Promo | string {
  const r = (raw ?? {}) as Record<string, unknown>;
  const code = typeof r.code === 'string' ? r.code.trim() : '';
  if (!/^[A-Za-z0-9-]{4,32}$/.test(code)) return 'code: 4 to 32 letters, digits or dashes';
  const adventures = r.adventures === undefined ? 0 : whole(r.adventures, 1000);
  if (adventures === undefined) return 'adventures: a whole number up to 1000';
  const bonusCredits = r.bonusCredits === undefined ? 0 : whole(r.bonusCredits, 10_000);
  if (bonusCredits === undefined) return 'bonusCredits: a whole number of credits (cents) up to 10000';
  const capUsd = r.dailyCapUsd === undefined ? '' : String(r.dailyCapUsd);
  const dailyCapNano = capUsd ? usdToNano(capUsd) : 0;
  if (capUsd && (dailyCapNano === 0 || dailyCapNano > 20e9)) return 'dailyCapUsd: more than 0 and at most 20';
  const until = endOfDay(r.capUntil);
  if (dailyCapNano > 0 && until === undefined) return 'capUntil: the last day of the raised cap, YYYY-MM-DD';
  if (r.alphaModels !== undefined && typeof r.alphaModels !== 'boolean') return 'alphaModels: true or false';
  const strongModels = r.alphaModels === true;
  if (adventures === 0 && bonusCredits === 0 && dailyCapNano === 0 && !strongModels) return 'give adventures, bonusCredits, dailyCapUsd, alphaModels, or a mix';
  const redeemBy = endOfDay(r.redeemBy);
  if (redeemBy === undefined) return 'redeemBy: the last day the code works, YYYY-MM-DD';
  const maxUses = whole(r.maxUses, 100_000);
  if (!maxUses) return 'maxUses: how many accounts may use it, 1 to 100000';
  return {
    code,
    ...(adventures ? { adventures } : {}),
    ...(bonusCredits ? { bonusCredits } : {}),
    ...(dailyCapNano ? { dailyCapNano } : {}),
    ...(strongModels ? { strongModels } : {}),
    until: until ?? 0,
    redeemBy,
    maxUses,
    uses: 0,
  };
}

/** Whether `header` is `Bearer <ADMIN_TOKEN>`; unset, nobody is. */
export function isAdmin(header: string | null, token: string | undefined): boolean {
  if (!token || token.length < 16) return false;
  return constantTimeEqual(header ?? '', `Bearer ${token}`);
}

export const promoHash = inviteHash;

/** The one admin store: promo codes and the run-time settings, so both change without a deploy. */
export class AdminStore {
  private readonly serial = new Serial();

  constructor(private readonly state: DurableObjectState) {}

  async fetch(request: Request): Promise<Response> {
    const op = (await request.json()) as PromoOp;
    return Response.json(await this.serial.run(() => this.apply(op)));
  }

  private async apply(op: PromoOp): Promise<PromoReply> {
    if (op.op === 'settings' || op.op === 'setSettings') return this.settings(op);
    if (op.op === 'refClaim' || op.op === 'refFind') {
      const holder = await this.state.storage.get<string>(`ref:${op.codeHash}`);
      if (op.op === 'refFind') return holder ? { ok: true, accountId: holder } : { ok: false, reason: 'no_promo' };
      if (holder !== undefined && holder !== op.accountId) return { ok: false, reason: 'promo_exists' };
      await this.state.storage.put(`ref:${op.codeHash}`, op.accountId);
      return { ok: true, accountId: op.accountId };
    }
    const index = (await this.state.storage.get<string[]>('index')) ?? [];
    if (op.op === 'list') {
      const promos = await Promise.all(index.map((h) => this.state.storage.get<Promo>(`promo:${h}`)));
      return { ok: true, promos: promos.filter((p): p is Promo => p !== undefined) };
    }
    const key = `promo:${op.codeHash}`;
    const promo = await this.state.storage.get<Promo>(key);
    if (op.op === 'create') {
      if (promo) return { ok: false, reason: 'promo_exists' };
      await this.state.storage.put(key, op.promo);
      await this.state.storage.put('index', [...index, op.codeHash]);
      return { ok: true };
    }
    if (op.op === 'release') {
      // The account had already used this code, so its use is handed back.
      if (promo) await this.state.storage.put(key, { ...promo, uses: Math.max(0, promo.uses - 1) });
      return { ok: true };
    }
    if (!promo || op.now >= promo.redeemBy || promo.uses >= promo.maxUses) return { ok: false, reason: 'no_promo' };
    await this.state.storage.put(key, { ...promo, uses: promo.uses + 1 });
    const { code: _c, redeemBy: _r, maxUses: _m, uses: _u, ...grant } = promo;
    return { ok: true, grant };
  }

  private async settings(op: Extract<PromoOp, { op: 'settings' | 'setSettings' }>): Promise<PromoReply> {
    const values = (await this.state.storage.get<SettingValues>('settings')) ?? {};
    const log = (await this.state.storage.get<SettingsLogEntry[]>('settingsLog')) ?? [];
    if (op.op === 'settings') return { ok: true, settings: values, log };
    for (const [k, v] of Object.entries(op.changes)) {
      if (v === null) delete values[k];
      else values[k] = v;
    }
    const nextLog = [...log, { at: new Date(op.now).toISOString(), changes: op.changes }].slice(-SETTINGS_LOG_LENGTH);
    await this.state.storage.put('settings', values);
    await this.state.storage.put('settingsLog', nextLog);
    return { ok: true, settings: values, log: nextLog };
  }
}
