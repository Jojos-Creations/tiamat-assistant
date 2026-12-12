/**
 * The allowance server: runs Assistant turns on TiamatBrowser's Anthropic key for people without a key of their own,
 * a few as a guest and more once signed in. It holds the key, builds every request itself, and refuses before calling
 * Anthropic whenever the account, the run or the day's pool has nothing left.
 */

import {
  type AnthropicResponse,
  buildMessagesBody,
  MAX_TOKENS,
  messagesHeaders,
  parseProposedAction,
} from '../../../act/prompt.js';
import { authenticate, type Caller, MAX_SKEW_MS, sha256Hex } from './auth.js';
import type { BudgetOp, BudgetReply } from './budget.js';
import type { DurableObjectNamespace, Env } from './env.js';
import type { LedgerOp, LedgerReply } from './ledger.js';
import { costNano, FUNDED_MODEL, freeModels, RESCUE_MODEL, usdToNano } from './prices.js';
import { isAdmin, parsePromo, type Promo, type PromoOp, type PromoReply, promoHash, promoWorstCaseUsd } from './promos.js';
import { runSpendLimitNano } from '../../../act/cost.js';
import { forgetSettings, parseSettingChanges, SETTING_RULES, withSettings } from './settings.js';
import { type ActChoice, isActEffort, isActModel } from '../../../act/models.js';
import { appleCallback, appleStart, emailStart, guestProfile, signIn } from './signin.js';
import { type FriendLimits, type InviteOp, type InviteReply, inviteHash, inviteHashes, matchesInvite } from './invites.js';
import { catalog, checkoutPage, paddleSandbox, paddleWebhook, startCheckout } from './paddle.js';
import { creditsToNano, MAX_DAILY_LIMIT_CREDITS, markupOf, nanoToCredits } from './billing.js';
import { makeReferralCode, REFERRAL_AFTER_ADVENTURES, REFERRAL_YEAR_CAP, referralRuns } from './referrals.js';
import { nextRollAt, rewardRollMs, rollFace } from './rewards.js';
import { postOutcome, postReport, readStats, readSuccess, recordUsage } from './stats.js';
import { estimateInputTokens, InvalidRequest, LIMITS, parseFundedTurn, RUN_ID } from './validate.js';
import type { DeviceOp, DeviceReply } from './devices.js';
import { turnstileOn } from './turnstile.js';

export { AccountLedger } from './ledger.js';
export { GlobalBudget } from './budget.js';
export { DeviceRegistry } from './devices.js';
export { PendingStore } from './pending.js';
// Deployed Durable Object classes must stay exported until a delete migration removes them; each now refuses every call.
export { RetiredStore as ProfileStore, RetiredStore as LinkStore, RetiredStore as BackupIndex } from './retired.js';
export { OutcomeStats, ReportStore } from './stats.js';
export { AlphaInvites } from './invites.js';
export { AdminStore } from './promos.js';

/** Request bodies above this are refused unread; two capped images plus the capped text fit well inside it. */
const MAX_BODY_BYTES = 5_000_000;
const ANTHROPIC_TIMEOUT_MS = 55_000;

/** The request's body, or null as soon as it passes `max`: the rest is never read, because a sender may leave out the length. */
async function readCapped(request: Request, max: number): Promise<Uint8Array<ArrayBuffer> | null> {
  if (Number(request.headers.get('content-length') ?? 0) > max) return null;
  if (!request.body) return new Uint8Array(0);
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.byteLength;
  }
  return out;
}

function json(status: number, body: unknown): Response {
  return Response.json(body, { status });
}

async function call<T>(ns: DurableObjectNamespace, name: string, op: DeviceOp | LedgerOp | BudgetOp | InviteOp | PromoOp): Promise<T> {
  const stub = ns.get(ns.idFromName(name));
  const res = await stub.fetch(new Request('https://do/', { method: 'POST', body: JSON.stringify(op) }));
  return (await res.json()) as T;
}

/** The short hash that names an account in log lines. */
const acctTag = async (caller: Caller) => (await sha256Hex(new TextEncoder().encode(caller.accountId))).slice(0, 12);

/** A log line names the account only by a short hash and never carries a prompt, a page or a reply. */
async function log(caller: Caller, fields: Record<string, unknown>): Promise<void> {
  console.log(JSON.stringify({ acct: await acctTag(caller), ...fields }));
}

/** When the alpha ends, in ms, or undefined when ALPHA_ENDS names no day and so no alpha is running. */
function alphaUntil(env: Env): number | undefined {
  const day = env.ALPHA_ENDS ?? '';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return undefined;
  const t = Date.parse(`${day}T00:00:00Z`);
  return Number.isFinite(t) ? t : undefined;
}

/**
 * POST /v1/alpha {code}: a signed-in account joins the alpha with an unused invite code. A wrong code and a used one
 * get the same answer, and an account gets only a few such answers a day, so codes cannot be guessed or probed.
 */
async function joinAlpha(env: Env, caller: Caller, raw: unknown): Promise<Response> {
  const code = (raw as { code?: unknown } | null)?.code;
  const until = alphaUntil(env);
  if (until === undefined || Date.now() >= until) return json(403, { error: 'no_alpha' });
  const may = await call<LedgerReply>(env.ACCOUNTS, caller.accountId, { op: 'inviteTry', now: Date.now() });
  if (may.guest) return SIGN_IN_REQUIRED();
  if (!may.ok) return json(429, { error: 'too_many_invite_tries' });
  const codeHash = await inviteHash(typeof code === 'string' ? code : '');
  const listed = matchesInvite(codeHash, await inviteHashes(env.ALPHA_INVITE_CODES));
  const claim = listed ? await call<InviteReply>(env.INVITES, 'invites', { op: 'claim', codeHash, accountId: caller.accountId }) : { ok: false as const };
  if (!claim.ok) {
    await call<LedgerReply>(env.ACCOUNTS, caller.accountId, { op: 'inviteFailed', now: Date.now() });
    return json(403, { error: 'bad_invite' });
  }
  const r = await call<LedgerReply>(env.ACCOUNTS, caller.accountId, { op: 'joinAlpha' });
  await log(caller, { ev: 'alpha', ok: r.ok });
  return r.ok ? json(200, { alpha: true, alphaEnds: env.ALPHA_ENDS }) : SIGN_IN_REQUIRED();
}

/**
 * Puts a signed-in account in the alpha with no code while ALPHA_OPEN_SEATS has places left. Called before the app
 * reads its account and before a run, so the first run of a newly signed-in tester already counts as alpha.
 */
async function takeOpenSeat(env: Env, caller: Caller, now: number): Promise<void> {
  const seats = count(env.ALPHA_OPEN_SEATS);
  const until = alphaUntil(env);
  if (seats === 0 || until === undefined || now >= until) return;
  // With the bot check on, a seat goes only to a device that has passed it on sign-up.
  if (turnstileOn(env)) {
    const device = await call<DeviceReply>(env.DEVICES, caller.deviceKey, { op: 'human' } satisfies DeviceOp);
    if (!device.ok || !device.human) return;
  }
  const r = await call<LedgerReply>(env.ACCOUNTS, caller.accountId, { op: 'account', welcome: welcome(env) });
  if (!r.ok || r.guest || r.alpha) return;
  const seat = await call<InviteReply>(env.INVITES, 'invites', { op: 'seat', accountId: caller.accountId, seats });
  if (!seat.ok) return;
  const joined = await call<LedgerReply>(env.ACCOUNTS, caller.accountId, { op: 'joinAlpha' });
  await log(caller, { ev: 'alpha', ok: joined.ok, open: true });
}

const count = (v: string | undefined) => Math.max(0, Math.floor(Number(v) || 0));
const welcome = (env: Env) => count(env.WELCOME_ADVENTURES);
const refill = (env: Env) => count(env.DAILY_REFILL_ADVENTURES);
const strongAfter = (env: Env) => count(env.ALPHA_STRONG_AFTER_RUNS);
/** HAIKU_ONLY "on": every run on Haiku with no stronger retry, and nothing sold except to TEST_BUYERS (see sellingShut). */
const haikuOnly = (env: Env) => env.HAIKU_ONLY === 'on';
/** HAIKU_ONLY shuts selling except to TEST_BUYERS, and only against Paddle's sandbox, where a purchase costs no one money. */
const sellingShut = (env: Env, accountId: string) =>
  haikuOnly(env) && !(paddleSandbox(env) && (env.TEST_BUYERS ?? '').split(',').some((id) => id.trim() === accountId));
/** The daily limit on credit spending for someone who chose none, in credits. */
const defaultDailyLimit = (env: Env) => (env.DAILY_LIMIT_CREDITS === undefined ? 300 : count(env.DAILY_LIMIT_CREDITS));
/** A Lite month's price in model cost, from LITE_MONTH_CREDITS; 0 when Lite is not sold for credits. */
const liteNano = (env: Env) => creditsToNano(count(env.LITE_MONTH_CREDITS), markupOf(env.CREDIT_MARKUP));
const share = (v: string | undefined, fallback: number) => {
  const n = Number(v);
  return v !== undefined && Number.isFinite(n) && n >= 0 && n <= 1 ? n : fallback;
};

/** The monthly plan's levels on sale, cheapest first: each item's name and the credits a month it pays. */
function planLevels(env: Env): { planLevels?: { item: string; credits: number }[] } {
  const levels = Object.entries(catalog(env))
    .filter(([, i]) => i.plan && i.credits > 0)
    .map(([item, i]) => ({ item, credits: i.credits }))
    .sort((a, b) => a.credits - b.credits);
  return levels.length > 0 ? { planLevels: levels } : {};
}

/** A ledger reply's balance as the app shows it: credits, the plan's part of them, and when the plan renews. */
function balanceOut(env: Env, r: LedgerReply) {
  if (!r.ok) return {};
  const markup = markupOf(env.CREDIT_MARKUP);
  return {
    credits: nanoToCredits(r.creditsNano ?? 0, markup),
    bonusCredits: nanoToCredits(r.bonusNano ?? 0, markup),
    ...(r.planEnds !== undefined ? { plan: { renews: new Date(r.planEnds).toISOString(), ...(r.planLevel ? { level: r.planLevel } : {}), ...(r.planCanceled ? { canceled: true } : {}) } } : {}),
    ...(r.haikuUntil !== undefined ? { haikuUntil: new Date(r.haikuUntil).toISOString() } : {}),
    ...(r.liteAutoRenew ? { liteAutoRenew: true } : {}),
    ...(r.adsOffUntil !== undefined ? { adsOffUntil: new Date(r.adsOffUntil).toISOString() } : {}),
    ...(count(env.LITE_MONTH_CREDITS) > 0 ? { liteMonthCredits: count(env.LITE_MONTH_CREDITS) } : {}),
    // Only an account with credits, or one that chose a limit, has a daily limit to show.
    ...(r.paid || r.dailyLimitCredits !== undefined
      ? { dailyLimitCredits: r.dailyLimitCredits ?? defaultDailyLimit(env), spentTodayCredits: nanoToCredits(r.paidSpentTodayNano ?? 0, markup) }
      : {}),
  };
}

/** When a signed-in account that sees ads may next roll the reward ad's die, while the reward ad is on. */
function rewardOut(env: Env, r: LedgerReply, now: number): Record<string, unknown> {
  const everyMs = rewardRollMs(env.REWARD_ROLL_DAYS);
  if (!r.ok || r.guest || everyMs === 0 || r.adsOffUntil !== undefined) return {};
  return { rewardRollAt: new Date(nextRollAt(r.rolledAt, everyMs, now)).toISOString() };
}

/** POST /v1/reward-roll: the server rolls the reward ad's die and adds 1-6 free adventures, once every REWARD_ROLL_DAYS. */
async function rewardRoll(env: Env, caller: Caller): Promise<Response> {
  const everyMs = rewardRollMs(env.REWARD_ROLL_DAYS);
  if (everyMs === 0) return json(403, { error: 'rewards_off' });
  const now = Date.now();
  const r = await call<LedgerReply>(env.ACCOUNTS, caller.accountId, { op: 'rewardRoll', face: rollFace(), everyMs, now });
  if (!r.ok) {
    if (r.reason === 'sign_in_required') return SIGN_IN_REQUIRED();
    return json(403, { error: r.reason, ...(r.reason === 'roll_not_yet' ? { rewardRollAt: new Date(nextRollAt(r.rolledAt, everyMs, now)).toISOString() } : {}) });
  }
  await log(caller, { ev: 'reward_roll', rolled: r.rolled });
  return json(200, { rolled: r.rolled, adventuresLeft: r.adventures, rewardRollAt: new Date(nextRollAt(r.rolledAt, everyMs, now)).toISOString() });
}

/** The account's invite code, made and kept the first time it is needed; undefined when none could be made. */
async function inviteCode(env: Env, caller: Caller, r: LedgerReply): Promise<string | undefined> {
  if (!r.ok || r.guest) return undefined;
  let code = r.referralCode;
  for (let i = 0; !code && i < 3; i += 1) {
    const fresh = makeReferralCode();
    const claim = await call<PromoReply>(env.ADMIN, 'admin', { op: 'refClaim', codeHash: await promoHash(fresh), accountId: caller.accountId });
    if (!claim.ok) continue;
    const kept = await call<LedgerReply>(env.ACCOUNTS, caller.accountId, { op: 'setReferralCode', code: fresh });
    code = kept.ok ? kept.referralCode : undefined;
  }
  return code;
}

/** Whether ALPHA_FRIENDS_OFF names this tester, by account id or by its invite code, so a code seen in public can be stopped as it is. */
async function friendsOff(env: Env, accountId: string, codeHash: string): Promise<boolean> {
  const entries = (env.ALPHA_FRIENDS_OFF ?? '').split(',').map((e) => e.trim()).filter((e) => e.length > 0);
  // Invite codes are made upper case, so a code typed here in lower case still matches.
  for (const e of entries) if (e === accountId || (await promoHash(e.toUpperCase())) === codeHash) return true;
  return false;
}
const friendLimits = (env: Env): FriendLimits => ({
  perDay: env.ALPHA_FRIENDS_PER_DAY === undefined ? 10 : count(env.ALPHA_FRIENDS_PER_DAY),
  perTester: env.ALPHA_FRIENDS_PER_TESTER === undefined ? 50 : count(env.ALPHA_FRIENDS_PER_TESTER),
  total: env.ALPHA_FRIENDS_TOTAL === undefined ? 1000 : count(env.ALPHA_FRIENDS_TOTAL),
});
/** Whether an alpha tester's invite code lets friends into the alpha now: the alpha runs and friend invites are on. */
function friendInvitesOpen(env: Env, now: number): boolean {
  const until = alphaUntil(env);
  return until !== undefined && now < until && friendLimits(env).total > 0;
}

/**
 * The account's invites: `referral` while REFERRAL_RUNS is above 0, and `alphaInvite` for an alpha tester while
 * friend invites are open. Both carry the same code. The friend limits are never sent, so the app cannot show them.
 */
async function invitesOut(env: Env, caller: Caller, r: LedgerReply, now: number): Promise<Record<string, unknown>> {
  const runs = referralRuns(env.REFERRAL_RUNS);
  const tester = r.ok && r.alpha === true && friendInvitesOpen(env, now);
  if (runs === 0 && !tester) return {};
  const code = await inviteCode(env, caller, r);
  if (!code) return {};
  const alpha = tester && !(await friendsOff(env, caller.accountId, await promoHash(code)));
  return {
    ...(runs > 0 && r.ok ? { referral: { code, runs, afterAdventures: REFERRAL_AFTER_ADVENTURES, thisYear: r.referralsThisYear ?? 0, yearCap: REFERRAL_YEAR_CAP } } : {}),
    ...(alpha ? { alphaInvite: { code, alphaEnds: env.ALPHA_ENDS } } : {}),
  };
}

/**
 * An alpha tester's invite code entered by someone not in the alpha: lets them in while the hidden friend limits allow.
 * A full or paused code answers without numbers, so nobody learns the limits by asking.
 */
async function joinAsFriend(env: Env, caller: Caller, inviterId: string, now: number): Promise<Response> {
  const friend = await call<InviteReply>(env.INVITES, 'invites', {
    op: 'friend',
    inviterId,
    accountId: caller.accountId,
    day: new Date(now).toISOString().slice(0, 10),
    limits: friendLimits(env),
  });
  if (!friend.ok) return json(friend.reason === 'friends_today' ? 429 : 403, { error: friend.reason === 'friends_today' ? 'invite_resting' : 'invite_closed' });
  const r = await call<LedgerReply>(env.ACCOUNTS, caller.accountId, { op: 'joinAlpha' });
  await log(caller, { ev: 'alpha', ok: r.ok, friend: true });
  return r.ok ? json(200, { alpha: true, alphaEnds: env.ALPHA_ENDS }) : SIGN_IN_REQUIRED();
}

/** A friend's invite code entered in the code field: it counts once the friend finishes its first adventures. */
async function useReferral(env: Env, caller: Caller, referrerId: string): Promise<Response> {
  if (referrerId === caller.accountId) return json(409, { error: 'own_code' });
  const r = await call<LedgerReply>(env.ACCOUNTS, caller.accountId, { op: 'referred', referrerId, now: Date.now() });
  if (!r.ok) return r.reason === 'sign_in_required' ? SIGN_IN_REQUIRED() : json(409, { error: r.reason });
  await log(caller, { ev: 'referred' });
  return json(200, { referral: { runs: referralRuns(env.REFERRAL_RUNS), afterAdventures: REFERRAL_AFTER_ADVENTURES } });
}

/**
 * POST /v1/codes {code}: the one code field in Settings. An alpha invite joins the alpha while it runs, and so does an
 * alpha tester's own invite code, within the hidden friend limits; a friend's invite counts while invites are on, the
 * tester's included; anything else is tried as a promo code. Wrong codes share the invite's daily try limit, so codes
 * cannot be guessed.
 */
async function redeemCode(env: Env, caller: Caller, raw: unknown): Promise<Response> {
  const code = (raw as { code?: unknown } | null)?.code;
  if (typeof code !== 'string' || code.trim().length === 0 || code.length > 64) return json(400, { error: 'bad_code' });
  const now = Date.now();
  const codeHash = await promoHash(code);
  const until = alphaUntil(env);
  if (until !== undefined && now < until && matchesInvite(codeHash, await inviteHashes(env.ALPHA_INVITE_CODES))) return joinAlpha(env, caller, raw);
  const may = await call<LedgerReply>(env.ACCOUNTS, caller.accountId, { op: 'inviteTry', now });
  if (may.guest) return SIGN_IN_REQUIRED();
  if (!may.ok) return json(429, { error: 'too_many_invite_tries' });
  const friends = friendInvitesOpen(env, now);
  if (referralRuns(env.REFERRAL_RUNS) > 0 || friends) {
    const ref = await call<PromoReply>(env.ADMIN, 'admin', { op: 'refFind', codeHash });
    if (ref.ok && ref.accountId) {
      if (ref.accountId === caller.accountId) return json(409, { error: 'own_code' });
      const runs = referralRuns(env.REFERRAL_RUNS);
      if (friends && !(await friendsOff(env, ref.accountId, codeHash))) {
        const [inviter, self] = await Promise.all([
          call<LedgerReply>(env.ACCOUNTS, ref.accountId, { op: 'peek' }),
          call<LedgerReply>(env.ACCOUNTS, caller.accountId, { op: 'peek' }),
        ]);
        if (inviter.ok && inviter.alpha && !(self.ok && self.alpha)) {
          const joined = await joinAsFriend(env, caller, ref.accountId, now);
          if (runs === 0) return joined;
          // With invites on, the same code is also the friend's referral, as the tester's invite card promises.
          const referred = await useReferral(env, caller, ref.accountId);
          // The code's own refusal stands unless the referral went through: the code may let this friend in tomorrow.
          if (joined.status !== 200) return referred.status === 200 ? referred : joined;
          return referred.status === 200 ? json(200, { alpha: true, alphaEnds: env.ALPHA_ENDS, ...((await referred.json()) as object) }) : joined;
        }
        if (inviter.ok && inviter.alpha && runs === 0) return json(200, { alpha: true, alphaEnds: env.ALPHA_ENDS });
      }
      if (runs > 0) return useReferral(env, caller, ref.accountId);
    }
  }
  const found = await call<PromoReply>(env.ADMIN, 'admin', { op: 'redeem', codeHash, now });
  if (!found.ok || !found.grant) {
    await call<LedgerReply>(env.ACCOUNTS, caller.accountId, { op: 'inviteFailed', now });
    return json(403, { error: 'bad_code' });
  }
  const bonusNano = found.grant.bonusCredits ? creditsToNano(found.grant.bonusCredits, markupOf(env.CREDIT_MARKUP)) : 0;
  const r = await call<LedgerReply>(env.ACCOUNTS, caller.accountId, { op: 'promo', codeHash, now, ...found.grant, ...(bonusNano ? { bonusNano } : {}) });
  if (!r.ok) {
    await call<PromoReply>(env.ADMIN, 'admin', { op: 'release', codeHash });
    return r.reason === 'sign_in_required' ? SIGN_IN_REQUIRED() : json(409, { error: 'promo_used' });
  }
  await log(caller, { ev: 'promo' });
  const g = found.grant;
  return json(200, {
    promo: {
      ...(g.adventures ? { adventures: g.adventures } : {}),
      ...(g.dailyCapNano ? { dailyCapUsd: g.dailyCapNano / 1e9, capEnds: new Date(g.until).toISOString() } : {}),
      ...(g.strongModels && !haikuOnly(env) ? { alphaModels: true } : {}),
      ...(g.bonusCredits ? { bonusCredits: g.bonusCredits } : {}),
    },
    adventuresLeft: r.adventures,
  });
}

/**
 * GET /v1/admin/settings: each setting's value now, the overrides and the recent changes. POST {NAME: "value" | null}
 * overrides settings, or with null puts one back to its deployed value; all or none apply.
 */
async function adminSettings(request: Request, body: Uint8Array<ArrayBuffer>, env: Env): Promise<Response> {
  if (!isAdmin(request.headers.get('authorization'), env.ADMIN_TOKEN)) return json(401, { error: 'not_admin' });
  let r: PromoReply;
  if (request.method === 'GET') {
    r = await call<PromoReply>(env.ADMIN, 'admin', { op: 'settings' });
  } else {
    let raw: unknown;
    try {
      raw = JSON.parse(new TextDecoder().decode(body));
    } catch {
      return json(400, { error: 'not_json' });
    }
    const changes = parseSettingChanges(raw);
    if (typeof changes === 'string') return json(400, { error: changes });
    r = await call<PromoReply>(env.ADMIN, 'admin', { op: 'setSettings', changes, now: Date.now() });
    forgetSettings(env);
  }
  if (!r.ok) return json(500, { error: 'store' });
  const overrides = r.settings ?? {};
  const deployed = env as unknown as Record<string, string | undefined>;
  const now = Object.fromEntries(Object.keys(SETTING_RULES).map((k) => [k, overrides[k] ?? deployed[k] ?? null]));
  return json(200, { now, overrides, log: r.log ?? [] });
}

/**
 * The promos with each one's worst-case model cost, and the total over those still open. PROMO_COST_CAP_USD holds
 * that total, so the cost of unused free credits stays under what credit sales bring in.
 */
async function promoCosts(env: Env, now: number) {
  const r = await call<PromoReply>(env.ADMIN, 'admin', { op: 'list' });
  const free = freeModels(env.FREE_MODEL, env.FREE_FALLBACK_MODEL).model;
  const cost = (p: Promo) => promoWorstCaseUsd(p, runSpendLimitNano(free) / 1e9, markupOf(env.CREDIT_MARKUP), now);
  const promos = (r.ok ? (r.promos ?? []) : []).map((p) => ({ ...p, worstCaseUsd: cost(p) }));
  const openUsd = promos.filter((p) => now < p.redeemBy && p.uses < p.maxUses).reduce((t, p) => t + p.worstCaseUsd, 0);
  return { promos, openUsd: Math.round(openUsd * 100) / 100, cost };
}

/**
 * POST /v1/admin/promos makes a code from {code, adventures?, bonusCredits?, dailyCapUsd?, capUntil?, alphaModels?,
 * redeemBy, maxUses}, refused when it would take the open promos' worst case past PROMO_COST_CAP_USD; GET lists them.
 */
async function adminPromos(request: Request, body: Uint8Array<ArrayBuffer>, env: Env): Promise<Response> {
  if (!isAdmin(request.headers.get('authorization'), env.ADMIN_TOKEN)) return json(401, { error: 'not_admin' });
  const now = Date.now();
  const capUsd = Number(env.PROMO_COST_CAP_USD) > 0 ? Number(env.PROMO_COST_CAP_USD) : undefined;
  if (request.method === 'GET') {
    const { promos, openUsd } = await promoCosts(env, now);
    return json(200, { promos, openWorstCaseUsd: openUsd, ...(capUsd !== undefined ? { capUsd } : {}) });
  }
  let raw: unknown;
  try {
    raw = JSON.parse(new TextDecoder().decode(body));
  } catch {
    return json(400, { error: 'not_json' });
  }
  const promo = parsePromo(raw);
  if (typeof promo === 'string') return json(400, { error: promo });
  const { openUsd, cost } = await promoCosts(env, now);
  const worstCaseUsd = cost(promo);
  if (capUsd !== undefined && now < promo.redeemBy && openUsd + worstCaseUsd > capUsd) return json(409, { error: 'over_promo_cost_cap', worstCaseUsd, openWorstCaseUsd: openUsd, capUsd });
  const r = await call<PromoReply>(env.ADMIN, 'admin', { op: 'create', codeHash: await promoHash(promo.code), promo });
  return r.ok ? json(200, { created: promo.code, worstCaseUsd }) : json(409, { error: 'promo_exists' });
}

/** POST /v1/daily-limit {credits}: the person's own limit on what credits may spend in one UTC day; 0 turns it off. */
async function setDailyLimit(env: Env, caller: Caller, raw: unknown): Promise<Response> {
  const credits = (raw as { credits?: unknown } | null)?.credits;
  if (typeof credits !== 'number' || !Number.isInteger(credits) || credits < 0 || credits > MAX_DAILY_LIMIT_CREDITS) return json(400, { error: 'bad_daily_limit' });
  const r = await call<LedgerReply>(env.ACCOUNTS, caller.accountId, { op: 'dailyLimit', credits, now: Date.now() });
  if (!r.ok) return r.reason === 'sign_in_required' ? SIGN_IN_REQUIRED() : json(403, { error: r.reason });
  await log(caller, { ev: 'daily_limit', credits });
  return json(200, { adventuresLeft: r.adventures, paid: r.paid === true, ...balanceOut(env, r) });
}

/**
 * POST /v1/lite {buy?, autoRenew?}: buys a month of unlimited Haiku from bought credits at LITE_MONTH_CREDITS, which
 * costs no Paddle fee, and turns monthly renewal on or off. Bonus credits never pay for it.
 */
async function lite(env: Env, caller: Caller, raw: unknown): Promise<Response> {
  const r0 = (raw ?? {}) as { buy?: unknown; autoRenew?: unknown };
  const buy = r0.buy === true;
  if ((r0.buy !== undefined && typeof r0.buy !== 'boolean') || (r0.autoRenew !== undefined && typeof r0.autoRenew !== 'boolean')) return json(400, { error: 'bad_lite' });
  if (!buy && r0.autoRenew === undefined) return json(400, { error: 'bad_lite' });
  const nano = liteNano(env);
  if (nano === 0 || (buy && sellingShut(env, caller.accountId))) return json(403, { error: 'not_selling' });
  const r = await call<LedgerReply>(env.ACCOUNTS, caller.accountId, { op: 'lite', nano, buy, ...(r0.autoRenew !== undefined ? { autoRenew: r0.autoRenew } : {}), now: Date.now() });
  if (!r.ok) return r.reason === 'sign_in_required' ? SIGN_IN_REQUIRED() : json(403, { error: r.reason });
  await log(caller, { ev: 'lite', buy });
  return json(200, { adventuresLeft: r.adventures, paid: r.paid === true, ...balanceOut(env, r) });
}

/** POST /v1/runs/end {runId, finished}: the app ends a run; an unfinished paid run gets its credits back within the monthly allowance. */
async function endRun(env: Env, caller: Caller, raw: unknown): Promise<Response> {
  const r0 = (raw ?? {}) as { runId?: unknown; finished?: unknown };
  if (typeof r0.runId !== 'string' || !RUN_ID.test(r0.runId) || typeof r0.finished !== 'boolean') return json(400, { error: 'bad_end' });
  const markup = markupOf(env.CREDIT_MARKUP);
  const r = await call<LedgerReply>(env.ACCOUNTS, caller.accountId, {
    op: 'endRun',
    runId: r0.runId,
    finished: r0.finished,
    refundShare: share(env.REFUND_SHARE, 0.2),
    refundFloorNano: creditsToNano(count(env.REFUND_FLOOR_CREDITS ?? '50'), markup),
    now: Date.now(),
  });
  if (!r.ok) return json(404, { error: r.reason });
  await log(caller, { ev: 'end', finished: r0.finished, refundedNano: r.refundedNano ?? 0 });
  return json(200, { refundedCredits: nanoToCredits(r.refundedNano ?? 0, markup), ...balanceOut(env, r) });
}
/** What a guest is refused with when signing in would lift the limit; the app answers it with the sign-in prompt. */
const SIGN_IN_REQUIRED = () => json(402, { error: 'sign_in_required' });

/** The model and effort a run asks for, if it names them; a value outside the app's own lists is a bad request. */
function parseChoice(raw: unknown): ActChoice | undefined {
  const r = (raw ?? {}) as { model?: unknown; effort?: unknown };
  if (r.model === undefined && r.effort === undefined) return undefined;
  if (r.model !== undefined && !isActModel(r.model)) throw new InvalidRequest('unknown model');
  if (r.effort !== undefined && !isActEffort(r.effort)) throw new InvalidRequest('unknown effort');
  return { model: (r.model as string | undefined) ?? FUNDED_MODEL, effort: (r.effort as ActChoice['effort'] | undefined) ?? 'low' };
}

async function startRun(env: Env, caller: Caller, raw: unknown): Promise<Response> {
  const mode = (raw as { mode?: unknown } | null)?.mode === 'fast' ? 'fast' : 'accurate';
  // A rescue finishes a stuck run on Sonnet from credits; with none it is refused rather than run free.
  const rescue = (raw as { rescue?: unknown } | null)?.rescue === true;
  let choice: ActChoice | undefined;
  try {
    choice = rescue ? { model: RESCUE_MODEL, effort: 'low' } : parseChoice(raw);
  } catch (err) {
    return json(400, { error: (err as Error).message });
  }
  const runId = crypto.randomUUID();
  // The ledger applies the choice only on an account with bought tokens; free and guest runs keep the defaults.
  const now = Date.now();
  await takeOpenSeat(env, caller, now);
  const until = alphaUntil(env);
  const r = await call<LedgerReply>(env.ACCOUNTS, caller.accountId, {
    op: 'startRun',
    welcome: welcome(env),
    runId,
    mode,
    ...(choice ? { choice } : {}),
    ...(rescue ? { rescue } : {}),
    ...(until !== undefined ? { alphaUntil: until } : {}),
    refill: refill(env),
    refillEvery: count(env.REFILL_EVERY_DAYS),
    free: freeModels(env.FREE_MODEL, env.FREE_FALLBACK_MODEL),
    alphaStrongAfter: strongAfter(env),
    liteNano: sellingShut(env, caller.accountId) ? 0 : liteNano(env),
    ...(haikuOnly(env) ? { haikuOnly: true } : {}),
    now,
  });
  await log(caller, { ev: 'run', ok: r.ok, ...(r.guest ? { guest: true } : {}), ...(r.ok && r.alpha ? { alpha: true } : {}), ...(r.ok ? { paid: r.paid === true } : { reason: r.reason }) });
  if (!r.ok && r.guest && r.reason === 'allowance_used') return SIGN_IN_REQUIRED();
  if (r.ok && r.paid !== true) await recordUsage(env, caller.accountId, { runs: 1, nano: 0, ...(r.alpha ? { alpha: true } : {}) }, now);
  return r.ok
    ? json(200, {
        runId,
        adventuresLeft: r.adventures,
        paid: r.paid === true,
        model: r.model,
        effort: r.effort,
        ...(r.alpha ? { alpha: true, ...(r.strongModels ? { strongModels: true } : {}) } : {}),
        ...balanceOut(env, r),
        // The run is the plan's own Haiku: no adventure, no credits.
        ...(r.plan ? { onPlan: true } : {}),
      })
    : json(403, { error: r.reason });
}

async function turn(env: Env, caller: Caller, raw: unknown): Promise<Response> {
  const req = parseFundedTurn(raw);
  const now = Date.now();
  const inputEstimate = estimateInputTokens(req.turn);

  // Reserve the worst case on the account (which knows the run's model), then on the day's pool; both are released
  // to the real cost after.
  const ledgerReply = await call<LedgerReply>(env.ACCOUNTS, caller.accountId, {
    op: 'reserveTurn',
    runId: req.runId,
    ...(haikuOnly(env) ? { haikuOnly: true } : {}),
    fallback: req.fallback,
    inputTokens: inputEstimate,
    maxTokens: MAX_TOKENS,
    dailyCapNano: usdToNano(env.ACCOUNT_DAILY_CAP_USD),
    ...(env.ALPHA_ACCOUNT_DAILY_CAP_USD ? { alphaDailyCapNano: usdToNano(env.ALPHA_ACCOUNT_DAILY_CAP_USD) } : {}),
    planDailyCapNano: usdToNano(env.PLAN_HAIKU_DAILY_USD ?? '0.10'),
    paidDailyCapNano: creditsToNano(count(env.PAID_DAILY_CAP_CREDITS ?? '2000'), markupOf(env.CREDIT_MARKUP)),
    dailyLimitDefaultCredits: defaultDailyLimit(env),
    markup: markupOf(env.CREDIT_MARKUP),
    now,
  });
  if (!ledgerReply.ok) {
    await log(caller, { ev: 'turn', refused: ledgerReply.reason });
    return json(403, { error: ledgerReply.reason });
  }
  const model = ledgerReply.model!;
  const effort = ledgerReply.effort ?? 'low';
  const guest = ledgerReply.guest === true;
  const alpha = ledgerReply.alpha === true;
  // Credits pay for a paid turn and the plan for a plan's Haiku turn, so neither is drawn from the free pool.
  const paid = ledgerReply.paid === true;
  const onPlan = ledgerReply.plan === true;
  const reserveNano = ledgerReply.reserveNano!;
  const settleAccount = (actualNano: number, actionType?: string) =>
    call<LedgerReply>(env.ACCOUNTS, caller.accountId, { op: 'settleTurn', runId: req.runId, reservedNano: reserveNano, actualNano, ...(paid ? { paid } : {}), actionType, now: Date.now(), referralRuns: referralRuns(env.REFERRAL_RUNS) });

  // Nothing is spent until Anthropic is called, so a pool that refuses, or cannot be reached, frees the account's
  // reservation in full; the finally below runs on every way out.
  let actualNano = 0;
  let actionType: string | undefined;
  let pooled = false;
  let started = 0;
  try {
    if (!paid && !onPlan) {
      const pool = await call<BudgetReply>(env.BUDGET, 'global', {
        op: 'reserve',
        nano: reserveNano,
        capNano: usdToNano(env.DAILY_CAP_USD),
        ...(guest ? { guestCapNano: usdToNano(env.GUEST_DAILY_CAP_USD ?? '0') } : {}),
        now,
      });
      if (!pool.ok) {
        await log(caller, { ev: 'turn', refused: pool.guestFull ? 'guest_pool' : 'daily_pool' });
        return pool.guestFull ? SIGN_IN_REQUIRED() : json(403, { error: 'daily_pool' });
      }
      pooled = true;
    }

    started = Date.now();
    // Until Anthropic's usage is read, the turn may have been billed in full: a timeout, a dropped connection or an
    // unreadable reply settles at the reservation, never at nothing.
    actualNano = reserveNano;
    const res = await fetch(`${env.ANTHROPIC_BASE_URL ?? 'https://api.anthropic.com'}/v1/messages`, {
      method: 'POST',
      headers: { 'x-api-key': env.ANTHROPIC_API_KEY, ...messagesHeaders(model) },
      body: JSON.stringify(buildMessagesBody(model, req.turn, effort)),
      signal: AbortSignal.timeout(ANTHROPIC_TIMEOUT_MS),
    });
    const body = (await res.json()) as AnthropicResponse;
    const inputTokens = body.usage?.input_tokens ?? 0;
    const outputTokens = body.usage?.output_tokens ?? 0;
    const cacheWriteTokens = body.usage?.cache_creation_input_tokens ?? 0;
    const cacheReadTokens = body.usage?.cache_read_input_tokens ?? 0;
    if (body.usage) actualNano = costNano(model, inputTokens, outputTokens, cacheWriteTokens, cacheReadTokens);
    // A refusal Anthropic answered with its error shape bills nothing.
    else if (body.type === 'error') actualNano = 0;
    const ms = Date.now() - started;
    await log(caller, { ev: 'turn', model, effort, ...(paid ? { paid } : {}), status: res.status, inputTokens, outputTokens, cacheWriteTokens, cacheReadTokens, costNano: actualNano, ms });

    if (!res.ok || body.type === 'error') {
      // Anthropic's own message can echo the request, so it stays on the server.
      return json(res.status === 429 || res.status >= 500 ? 503 : 502, { error: 'upstream', status: res.status });
    }
    const parsed = parseProposedAction(body, req.turn.canLook === true);
    if ('error' in parsed) return json(422, { error: parsed.error });
    const action = parsed.action;
    actionType = action.type;
    if (action.value !== undefined && action.value.length > LIMITS.answer) action.value = action.value.slice(0, LIMITS.answer);
    return json(200, { action, usage: { inputTokens, outputTokens, cacheWriteTokens, cacheReadTokens, ms } });
  } catch (err) {
    // Only the Anthropic call is answered as an upstream failure; a failing Durable Object is this server's own error.
    if (started === 0) throw err;
    await log(caller, { ev: 'turn', model, status: 'fetch_failed', ms: Date.now() - started });
    return json(503, { error: 'upstream' });
  } finally {
    if (pooled) await call<BudgetReply>(env.BUDGET, 'global', { op: 'settle', reservedNano: reserveNano, actualNano, ...(guest ? { guest } : {}), now: Date.now() });
    const settled = await settleAccount(actualNano, actionType);
    // The friend's ledger has paid its own side once; the inviter's ledger pays at most once per friend.
    if (settled.ok && settled.referrer) {
      const reward = await call<LedgerReply>(env.ACCOUNTS, settled.referrer, { op: 'referralReward', from: caller.accountId, runs: referralRuns(env.REFERRAL_RUNS), now: Date.now() });
      await log(caller, { ev: 'referral', rewarded: reward.ok && reward.credited === true });
    }
    if (!paid && actualNano > 0) await recordUsage(env, caller.accountId, { runs: 0, nano: actualNano, ...(alpha ? { alpha } : {}) }, Date.now());
  }
}

/** The env with the run-time settings applied, as every funded route reads it. */
export function liveEnv(env: Env): Promise<Env> {
  return withSettings(env, async () => {
    const r = await call<PromoReply>(env.ADMIN, 'admin', { op: 'settings' });
    return r.ok ? r.settings : undefined;
  });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const path = new URL(request.url).pathname;
    const route = `${request.method} ${path}`;
    const routes = [
      'POST /v1/profile',
      'POST /v1/session',
      'POST /v1/apple/start',
      'GET /v1/apple/callback',
      'POST /v1/email/start',
      'POST /v1/runs',
      'POST /v1/turns',
      'GET /v1/account',
      'POST /v1/alpha',
      'POST /v1/runs/end',
      'POST /v1/checkout',
      'POST /v1/codes',
      'POST /v1/lite',
      'POST /v1/daily-limit',
      'POST /v1/reward-roll',
    ];
    // Outcomes, reports and their reading spend nothing on Anthropic, so the kill switch does not stop them.
    if ((path === '/v1/admin/promos' || path === '/v1/admin/settings') && (request.method === 'GET' || request.method === 'POST')) {
      const raw = await readCapped(request, 10_000);
      if (!raw) return json(413, { error: 'too_large' });
      return path === '/v1/admin/promos' ? adminPromos(request, raw, env) : adminSettings(request, raw, env);
    }
    // Payments must land even while the kill switch is off, and the checkout page spends nothing.
    if (route === 'GET /checkout') return checkoutPage(env);
    if (route === 'POST /v1/paddle') {
      const raw = await readCapped(request, MAX_BODY_BYTES);
      if (!raw) return json(413, { error: 'too_large' });
      return paddleWebhook(request, raw, env);
    }
    env = await liveEnv(env);
    const statsRead = path === '/v1/stats/outcomes' || path === '/v1/stats/usage' || path.startsWith('/v1/stats/reports');
    if (request.method === 'GET' && statsRead) return readStats(request, env);
    if (route === 'GET /v1/stats/success') return readSuccess(env);
    const learning = route === 'POST /v1/outcomes' || route === 'POST /v1/reports';
    if (!routes.includes(route) && !learning) return json(404, { error: 'not_found' });
    // The kill switch stops spending on Anthropic; learning costs nothing there, so it keeps working.
    if (env.FUNDED_TURNS !== 'on' && !learning) return json(403, { error: 'paused' });

    const body = await readCapped(request, MAX_BODY_BYTES);
    if (!body) return json(413, { error: 'too_large' });

    if (route === 'POST /v1/outcomes') return postOutcome(request, body, env);
    if (route === 'POST /v1/reports') return postReport(request, body, env);
    if (route === 'GET /v1/apple/callback') return appleCallback(request, env);
    if (route === 'POST /v1/session') return signIn(request, body, env, welcome(env));
    if (route === 'POST /v1/profile') return guestProfile(request, body, env, count(env.GUEST_ADVENTURES));
    if (route === 'POST /v1/apple/start') return appleStart(request, body, env);
    if (route === 'POST /v1/email/start') return emailStart(request, body, env);

    const caller = await authenticate(request, body, env.SESSION_SECRET);
    if (!caller) return json(401, { error: 'signed_out' });
    const now = Date.now();
    // A nonce outlives the window in which its signed time is accepted, so a replay is caught either way.
    const fresh = await call<LedgerReply>(env.ACCOUNTS, caller.accountId, {
      op: 'nonce',
      welcome: welcome(env),
      nonce: caller.nonce,
      forgetAt: now + 2 * MAX_SKEW_MS,
      now,
    });
    if (!fresh.ok) return json(401, { error: 'replayed' });

    if (route === 'GET /v1/account') {
      await takeOpenSeat(env, caller, now);
      const r = await call<LedgerReply>(env.ACCOUNTS, caller.accountId, {
        op: 'account',
        welcome: welcome(env),
        refill: refill(env),
        refillEvery: count(env.REFILL_EVERY_DAYS),
        alphaStrongAfter: strongAfter(env),
        liteNano: sellingShut(env, caller.accountId) ? 0 : liteNano(env),
        now,
      });
      const until = alphaUntil(env);
      const alpha = r.ok && r.alpha === true && until !== undefined && now < until;
      const only = haikuOnly(env);
      return json(200, {
        adventuresLeft: r.ok ? r.adventures : 0,
        guest: r.guest === true,
        // Credits pay for nothing while Haiku is the only model, so the app offers no choice; only a TEST_BUYERS account is shown `sells`.
        paid: !only && r.ok && r.paid === true,
        ...(only ? { haikuOnly: true } : {}),
        ...(alpha ? { alpha: true, ...(r.strongModels && !only ? { strongModels: true } : {}), ...(strongAfter(env) ? { alphaRunsDone: r.alphaDone ?? 0, strongAfterRuns: strongAfter(env) } : {}) } : {}),
        ...balanceOut(env, r),
        ...(await invitesOut(env, caller, r, now)),
        ...rewardOut(env, r, now),
        // What the checkout sells now, by name, so the app shows only buttons that work.
        ...(!sellingShut(env, caller.accountId) && Object.keys(catalog(env)).length > 0 ? { sells: Object.keys(catalog(env)), ...planLevels(env) } : {}),
      });
    }
    let raw: unknown;
    try {
      raw = body.byteLength === 0 && request.method === 'GET' ? {} : JSON.parse(new TextDecoder().decode(body));
    } catch {
      return json(400, { error: 'not_json' });
    }
    if (route === 'POST /v1/runs') return startRun(env, caller, raw);
    if (route === 'POST /v1/alpha') return joinAlpha(env, caller, raw);
    if (route === 'POST /v1/runs/end') return endRun(env, caller, raw);
    if (route === 'POST /v1/codes') return redeemCode(env, caller, raw);
    if (route === 'POST /v1/lite') return lite(env, caller, raw);
    if (route === 'POST /v1/daily-limit') return setDailyLimit(env, caller, raw);
    if (route === 'POST /v1/reward-roll') return rewardRoll(env, caller);
    if (route === 'POST /v1/checkout') {
      if (sellingShut(env, caller.accountId)) return json(403, { error: 'not_selling' });
      const acct = await call<LedgerReply>(env.ACCOUNTS, caller.accountId, { op: 'account', welcome: welcome(env), now });
      if (acct.guest) return SIGN_IN_REQUIRED();
      const hasPlan = acct.ok && acct.planEnds !== undefined && !acct.planCanceled;
      const current = hasPlan && acct.planSubId && acct.planLevel ? { subId: acct.planSubId, level: acct.planLevel } : undefined;
      return startCheckout(env, caller.accountId, raw, hasPlan, current);
    }
    try {
      return await turn(env, caller, raw);
    } catch (err) {
      if (err instanceof InvalidRequest) return json(400, { error: err.message });
      throw err;
    }
  },
};
