/**
 * One account's allowance, as a Durable Object: adventures left, the runs in flight, and what the account spent
 * today. Every check happens before Anthropic is called, inside one serial section, so concurrent turns cannot
 * overspend it.
 */

import type { DurableObjectNamespace, DurableObjectState } from './env.js';
import { publishCredits } from './account-events.js';
import type { ActChoice, ActEffort } from '../../../act/models.js';
import { INVITE_TRIES_PER_DAY } from './invites.js';
import { costNano, FUNDED_FALLBACK_MODEL, FUNDED_MODEL, PAID_DEFAULT_MODEL, PAID_FALLBACK_MODELS } from './prices.js';
import { type PromoGrant, promoCapNano } from './promos.js';
import {
  applyPlanLevel,
  applyPlanStatus,
  applyPurchase,
  haikuLive,
  applyRefund,
  buyLiteMonth,
  type BillingState,
  addBonus,
  adsOffUntil,
  chargePaid,
  creditsToNano,
  dailyLimitCredits,
  MAX_DAILY_LIMIT_CREDITS,
  overPaidDailyCap,
  paidSpentTodayNano,
  planLive,
  type Purchase,
  refundRun,
  renewLite,
  spendableNano,
} from './billing.js';
import { runSpendLimitNano, SERVER_RUN_LIMIT_FACTOR } from '../../../act/cost.js';
import { Serial } from './serial.js';
import { acceptReferral, countReferralRun, type ReferralState, rewardReferrer, rewardsThisYear } from './referrals.js';

/**
 * Calls one run may make, by the step mode the person picked (addons/assistant/act/run-modes.ts: Fast 10 turns, Accurate 25), plus
 * room for retried calls, the one stronger retry and the screenshot last chance. A run that names no mode gets Accurate's.
 */
export const MAX_CALLS_BY_MODE = { fast: 16, accurate: 31 } as const;
export type RunMode = keyof typeof MAX_CALLS_BY_MODE;
/** A run that has not finished in this long is over. */
export const RUN_TTL_MS = 20 * 60_000;

interface Run {
  exp: number;
  calls: number;
  maxCalls?: number;
  fallbackUsed: boolean;
  lastType?: string;
  /** What the run's settled turns cost, against runSpendLimitNano. */
  spentNano?: number;
  /** Billed to bought tokens, on the model and effort the person picked, instead of being one free adventure. */
  paid?: { model: string; effort: ActEffort };
  /** What this paid run took from bonus and from bought credits, so an unfinished run can be given it back. */
  spentBonus?: number;
  spentPaid?: number;
  /** A monthly plan's Haiku run: no adventure used, no credits, held to the plan's daily fair-use cap. */
  plan?: boolean;
  /** The app said the run is over; a second end gives nothing back. */
  ended?: boolean;
  /** A free or plan run's model and retry, fixed when it starts so changing FREE_MODEL never switches a run midway. */
  free?: { model: string; fallback?: string };
  /** Started while the account was in the alpha: it used no adventure and is held to the alpha's daily cap. */
  alpha?: boolean;
  /** Counted once in alphaDone. */
  counted?: boolean;
  /** Counted once toward a pending referral. */
  refCounted?: boolean;
}

/** The run stored under `id`; a name only the object's prototype holds (`constructor`) is no run. */
const runOf = (s: State, id: string): Run | undefined => (Object.hasOwn(s.runs, id) ? s.runs[id] : undefined);

interface State extends ReferralState {
  adventures: number;
  welcomed: boolean;
  runs: Record<string, Run>;
  day: string;
  spentTodayNano: number;
  reservedNano: number;
  /** Nonces seen inside the clock window, with when each may be forgotten. */
  nonces?: Record<string, number>;
  /** A profile made without signing in: few adventures, and a smaller share of the day's pool. */
  guest?: boolean;
  /** A sign-in account that first signed in from a guest profile; its allowance lives on that profile's ledger. */
  aliasOf?: string;
  /** The Tiamat account whose apps listen for this ledger's credits; set by the sign-in, absent for any other account. */
  tiamatId?: string;
  /** The UTC day the free refill last ran; an account made without a welcome never gets one (noRefill). */
  refillDay?: string;
  noRefill?: boolean;
  /** A promo code's raised daily cap on free runs, until its end; the larger of two live promos wins. */
  promoCap?: { nano: number; until: number };
  /** Promo codes this account redeemed, by hash, so one code counts once per account. */
  promos?: string[];
  /** Joined the alpha with an invite code: until the alpha ends, free runs use no adventures. */
  alpha?: boolean;
  /** Alpha runs that reached `done`, as the server saw them; enough of them open the stronger models. */
  alphaDone?: number;
  /** A promo code opened the stronger models for this account's alpha runs, whatever its count. */
  strongUnlocked?: boolean;
  /** When the reward ad's die was last rolled. */
  rolledAt?: number;
  /** Wrong or used invite codes tried today, against INVITE_TRIES_PER_DAY. */
  inviteDay?: string;
  inviteFails?: number;
}

/**
 * Whether a turn on `model` reserving `reserveNano` could take the run past its spend limit. Looser than the app's own
 * limit (SERVER_RUN_LIMIT_FACTOR), so the app stops first and says why; this only holds a client that does not.
 */
const overRunLimit = (run: Run, model: string, reserveNano: number) =>
  (run.spentNano ?? 0) + reserveNano > runSpendLimitNano(model) * SERVER_RUN_LIMIT_FACTOR;

/** Whether the account has credits left (bought or bonus); only then does a run's model and effort choice apply. */
const isPaid = (s: State) => spendableNano(s) > 0;

/**
 * Every `every` UTC days (1 when unset), tops a signed-in account's free adventures back up to `refill`. A top-up,
 * not a gift that piles up, so an account left alone for a month still has only `refill` waiting.
 */
function refillFree(s: State, refill: number | undefined, every: number | undefined, now: number): void {
  if (!refill || s.guest || s.aliasOf || s.noRefill) return;
  if (s.refillDay && Date.parse(day(now)) - Date.parse(s.refillDay) < (every || 1) * 86_400_000) return;
  s.refillDay = day(now);
  if (s.adventures < refill) s.adventures = refill;
}

/**
 * Whether this account's alpha runs may use the model the person picked: a promo opened it, or the account finished
 * `after` alpha runs. 0 or unset turns the count off. Still held to the alpha's daily cap and each run's spend limit.
 */
const strongOpen = (s: State, after: number | undefined) => s.strongUnlocked === true || (!!after && (s.alphaDone ?? 0) >= after);

/** The balance fields every account-shaped reply carries. */
function balance(s: State, now: number) {
  return {
    paid: isPaid(s),
    creditsNano: Math.max(0, spendableNano(s)),
    bonusNano: s.bonusNano ?? 0,
    ...(s.plan && planLive(s, now) ? { planEnds: s.plan.periodEnd, planSubId: s.plan.subId, ...(s.plan.level ? { planLevel: s.plan.level } : {}), ...(s.plan.canceled ? { planCanceled: true } : {}) } : {}),
    ...((s.haikuUntil ?? 0) > now ? { haikuUntil: s.haikuUntil } : {}),
    ...(s.liteAutoRenew ? { liteAutoRenew: true } : {}),
    ...(adsOffUntil(s, now) !== undefined ? { adsOffUntil: adsOffUntil(s, now) } : {}),
    ...(s.dailyLimitCredits !== undefined ? { dailyLimitCredits: s.dailyLimitCredits } : {}),
    paidSpentTodayNano: paidSpentTodayNano(s, now),
    ...(s.rolledAt !== undefined ? { rolledAt: s.rolledAt } : {}),
  };
}

/** Whether the account is in an alpha that has not ended; `alphaUntil` is when it ends, absent when none runs. */
const inAlpha = (s: State, now: number, alphaUntil?: number) => s.alpha === true && alphaUntil !== undefined && now < alphaUntil;

export type LedgerOp =
  | { op: 'nonce'; welcome: number; nonce: string; forgetAt: number; now: number }
  | { op: 'account'; welcome: number; refill?: number; refillEvery?: number; alphaStrongAfter?: number; liteNano?: number; now?: number }
  /** Buys a Lite month from bought credits (`buy`), and turns monthly renewal on or off (`autoRenew`). */
  | { op: 'lite'; nano: number; buy: boolean; autoRenew?: boolean; now: number }
  /** Sets the person's own daily limit on credit spending, in credits; 0 turns it off. */
  | { op: 'dailyLimit'; credits: number; now: number }
  /** The reward ad: adds the server's roll of the die (`face`), at most once every `everyMs`. */
  | { op: 'rewardRoll'; face: number; everyMs: number; now: number }
  | { op: 'guest'; adventures: number }
  | { op: 'link'; profileId: string }
  | { op: 'upgrade'; welcome: number }
  | {
      op: 'startRun';
      welcome: number;
      runId: string;
      mode: RunMode;
      choice?: ActChoice;
      /** Finishing a stuck run on the choice from credits: refused when there are none, never run free. */
      rescue?: boolean;
      alphaUntil?: number;
      refill?: number;
      refillEvery?: number;
      /** FREE_MODEL and its retry, as the worker resolved them; absent, Haiku with a Sonnet retry. */
      free?: { model: string; fallback?: string };
      /** ALPHA_STRONG_AFTER_RUNS: finished alpha runs that open the person's model choice in the alpha. */
      alphaStrongAfter?: number;
      /** A Lite month's price, so a run can renew Lite before it starts. */
      liteNano?: number;
      /** HAIKU_ONLY: every run is on Haiku with no stronger retry, and credits pay for nothing. */
      haikuOnly?: boolean;
      now: number;
    }
  /** Adds a redeemed promo code's grant once per code; a guest is refused, since a code belongs to a person. */
  | ({ op: 'promo'; codeHash: string; now: number; bonusNano?: number } & PromoGrant)
  /** The ledger prices the worst case itself, since only it knows which model the run is on. */
  | {
      op: 'reserveTurn';
      runId: string;
      fallback: boolean;
      inputTokens: number;
      maxTokens: number;
      dailyCapNano: number;
      /** Replaces dailyCapNano for a run started in the alpha. */
      alphaDailyCapNano?: number;
      /** Replaces dailyCapNano for a plan's Haiku run: the fair-use cap. */
      planDailyCapNano?: number;
      /** What paid turns together may spend in a UTC day. */
      paidDailyCapNano?: number;
      /** The person's daily limit when they chose none, in credits, and the markup that turns credits into model cost. */
      dailyLimitDefaultCredits?: number;
      markup?: number;
      /** HAIKU_ONLY: a run opened before it went on may not go on past Haiku, or on credits. */
      haikuOnly?: boolean;
      now: number;
    }
  /** Puts a signed-in account in the alpha; a guest is refused, since an invite belongs to a person. */
  | { op: 'joinAlpha' }
  /** Whether the account is in the alpha, read without creating, refilling or changing anything. */
  | { op: 'peek' }
  | { op: 'tiamatId'; id: string }
  /** Keeps the invite code the worker registered for this account; a code already kept stays. */
  | { op: 'setReferralCode'; code: string }
  /** This account entered `referrerId`'s invite code. */
  | { op: 'referred'; referrerId: string; now: number }
  /** A friend this account invited finished its adventures: `runs` free adventures, within the yearly cap. */
  | { op: 'referralReward'; from: string; runs: number; now: number }
  /** Whether the account may try an invite code now, and the record of one that failed. */
  | { op: 'inviteTry'; now: number }
  | { op: 'inviteFailed'; now: number }
  | { op: 'settleTurn'; runId: string; reservedNano: number; actualNano: number; paid?: boolean; actionType?: string; now?: number; referralRuns?: number }
  /** Adds bought tokens without a transaction; kept for support and tests. Purchases go through `purchase`. */
  | { op: 'credit'; nano: number }
  /** A completed Paddle transaction, credited once by its id. */
  | ({ op: 'purchase'; now: number } & Purchase)
  | { op: 'planStatus'; subId: string; status: string }
  | { op: 'planLevel'; subId: string; level: number }
  | { op: 'refund'; txnId: string; adjustmentId: string; share: number }
  /** The app ended a run; an unfinished paid run gets its cost back within the monthly refund allowance. */
  | { op: 'endRun'; runId: string; finished: boolean; refundShare: number; refundFloorNano: number; now: number };

export type LedgerReply =
  | {
      ok: true;
      adventures: number;
      model?: string;
      effort?: ActEffort;
      reserveNano?: number;
      paid?: boolean;
      guest?: boolean;
      aliasOf?: string;
      alpha?: boolean;
      /** The account's alpha runs may use the model the person picks. */
      strongModels?: boolean;
      alphaDone?: number;
      plan?: boolean;
      creditsNano?: number;
      bonusNano?: number;
      planEnds?: number;
      planSubId?: string;
      /** The live plan's monthly level in credits; absent for Lite by card. */
      planLevel?: number;
      planCanceled?: boolean;
      haikuUntil?: number;
      liteAutoRenew?: boolean;
      adsOffUntil?: number;
      /** The person's own daily limit in credits, when they chose one (0: none), and what credits paid today. */
      dailyLimitCredits?: number;
      paidSpentTodayNano?: number;
      /** When the reward ad's die was last rolled, and rewardRoll: what this roll added. */
      rolledAt?: number;
      rolled?: number;
      referralCode?: string;
      referralsThisYear?: number;
      /** settleTurn: the inviter to reward, now that this account finished its referral adventures. */
      referrer?: string;
      /** purchase: false when the transaction was already credited. endRun: what was given back. */
      credited?: boolean;
      refundedNano?: number;
    }
  | {
      ok: false;
      reason: 'replayed' | 'allowance_used' | 'unknown_run' | 'run_over' | 'no_fallback' | 'account_daily_cap' | 'paid_tokens_used' | 'sign_in_required' | 'too_many_invite_tries' | 'run_spend' | 'paid_daily_cap' | 'haiku_only' | 'daily_limit' | 'bad_daily_limit' | 'promo_used' | 'referral_used' | 'referral_not_new' | 'ads_off' | 'roll_not_yet';
      guest?: boolean;
      rolledAt?: number;
    };

const day = (now: number) => new Date(now).toISOString().slice(0, 10);

/**
 * The credits an account holds, bought and bonus, not counting what turns in flight have reserved: a reservation is
 * released or settled within the turn, so publishing on it would tell the app twice for one turn's cost.
 */
const held = (s: State) => (s.paidNano ?? 0) + (s.bonusNano ?? 0);

export class AccountLedger {
  private readonly serial = new Serial();

  constructor(
    private readonly state: DurableObjectState,
    private readonly env?: { ACCOUNT_EVENTS?: DurableObjectNamespace },
  ) {}

  async fetch(request: Request): Promise<Response> {
    const op = (await request.json()) as LedgerOp;
    const { reply, announce } = await this.serial.run(() => this.apply(op));
    // After the serial section, so a slow account server holds up this reply and no other turn's.
    if (announce) await publishCredits(this.env?.ACCOUNT_EVENTS, announce);
    return Response.json(reply);
  }

  /** The stored state, or the one this op creates: a guest's, a link to a profile's, or a new account's with its welcome. */
  private async load(op: LedgerOp): Promise<State> {
    const s = await this.state.storage.get<State>('state');
    if (s) return s;
    const fresh: State = { adventures: 0, welcomed: true, runs: {}, day: '', spentTodayNano: 0, reservedNano: 0, createdAt: Date.now() };
    if (op.op === 'guest') return { ...fresh, adventures: op.adventures, guest: true };
    if (op.op === 'link') return { ...fresh, aliasOf: op.profileId };
    const granted = 'welcome' in op ? op.welcome : 0;
    return { ...fresh, adventures: granted, ...(op.op === 'account' && granted === 0 ? { noRefill: true } : {}) };
  }

  /** The reply, and the Tiamat account to tell when the op changed this ledger's credits. */
  private async apply(op: LedgerOp): Promise<{ reply: LedgerReply; announce?: string }> {
    if (op.op === 'peek') {
      const kept = await this.state.storage.get<State>('state');
      return { reply: { ok: true, adventures: kept?.adventures ?? 0, ...(kept?.alpha && !kept.guest ? { alpha: true } : {}) } };
    }
    const s = await this.load(op);
    const before = held(s);
    const reply = this.step(s, op);
    await this.state.storage.put('state', s);
    if (s.guest) reply.guest = true;
    // A purchase counts even when it adds no credits (a Lite month), since the app's plan reading changes with it.
    const changed = held(s) !== before || (op.op === 'purchase' && reply.ok && reply.credited === true);
    return { reply, ...(changed && s.tiamatId ? { announce: s.tiamatId } : {}) };
  }

  private step(s: State, op: LedgerOp): LedgerReply {
    // apply answers peek before loading, so a peek never stores a state; this keeps the ops below narrowed.
    if (op.op === 'peek') return { ok: true, adventures: s.adventures };
    if (op.op === 'tiamatId') {
      s.tiamatId = op.id;
      return { ok: true, adventures: s.adventures };
    }
    if (op.op === 'nonce') {
      // No prototype, so a nonce spelled like one of its properties is read and written as itself.
      const seen: Record<string, number> = Object.assign(Object.create(null), s.nonces);
      for (const [n, t] of Object.entries(seen)) if (t <= op.now) delete seen[n];
      s.nonces = seen;
      if (seen[op.nonce] !== undefined) return { ok: false, reason: 'replayed' };
      seen[op.nonce] = op.forgetAt;
      return { ok: true, adventures: s.adventures };
    }

    if (op.op === 'account' || op.op === 'guest' || op.op === 'link') {
      const now = (op.op === 'account' ? op.now : undefined) ?? Date.now();
      if (op.op === 'account') {
        refillFree(s, op.refill, op.refillEvery, now);
        renewLite(s, op.liteNano, now);
      }
      const alpha = s.alpha ? { alpha: true, alphaDone: s.alphaDone ?? 0, ...(op.op === 'account' && strongOpen(s, op.alphaStrongAfter) ? { strongModels: true } : {}) } : {};
      const referral = s.referralCode ? { referralCode: s.referralCode, referralsThisYear: rewardsThisYear(s, now) } : {};
      return { ok: true, adventures: s.adventures, ...balance(s, now), ...(s.aliasOf ? { aliasOf: s.aliasOf } : {}), ...alpha, ...referral };
    }

    if (op.op === 'lite') {
      if (s.guest) return { ok: false, reason: 'sign_in_required', guest: true };
      if (op.buy && !buyLiteMonth(s, op.nano, op.now)) return { ok: false, reason: 'paid_tokens_used' };
      if (op.autoRenew !== undefined) s.liteAutoRenew = op.autoRenew;
      return { ok: true, adventures: s.adventures, ...balance(s, op.now) };
    }

    if (op.op === 'rewardRoll') {
      if (s.guest) return { ok: false, reason: 'sign_in_required', guest: true };
      // Someone who sees no ads was never shown the reward ad.
      if (adsOffUntil(s, op.now) !== undefined) return { ok: false, reason: 'ads_off' };
      if (s.rolledAt !== undefined && op.now - s.rolledAt < op.everyMs) return { ok: false, reason: 'roll_not_yet', rolledAt: s.rolledAt };
      s.rolledAt = op.now;
      s.adventures += op.face;
      return { ok: true, adventures: s.adventures, rolled: op.face, ...balance(s, op.now) };
    }

    if (op.op === 'dailyLimit') {
      if (s.guest) return { ok: false, reason: 'sign_in_required', guest: true };
      if (!Number.isInteger(op.credits) || op.credits < 0 || op.credits > MAX_DAILY_LIMIT_CREDITS) return { ok: false, reason: 'bad_daily_limit' };
      s.dailyLimitCredits = op.credits;
      return { ok: true, adventures: s.adventures, ...balance(s, op.now) };
    }

    if (op.op === 'promo') {
      if (s.guest) return { ok: false, reason: 'sign_in_required', guest: true };
      if (s.promos?.includes(op.codeHash)) return { ok: false, reason: 'promo_used' };
      s.promos = [...(s.promos ?? []), op.codeHash];
      s.adventures += op.adventures ?? 0;
      if (op.strongModels) s.strongUnlocked = true;
      if (op.bonusNano) addBonus(s, op.bonusNano);
      if (op.dailyCapNano && op.until > op.now) {
        const live = s.promoCap && s.promoCap.until > op.now ? s.promoCap : undefined;
        s.promoCap = { nano: Math.max(live?.nano ?? 0, op.dailyCapNano), until: Math.max(live?.until ?? 0, op.until) };
      }
      return { ok: true, adventures: s.adventures };
    }

    if (op.op === 'purchase') {
      const credited = applyPurchase(s, op, op.now);
      return { ok: true, adventures: s.adventures, credited, ...balance(s, op.now) };
    }

    if (op.op === 'planLevel') {
      applyPlanLevel(s, op.subId, op.level);
      return { ok: true, adventures: s.adventures };
    }

    if (op.op === 'planStatus') {
      applyPlanStatus(s, op.subId, op.status);
      return { ok: true, adventures: s.adventures };
    }

    if (op.op === 'refund') {
      applyRefund(s, op.txnId, op.adjustmentId, op.share);
      return { ok: true, adventures: s.adventures };
    }

    if (op.op === 'endRun') {
      const run = runOf(s, op.runId);
      if (!run) return { ok: false, reason: 'unknown_run' };
      let refundedNano = 0;
      // The server saw the run's last action; a run whose last action was `done` finished, whatever the app says.
      if (!run.ended && run.paid && !op.finished && run.lastType !== 'done') {
        refundedNano = refundRun(s, { bonus: run.spentBonus ?? 0, paid: run.spentPaid ?? 0 }, op.refundShare, op.refundFloorNano, op.now);
      }
      run.ended = true;
      return { ok: true, adventures: s.adventures, refundedNano, ...balance(s, op.now) };
    }

    if (op.op === 'setReferralCode' || op.op === 'referred' || op.op === 'referralReward') {
      if (s.guest) return { ok: false, reason: 'sign_in_required', guest: true };
      if (op.op === 'setReferralCode') s.referralCode ??= op.code;
      if (op.op === 'referralReward') return { ok: true, adventures: s.adventures, credited: rewardReferrer(s, op.from, op.runs, op.now) };
      const refused = op.op === 'referred' ? acceptReferral(s, op.referrerId, op.now) : undefined;
      if (refused) return { ok: false, reason: refused };
      return { ok: true, adventures: s.adventures, ...(s.referralCode ? { referralCode: s.referralCode } : {}) };
    }

    if (op.op === 'joinAlpha') {
      if (s.guest) return { ok: false, reason: 'sign_in_required', guest: true };
      s.alpha = true;
      return { ok: true, adventures: s.adventures, alpha: true };
    }

    if (op.op === 'inviteTry' || op.op === 'inviteFailed') {
      if (s.inviteDay !== day(op.now)) {
        s.inviteDay = day(op.now);
        s.inviteFails = 0;
      }
      if (op.op === 'inviteFailed') s.inviteFails = (s.inviteFails ?? 0) + 1;
      else if ((s.inviteFails ?? 0) >= INVITE_TRIES_PER_DAY) return { ok: false, reason: 'too_many_invite_tries' };
      return { ok: true, adventures: s.adventures };
    }

    if (op.op === 'credit') {
      if (Number.isSafeInteger(op.nano) && op.nano > 0) s.paidNano = (s.paidNano ?? 0) + op.nano;
      return { ok: true, adventures: s.adventures, ...balance(s, Date.now()) };
    }

    if (op.op === 'upgrade') {
      // Once only: the first sign-in from a guest profile turns it into an account and adds the welcome.
      if (s.guest) {
        s.guest = false;
        s.adventures += op.welcome;
        if (op.welcome === 0) s.noRefill = true;
      }
      return { ok: true, adventures: s.adventures };
    }

    if (op.op === 'startRun') {
      for (const [id, r] of Object.entries(s.runs)) if (r.exp <= op.now) delete s.runs[id];
      if (s.aliasOf) return { ok: false, reason: 'allowance_used' };
      refillFree(s, op.refill, op.refillEvery, op.now);
      renewLite(s, op.liteNano, op.now);
      if (op.rescue && op.haikuOnly) return { ok: false, reason: 'haiku_only' };
      if (op.rescue && !isPaid(s)) return { ok: false, reason: s.guest ? 'sign_in_required' : 'paid_tokens_used', ...(s.guest ? { guest: true } : {}) };
      const free = op.haikuOnly ? { model: FUNDED_MODEL } : (op.free ?? { model: FUNDED_MODEL, fallback: FUNDED_FALLBACK_MODEL });
      const run: Run = { exp: op.now + RUN_TTL_MS, calls: 0, maxCalls: MAX_CALLS_BY_MODE[op.mode], fallbackUsed: false, free };
      // A pack's unlimited Haiku time runs the free model as the plan does: no adventure, no credits, the plan's cap.
      const onPlan = haikuLive(s, op.now);
      // A plan member asking for the free model (or for nothing) runs on the plan, so credits go only to other models.
      const wantsStronger = op.choice !== undefined && op.choice.model !== free.model;
      if (!op.haikuOnly && isPaid(s) && (wantsStronger || !onPlan)) {
        // Credits pay for the run, on the person's choice; a free adventure is not used.
        run.paid = { model: op.choice?.model ?? PAID_DEFAULT_MODEL, effort: op.choice?.effort ?? 'low' };
      } else if (onPlan) {
        run.plan = true;
      } else if (inAlpha(s, op.now, op.alphaUntil)) {
        // The alpha measures how much people use with no count in the way, so it spends no adventure.
        run.alpha = true;
        if (!op.haikuOnly && op.choice && op.choice.model !== free.model && strongOpen(s, op.alphaStrongAfter)) {
          const fallback = PAID_FALLBACK_MODELS[op.choice.model];
          run.free = { model: op.choice.model, ...(fallback ? { fallback } : {}) };
        }
      } else {
        // Free and guest runs ignore any choice and stay on the funded model at low effort.
        if (s.adventures <= 0) return { ok: false, reason: 'allowance_used' };
        s.adventures -= 1;
      }
      // A rescue is already the stronger model the person paid for; its stuck turn never climbs on to Opus.
      if (op.rescue) run.fallbackUsed = true;
      s.runs[op.runId] = run;
      return {
        ok: true,
        adventures: s.adventures,
        model: run.paid?.model ?? run.free?.model ?? free.model,
        effort: run.paid?.effort ?? 'low',
        ...(run.alpha ? { alpha: true, ...(!op.haikuOnly && strongOpen(s, op.alphaStrongAfter) ? { strongModels: true } : {}) } : {}),
        ...(run.plan ? { plan: true } : {}),
        ...balance(s, op.now),
        paid: run.paid !== undefined,
      };
    }

    if (op.op === 'reserveTurn') {
      const run = runOf(s, op.runId);
      if (!run) return { ok: false, reason: 'unknown_run' };
      if (run.exp <= op.now || run.calls >= (run.maxCalls ?? MAX_CALLS_BY_MODE.accurate)) return { ok: false, reason: 'run_over' };
      // The stronger model is only for retrying a turn the funded model called stuck, once per run.
      if (op.fallback && (run.fallbackUsed || run.lastType !== 'stuck')) return { ok: false, reason: 'no_fallback' };
      if (op.haikuOnly && (op.fallback || run.paid || (run.free?.model ?? FUNDED_MODEL) !== FUNDED_MODEL)) return { ok: false, reason: 'haiku_only' };
      if (run.paid) {
        const base = run.paid.model;
        const model = op.fallback ? PAID_FALLBACK_MODELS[base] : base;
        if (!model) return { ok: false, reason: 'no_fallback' };
        const reserveNano = costNano(model, op.inputTokens, op.maxTokens);
        if (overRunLimit(run, model, reserveNano)) return { ok: false, reason: 'run_spend' };
        // A paid run is capped by the credits left and the daily paid ceiling, not by the free daily cap.
        if (spendableNano(s) < reserveNano) return { ok: false, reason: 'paid_tokens_used' };
        // The person's own limit is checked first, so its message (which says how to raise it) wins over the ceiling's.
        const ownLimit = op.markup !== undefined ? dailyLimitCredits(s, op.dailyLimitDefaultCredits ?? 0) : 0;
        if (ownLimit > 0 && overPaidDailyCap(s, reserveNano, creditsToNano(ownLimit, op.markup!), op.now)) return { ok: false, reason: 'daily_limit' };
        if (op.paidDailyCapNano !== undefined && overPaidDailyCap(s, reserveNano, op.paidDailyCapNano, op.now)) return { ok: false, reason: 'paid_daily_cap' };
        run.calls += 1;
        if (op.fallback) run.fallbackUsed = true;
        s.reservedPaidNano = (s.reservedPaidNano ?? 0) + reserveNano;
        return { ok: true, adventures: s.adventures, model, effort: run.paid.effort, reserveNano, paid: true };
      }
      // A run stored before FREE_MODEL existed has no `free`, and ran on Haiku with a Sonnet retry.
      const free = run.free ?? { model: FUNDED_MODEL, fallback: FUNDED_FALLBACK_MODEL };
      const model = op.fallback ? free.fallback : free.model;
      if (!model) return { ok: false, reason: 'no_fallback' };
      const reserveNano = costNano(model, op.inputTokens, op.maxTokens);
      if (overRunLimit(run, model, reserveNano)) return { ok: false, reason: 'run_spend' };
      if (s.day !== day(op.now)) {
        s.day = day(op.now);
        s.spentTodayNano = 0;
        // A reservation never settled yesterday would hold today's cap forever; its run has long expired.
        s.reservedNano = 0;
      }
      const baseCap =
        run.plan && op.planDailyCapNano !== undefined ? op.planDailyCapNano : run.alpha && op.alphaDailyCapNano !== undefined ? op.alphaDailyCapNano : op.dailyCapNano;
      const capNano = Math.max(baseCap, promoCapNano(s.promoCap, op.now));
      if (s.spentTodayNano + s.reservedNano + reserveNano > capNano) return { ok: false, reason: 'account_daily_cap' };
      run.calls += 1;
      if (op.fallback) run.fallbackUsed = true;
      s.reservedNano += reserveNano;
      return { ok: true, adventures: s.adventures, model, effort: 'low', reserveNano, ...(run.alpha ? { alpha: true } : {}), ...(run.plan ? { plan: true } : {}) };
    }

    const run = runOf(s, op.runId);
    if (run && op.actionType) run.lastType = op.actionType;
    if (run?.alpha && op.actionType === 'done' && !run.counted) {
      run.counted = true;
      s.alphaDone = (s.alphaDone ?? 0) + 1;
    }
    let referrer: string | undefined;
    if (run && op.actionType === 'done' && !run.refCounted) {
      run.refCounted = true;
      referrer = countReferralRun(s, op.referralRuns ?? 0);
    }
    if (run) run.spentNano = (run.spentNano ?? 0) + Math.max(0, op.actualNano);
    if (op.paid) {
      const now = op.now ?? Date.now();
      s.reservedPaidNano = Math.max(0, (s.reservedPaidNano ?? 0) - op.reservedNano);
      const from = chargePaid(s, Math.max(0, op.actualNano), now);
      if (run) {
        run.spentBonus = (run.spentBonus ?? 0) + from.bonus;
        run.spentPaid = (run.spentPaid ?? 0) + from.paid;
      }
      return { ok: true, adventures: s.adventures, ...balance(s, now), ...(referrer ? { referrer } : {}) };
    }
    s.reservedNano = Math.max(0, s.reservedNano - op.reservedNano);
    s.spentTodayNano += op.actualNano;
    return { ok: true, adventures: s.adventures, ...(referrer ? { referrer } : {}) };
  }
}
