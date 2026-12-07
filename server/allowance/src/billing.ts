/**
 * What an account has paid for: credits (from packs and the monthly plan's payments), free bonus credits, and
 * unlimited Haiku time. No credit ever expires, bought or bonus. The ledger stores money as nanodollars of model
 * cost; a credit is one cent of price, so converting between them applies the markup, and only the worker does that,
 * from CREDIT_MARKUP.
 */

/** A monthly plan, set by its paid transactions. Each payment adds its credits to the paid balance, where they stay. */
export interface Plan {
  subId: string;
  /** When the paid period ends, in ms. The plan's perks hold for PLAN_GRACE_MS past it, while Paddle retries a card. */
  periodEnd: number;
  canceled?: boolean;
  /** The monthly level's credits, which each renewal pays; absent for Lite by card, which carries none. */
  level?: number;
}

/** One credited Paddle transaction, kept so a redelivered webhook credits nothing and a refund knows what to take back. */
export interface TxnRecord {
  nano: number;
  /** Paddle's subtotal in the currency's smallest unit, to size a partial refund. */
  total: number;
  planSubId?: string;
  takenBackNano?: number;
  adjustments?: string[];
  /** The share of the payment refunded across all its adjustments so far, up to 1; a plan ends once it reaches 1. */
  refundedShare?: number;
  /** The unlimited Haiku time this transaction's packs added, taken back in proportion to a refund. */
  haikuMs?: number;
  haikuTakenMs?: number;
  /** The ad-free time a pack promotion added, taken back in proportion to a refund like the Haiku time. */
  adsOffMs?: number;
  adsOffTakenMs?: number;
}

export interface BillingState {
  /** Bought credits: packs and plan payments. */
  paidNano?: number;
  /** Free bonus credits (promo codes), kept apart from bought ones and spent first; they have no cash value. */
  bonusNano?: number;
  reservedPaidNano?: number;
  plan?: Plan;
  txns?: Record<string, TxnRecord>;
  paidDay?: string;
  paidSpentTodayNano?: number;
  month?: string;
  paidSpentMonthNano?: number;
  refundedMonthNano?: number;
  /** Bought packs and Lite months switch on unlimited Haiku (the plan's own, with its fair-use cap) until this time, in ms. */
  haikuUntil?: number;
  /** A Lite month is bought again from bought credits each time the Haiku time runs out, while they cover it. */
  liteAutoRenew?: boolean;
  /** Lite keeps ads off until the end of the Haiku time its month joined. */
  liteUntil?: number;
  /** Packs bought during a promotion (PACK_ADS_OFF_DAYS) keep ads off until this time. */
  packAdsOffUntil?: number;
  /** The person's own limit on what credits may spend in one UTC day, in credits; 0 is none. Unset, DAILY_LIMIT_CREDITS. */
  dailyLimitCredits?: number;
}

/** The days a plan keeps working after its period ends without a renewal payment, while Paddle retries the card. */
export const PLAN_GRACE_MS = 3 * 86_400_000;

const day = (now: number) => new Date(now).toISOString().slice(0, 10);
const month = (now: number) => new Date(now).toISOString().slice(0, 7);

export const planLive = (s: BillingState, now: number) => s.plan !== undefined && !s.plan.canceled && now < s.plan.periodEnd + PLAN_GRACE_MS;

/** Whether runs on the free model go through as the plan's do: on the plan, or inside a pack's unlimited Haiku time. */
export const haikuLive = (s: BillingState, now: number) => planLive(s, now) || (s.haikuUntil ?? 0) > now;

/** Everything a paid turn may still reserve: bonus credits and bought ones, less what turns in flight hold. */
export const spendableNano = (s: BillingState) => (s.bonusNano ?? 0) + (s.paidNano ?? 0) - (s.reservedPaidNano ?? 0);

function rollDay(s: BillingState, now: number): void {
  if (s.paidDay === day(now)) return;
  s.paidDay = day(now);
  s.paidSpentTodayNano = 0;
}

function rollMonth(s: BillingState, now: number): void {
  if (s.month === month(now)) return;
  s.month = month(now);
  s.paidSpentMonthNano = 0;
  s.refundedMonthNano = 0;
}

/** Whether a paid turn reserving `nano` would pass the account's daily paid ceiling, which limits what a stolen session can drain. */
export function overPaidDailyCap(s: BillingState, nano: number, capNano: number, now: number): boolean {
  rollDay(s, now);
  return (s.paidSpentTodayNano ?? 0) + (s.reservedPaidNano ?? 0) + nano > capNano;
}

/** What credits have paid today, settled turns only. */
export function paidSpentTodayNano(s: BillingState, now: number): number {
  return s.paidDay === day(now) ? (s.paidSpentTodayNano ?? 0) : 0;
}

/** The most credits a person may choose as their own daily limit; past it the account's own ceiling rules anyway. */
export const MAX_DAILY_LIMIT_CREDITS = 50_000;

/** The person's daily limit in credits: their own choice, else `fallback`; 0 means they set none. */
export const dailyLimitCredits = (s: BillingState, fallback: number) => s.dailyLimitCredits ?? fallback;

/** A month of Lite, the unlimited Haiku time one purchase from credits adds. */
export const LITE_MONTH_MS = 30 * 86_400_000;

/**
 * Buys one Lite month from bought credits only: bonus credits have no cash value, so they never pay for a plan. The
 * month starts when the Haiku time already held ends. Returns false, changing nothing, when bought credits fall short.
 */
export function buyLiteMonth(s: BillingState, nano: number, now: number): boolean {
  if (!(nano > 0) || (s.paidNano ?? 0) - Math.max(0, (s.reservedPaidNano ?? 0) - (s.bonusNano ?? 0)) < nano) return false;
  s.paidNano = (s.paidNano ?? 0) - nano;
  s.haikuUntil = Math.max(now, s.haikuUntil ?? 0) + LITE_MONTH_MS;
  s.liteUntil = s.haikuUntil;
  return true;
}

/** Until when ads stay off: Lite, the monthly plan, or packs bought during an ads-off promotion. Packs alone keep ads. */
export function adsOffUntil(s: BillingState, now: number): number | undefined {
  const live = (t: number | undefined) => ((t ?? 0) > now ? t! : 0);
  const ends = Math.max(live(s.liteUntil), live(s.packAdsOffUntil), s.plan && planLive(s, now) ? s.plan.periodEnd : 0);
  return ends > 0 ? ends : undefined;
}

/** Renews Lite once its time is up, when the person turned renewing on and bought credits cover a month. */
export function renewLite(s: BillingState, nano: number | undefined, now: number): void {
  if (s.liteAutoRenew && nano && (s.haikuUntil ?? 0) <= now) buyLiteMonth(s, nano, now);
}

/** What a settled paid turn took from bonus credits and from bought ones. */
export interface Spent {
  bonus: number;
  paid: number;
}

/** Takes a settled paid turn's cost from bonus credits first, then bought ones; returns how much came from each. */
export function chargePaid(s: BillingState, actualNano: number, now: number): Spent {
  rollDay(s, now);
  rollMonth(s, now);
  const bonus = Math.min(actualNano, s.bonusNano ?? 0);
  if (bonus > 0) s.bonusNano = (s.bonusNano ?? 0) - bonus;
  const paid = actualNano - bonus;
  s.paidNano = Math.max(0, (s.paidNano ?? 0) - paid);
  s.paidSpentTodayNano = (s.paidSpentTodayNano ?? 0) + actualNano;
  s.paidSpentMonthNano = (s.paidSpentMonthNano ?? 0) + actualNano;
  return { bonus, paid };
}

/** Adds free bonus credits, which never expire. */
export function addBonus(s: BillingState, nano: number): void {
  if (Number.isSafeInteger(nano) && nano > 0) s.bonusNano = (s.bonusNano ?? 0) + nano;
}

export interface Purchase {
  txnId: string;
  packNano: number;
  total: number;
  /**
   * The plan's paid period and level; the payment's credits are in packNano with any packs. An `upgrade` is the charge
   * for moving up mid-period: it adds what was paid, never more than the step between the levels, at `markup`.
   */
  plan?: { subId: string; periodEnd: number; level?: number; upgrade?: { paidCredits: number; markup: number } };
  /** Unlimited Haiku time the packs add, from now or from the end of time already held. */
  haikuMs?: number;
  /** Ad-free time the packs add while a promotion runs, stacking the same way. */
  adsOffMs?: number;
}

/** Credits one completed transaction once; a plan payment (first or renewal) also moves the plan's period on. */
export function applyPurchase(s: BillingState, p: Purchase, now: number): boolean {
  s.txns ??= {};
  if (s.txns[p.txnId]) return false;
  const nano = p.packNano + upgradeNano(s, p.plan);
  s.paidNano = (s.paidNano ?? 0) + nano;
  if (p.haikuMs && p.haikuMs > 0) s.haikuUntil = Math.max(now, s.haikuUntil ?? 0) + p.haikuMs;
  if (p.adsOffMs && p.adsOffMs > 0) s.packAdsOffUntil = Math.max(now, s.packAdsOffUntil ?? 0) + p.adsOffMs;
  // Paddle may deliver an older plan payment after a newer one; its credits count, but it never moves the period back.
  const newer = !s.plan || s.plan.subId !== p.plan?.subId || (p.plan?.periodEnd ?? 0) > s.plan.periodEnd;
  const level = p.plan?.level ? { level: p.plan.level } : {};
  if (p.plan?.upgrade) {
    // Two upgrades' charges can arrive out of order; the later level wins, so the earlier one never moves it back down.
    if (s.plan?.subId === p.plan.subId && (p.plan.level ?? 0) > (s.plan.level ?? 0)) s.plan = { ...s.plan, ...level };
  } else if (p.plan && newer) s.plan = { subId: p.plan.subId, periodEnd: p.plan.periodEnd, ...level };
  s.txns[p.txnId] = { nano, total: p.total, ...(p.plan && !p.plan.upgrade ? { planSubId: p.plan.subId } : {}), ...(p.haikuMs ? { haikuMs: p.haikuMs } : {}), ...(p.adsOffMs ? { adsOffMs: p.adsOffMs } : {}) };
  return true;
}

/** An upgrade charge's credits: what it paid, capped at the step up from the level the plan was on. */
function upgradeNano(s: BillingState, plan: Purchase['plan']): number {
  if (!plan?.upgrade || s.plan?.subId !== plan.subId) return 0;
  const step = Math.max(0, (plan.level ?? 0) - (s.plan.level ?? 0));
  return creditsToNano(Math.min(step, Math.max(0, Math.floor(plan.upgrade.paidCredits))), plan.upgrade.markup);
}

/** Moving down takes effect at the next renewal, which then pays the lower level; nothing is charged or credited now. */
export function applyPlanLevel(s: BillingState, subId: string, level: number): void {
  if (s.plan?.subId === subId && level > 0) s.plan.level = level;
}

/** Follows the subscription's status: canceled or paused ends the plan's perks now; active again restores them. */
export function applyPlanStatus(s: BillingState, subId: string, status: string): void {
  if (!s.plan || s.plan.subId !== subId) return;
  if (status === 'canceled' || status === 'paused') s.plan.canceled = true;
  else if (status === 'active' || status === 'trialing') delete s.plan.canceled;
}

/**
 * Takes back the credits of a refunded or charged-back transaction, in proportion to the refunded share, once per
 * adjustment. Credits already spent cannot be taken back, so the balance stops at zero.
 */
export function applyRefund(s: BillingState, txnId: string, adjustmentId: string, share: number): number {
  const rec = s.txns?.[txnId];
  if (!rec || rec.adjustments?.includes(adjustmentId)) return 0;
  rec.adjustments = [...(rec.adjustments ?? []), adjustmentId];
  // A record from before refundedShare existed carries only what was taken back, so the running share starts there.
  const before = rec.refundedShare ?? (rec.nano > 0 ? Math.min(1, (rec.takenBackNano ?? 0) / rec.nano) : 0);
  rec.refundedShare = Math.min(1, before + Math.min(1, Math.max(0, share)));
  const target = Math.min(rec.nano, Math.round(rec.nano * Math.min(1, Math.max(0, share))) + (rec.takenBackNano ?? 0));
  const take = Math.max(0, target - (rec.takenBackNano ?? 0));
  rec.takenBackNano = (rec.takenBackNano ?? 0) + take;
  s.paidNano = Math.max(0, (s.paidNano ?? 0) - take);
  if (rec.haikuMs) {
    const targetMs = Math.min(rec.haikuMs, Math.round(rec.haikuMs * Math.min(1, Math.max(0, share))) + (rec.haikuTakenMs ?? 0));
    const takeMs = Math.max(0, targetMs - (rec.haikuTakenMs ?? 0));
    rec.haikuTakenMs = (rec.haikuTakenMs ?? 0) + takeMs;
    if (s.haikuUntil !== undefined) s.haikuUntil -= takeMs;
  }
  if (rec.adsOffMs) {
    const targetMs = Math.min(rec.adsOffMs, Math.round(rec.adsOffMs * Math.min(1, Math.max(0, share))) + (rec.adsOffTakenMs ?? 0));
    const takeMs = Math.max(0, targetMs - (rec.adsOffTakenMs ?? 0));
    rec.adsOffTakenMs = (rec.adsOffTakenMs ?? 0) + takeMs;
    if (s.packAdsOffUntil !== undefined) s.packAdsOffUntil -= takeMs;
  }
  // Refunds in parts add up; the epsilon keeps parts like 0.7, 0.2 and 0.1 (which sum to 0.9999999999999999) from falling short of whole.
  if (rec.planSubId && rec.refundedShare >= 1 - 1e-9 && s.plan?.subId === rec.planSubId) s.plan.canceled = true;
  return take;
}

/**
 * Gives back what an unfinished paid run cost, held to a monthly allowance: `share` of the month's paid spending, but
 * never less than `floorNano`, so a light user's few failed runs come back whole. Bought credits come back before
 * bonus ones, each to the line it came from. Returns what was given back.
 */
export function refundRun(s: BillingState, spent: Spent, share: number, floorNano: number, now: number): number {
  rollMonth(s, now);
  const allowance = Math.max(floorNano, Math.floor((s.paidSpentMonthNano ?? 0) * share));
  const amount = Math.min(spent.bonus + spent.paid, Math.max(0, allowance - (s.refundedMonthNano ?? 0)));
  if (amount <= 0) return 0;
  const toPaid = Math.min(spent.paid, amount);
  s.paidNano = (s.paidNano ?? 0) + toPaid;
  if (amount > toPaid) s.bonusNano = (s.bonusNano ?? 0) + amount - toPaid;
  s.refundedMonthNano = (s.refundedMonthNano ?? 0) + amount;
  return amount;
}

/**
 * The credits (cents of price) that `nano` of model cost buys at `markup`, rounded down. One nanodollar of slack lets
 * credits that went in through creditsToNano, which rounds down too, read back whole.
 */
export const nanoToCredits = (nano: number, markup: number) => Math.max(0, Math.floor(((nano + 1) * markup) / 1e7));

/** The model cost, in nanodollars, that `credits` pay for at `markup`. */
export const creditsToNano = (credits: number, markup: number) => Math.max(0, Math.floor((credits * 1e7) / markup));

/** CREDIT_MARKUP as a number, 3 when unset or not a sensible multiplier. */
export function markupOf(raw: string | undefined): number {
  const n = Number(raw);
  return Number.isFinite(n) && n >= 1 ? n : 3;
}
