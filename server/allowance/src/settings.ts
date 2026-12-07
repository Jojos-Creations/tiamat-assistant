/**
 * Settings that change at run time, without a deploy: the admin sets them through POST /v1/admin/settings, and they
 * override the deployed vars of the same name. Only the names below can be set, each within hard limits, so a typo
 * or a slip cannot open the pool past what the server allows. Prices, payments and secrets stay deploy-only.
 */

import type { Env } from './env.js';
import { PRICES } from './prices.js';
import { REFERRAL_RUNS_MAX } from './referrals.js';

export type SettingValues = Record<string, string>;
export interface SettingsLogEntry {
  at: string;
  changes: Record<string, string | null>;
}

/** How many past changes the store keeps, for GET /v1/admin/settings. */
export const SETTINGS_LOG_LENGTH = 100;

const usd = (max: number) => (v: string) => (/^\d+(\.\d+)?$/.test(v) && Number(v) <= max ? undefined : `dollars from 0 to ${max}, like "0.25"`);
const whole = (max: number) => (v: string) => (/^\d+$/.test(v) && Number(v) <= max ? undefined : `a whole number from 0 to ${max}`);
const share = (v: string) => (/^(0(\.\d+)?|1(\.0+)?)$/.test(v) ? undefined : 'a share from 0 to 1, like "0.2"');
/** A YYYY-MM-DD day from today to a year out, or "" to end the alpha now. */
const alphaDay = (v: string) => {
  if (v === '') return undefined;
  const t = /^\d{4}-\d{2}-\d{2}$/.test(v) ? Date.parse(`${v}T00:00:00Z`) : Number.NaN;
  return Number.isFinite(t) && t > Date.now() - 86_400_000 && t <= Date.now() + 366 * 86_400_000
    ? undefined
    : 'a day as YYYY-MM-DD, from today to a year out, or "" to end the alpha';
};
export const TEST_BUYERS_MAX = 20;
/** Account ids as sessions carry them, comma separated: at most 20, or "" for nobody. */
const accountIds = (v: string) => {
  const ids = v === '' ? [] : v.split(',').map((x) => x.trim());
  return ids.length <= TEST_BUYERS_MAX && ids.every((x) => /^[A-Za-z0-9_-]{1,64}$/.test(x)) ? undefined : `up to ${TEST_BUYERS_MAX} account ids (letters, digits, - and _) separated by commas, or "" for nobody`;
};
/** Account ids or invite codes, comma separated: at most 20, or "" for none. */
const idsOrCodes = (v: string) => (accountIds(v) === undefined ? undefined : `up to ${TEST_BUYERS_MAX} account ids or invite codes (letters, digits, - and _) separated by commas, or "" for none`);
const model = (none: boolean) => (v: string) =>
  PRICES[v] !== undefined || (none && v === 'none') ? undefined : `one of ${Object.keys(PRICES).join(', ')}${none ? ', or none' : ''}`;

/** Each setting and what it accepts; the check returns what is wrong, or undefined when the value is fine. */
export const SETTING_RULES: Readonly<Record<string, (v: string) => string | undefined>> = {
  FUNDED_TURNS: (v) => (v === 'on' || v === 'off' ? undefined : 'on or off'),
  HAIKU_ONLY: (v) => (v === 'on' || v === 'off' ? undefined : 'on or off'),
  TEST_BUYERS: accountIds,
  FREE_MODEL: model(false),
  FREE_FALLBACK_MODEL: model(true),
  DAILY_CAP_USD: usd(200),
  ACCOUNT_DAILY_CAP_USD: usd(5),
  ALPHA_ACCOUNT_DAILY_CAP_USD: usd(10),
  GUEST_DAILY_CAP_USD: usd(50),
  PLAN_HAIKU_DAILY_USD: usd(2),
  DAILY_REFILL_ADVENTURES: whole(20),
  REFILL_EVERY_DAYS: whole(31),
  WELCOME_ADVENTURES: whole(200),
  GUEST_ADVENTURES: whole(20),
  ALPHA_ENDS: alphaDay,
  ALPHA_OPEN_SEATS: whole(10_000),
  ALPHA_STRONG_AFTER_RUNS: whole(10_000),
  ALPHA_FRIENDS_PER_DAY: whole(100),
  ALPHA_FRIENDS_PER_TESTER: whole(1_000),
  ALPHA_FRIENDS_TOTAL: whole(10_000),
  ALPHA_FRIENDS_OFF: idsOrCodes,
  PAID_DAILY_CAP_CREDITS: whole(50_000),
  DAILY_LIMIT_CREDITS: whole(50_000),
  PACK_HAIKU_DAYS: whole(365),
  PACK_ADS_OFF_DAYS: whole(365),
  REFERRAL_RUNS: whole(REFERRAL_RUNS_MAX),
  REWARD_ROLL_DAYS: whole(90),
  LITE_MONTH_CREDITS: whole(10_000),
  PROMO_COST_CAP_USD: usd(10_000),
  REFUND_SHARE: share,
  REFUND_FLOOR_CREDITS: whole(2_000),
  EMAIL_DAILY_CAP: whole(100),
};

/** The admin's {NAME: "value" | null} as changes to store, or a sentence saying what is wrong. */
export function parseSettingChanges(raw: unknown): Record<string, string | null> | string {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return 'send {"NAME": "value"}, or null to go back to the deployed value';
  const changes: Record<string, string | null> = {};
  for (const [k, v] of Object.entries(raw)) {
    const rule = SETTING_RULES[k];
    if (!rule) return `${k}: not a setting; the settings are ${Object.keys(SETTING_RULES).join(', ')}`;
    if (v === null) {
      changes[k] = null;
      continue;
    }
    const value = typeof v === 'number' ? String(v) : typeof v === 'string' ? v.trim() : '';
    const wrong = rule(value);
    if (wrong) return `${k}: ${wrong}`;
    changes[k] = value;
  }
  return Object.keys(changes).length > 0 ? changes : 'no settings given';
}

/**
 * What every deployed var reads after the overrides. A stored value that no longer passes its rule is ignored, except
 * an alpha end day that has since passed, which still ends the alpha rather than reviving the deployed day.
 */
export function applySettings(env: Env, values: SettingValues): Env {
  const out: Record<string, unknown> = { ...env };
  for (const [k, v] of Object.entries(values)) if (SETTING_RULES[k] && (!SETTING_RULES[k](v) || (k === 'ALPHA_ENDS' && /^\d{4}-\d{2}-\d{2}$/.test(v)))) out[k] = v;
  return out as unknown as Env;
}

/** How long one Worker instance reuses the settings it read, so a change reaches every request within this. */
export const SETTINGS_CACHE_MS = 30_000;
// Keyed by the store binding, so two deployments (or two tests) in one process never share settings.
const cache = new WeakMap<object, { at: number; values: SettingValues }>();

/** Forgets the cached settings, so the next request reads them again; the admin route calls it after a change. */
export function forgetSettings(env: Env): void {
  cache.delete(env.ADMIN);
}

/** The env with the run-time settings applied. If the store cannot be read, the last read, else the deployed values. */
export async function withSettings(env: Env, read: () => Promise<SettingValues | undefined>, now = Date.now()): Promise<Env> {
  let hit = cache.get(env.ADMIN);
  if (!hit || now - hit.at >= SETTINGS_CACHE_MS) {
    try {
      const values = await read();
      if (values) cache.set(env.ADMIN, (hit = { at: now, values }));
    } catch {
      // Unreachable store: keep serving on what was last known.
    }
  }
  return hit ? applySettings(env, hit.values) : env;
}
