/**
 * Selling credits through Paddle. The server makes each checkout's transaction itself, with the buyer's account in its
 * custom data, so a webhook can only credit the account that started the checkout and only with prices this server
 * lists. Which Paddle price is which pack, and how many credits it carries, lives in PADDLE_CATALOG, never in code.
 */

import { constantTimeEqual, hmacHex } from './auth.js';
import { creditsToNano, markupOf, type Purchase } from './billing.js';
import type { DurableObjectNamespace, Env } from './env.js';
import type { LedgerOp, LedgerReply } from './ledger.js';

/**
 * One thing for sale: a Paddle price id and the credits (cents of price) one unit carries; `plan` marks a subscription
 * (the monthly plan, or Lite by card with no credits) whose perks follow its billing period, and `maxQuantity` how
 * many units of a pack one checkout may buy (1 when unset).
 */
export interface CatalogItem {
  price: string;
  credits: number;
  plan?: boolean;
  maxQuantity?: number;
}

/** How old a webhook's signed time may be; Paddle signs at send time, and a retry is signed afresh. */
const SIGNATURE_TOLERANCE_S = 300;

function json(status: number, body: unknown): Response {
  return Response.json(body, { status });
}

async function ledger(ns: DurableObjectNamespace, accountId: string, op: LedgerOp): Promise<LedgerReply> {
  const stub = ns.get(ns.idFromName(accountId));
  const res = await stub.fetch(new Request('https://do/', { method: 'POST', body: JSON.stringify(op) }));
  return (await res.json()) as LedgerReply;
}

/**
 * Whether this server is wired to Paddle's sandbox, where no card is charged: the client token is a `test_` one and the
 * API base is the sandbox host (the default when unset). Both must say so, so one live setting never makes it true.
 */
export function paddleSandbox(env: Env): boolean {
  if (!(env.PADDLE_CLIENT_TOKEN ?? '').startsWith('test_')) return false;
  try {
    return new URL(env.PADDLE_API_BASE ?? 'https://sandbox-api.paddle.com').hostname === 'sandbox-api.paddle.com';
  } catch {
    return false;
  }
}

/** PADDLE_CATALOG, keyed by the name the app asks for (`pack`, `plan-25`, ...). Entries without a price id are left out. */
export function catalog(env: Env): Record<string, CatalogItem> {
  let raw: unknown;
  try {
    raw = JSON.parse(env.PADDLE_CATALOG ?? '{}');
  } catch {
    return {};
  }
  const out: Record<string, CatalogItem> = {};
  for (const [name, v] of Object.entries((raw ?? {}) as Record<string, unknown>)) {
    const item = v as Partial<CatalogItem> | null;
    // A plan may carry no credits (Lite by card: unlimited Haiku and ads off for its billing period); a pack must.
    const least = item?.plan === true ? 0 : 1;
    if (!item || typeof item.price !== 'string' || !item.price || !Number.isSafeInteger(item.credits) || (item.credits as number) < least) continue;
    const max = Number.isSafeInteger(item.maxQuantity) && (item.maxQuantity as number) > 1 && item.plan !== true ? (item.maxQuantity as number) : undefined;
    out[name] = { price: item.price, credits: item.credits as number, ...(item.plan === true ? { plan: true } : {}), ...(max ? { maxQuantity: max } : {}) };
  }
  return out;
}

/** Paddle-Signature is `ts=<seconds>;h1=<hex>`, the hex an HMAC-SHA-256 of `<ts>:<raw body>`; several h1 appear while a secret rotates. */
export async function verifyPaddleSignature(secret: string, header: string | null, rawBody: string, nowMs: number): Promise<boolean> {
  if (!secret || !header) return false;
  let ts = '';
  const sigs: string[] = [];
  for (const part of header.split(';')) {
    const [k, v] = part.split('=', 2);
    if (k === 'ts' && v) ts = v;
    if (k === 'h1' && v) sigs.push(v);
  }
  if (!/^\d+$/.test(ts) || sigs.length === 0) return false;
  if (Math.abs(nowMs / 1000 - Number(ts)) > SIGNATURE_TOLERANCE_S) return false;
  const expected = await hmacHex(secret, `${ts}:${rawBody}`);
  return sigs.some((s) => constantTimeEqual(s, expected));
}

async function paddleApi(env: Env, method: string, path: string, body?: unknown): Promise<{ status: number; data: Record<string, unknown> | null }> {
  const res = await fetch(`${env.PADDLE_API_BASE ?? 'https://sandbox-api.paddle.com'}${path}`, {
    method,
    headers: { authorization: `Bearer ${env.PADDLE_API_KEY ?? ''}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(15_000),
  });
  const parsed = (await res.json().catch(() => null)) as { data?: Record<string, unknown> } | null;
  return { status: res.status, data: res.ok ? (parsed?.data ?? null) : null };
}

/**
 * POST /v1/checkout {item, quantity?}: makes a Paddle transaction for a catalog item, tagged with the caller's account, and
 * answers the checkout page's address. While a monthly level runs, another level changes it instead; any other plan is
 * refused while one runs.
 */
export async function startCheckout(env: Env, accountId: string, raw: unknown, hasPlan: boolean, current?: { subId: string; level: number }): Promise<Response> {
  const body = (raw ?? {}) as { item?: unknown; quantity?: unknown };
  const items = catalog(env);
  const item = typeof body.item === 'string' && Object.hasOwn(items, body.item) ? items[body.item] : undefined;
  if (!item) return json(400, { error: 'unknown_item' });
  const quantity = body.quantity === undefined ? 1 : body.quantity;
  if (!Number.isSafeInteger(quantity) || (quantity as number) < 1 || (quantity as number) > (item.maxQuantity ?? 1)) return json(400, { error: 'bad_quantity' });
  if (!env.PADDLE_API_KEY || !env.CHECKOUT_URL) return json(503, { error: 'not_selling' });
  if (item.plan && hasPlan) return item.credits > 0 && current ? changeLevel(env, accountId, current, item) : json(409, { error: 'already_on_plan' });
  const r = await paddleApi(env, 'POST', '/transactions', {
    items: [{ price_id: item.price, quantity }],
    custom_data: { product: 'browser', allowance_account: accountId },
    checkout: { url: env.CHECKOUT_URL },
  });
  const url = (r.data?.checkout as { url?: unknown } | undefined)?.url;
  if (typeof url !== 'string') return json(502, { error: 'paddle', status: r.status });
  return json(200, { url });
}

/** GET /checkout: the page a checkout link opens. Paddle.js opens the transaction named in `_ptxn` by itself. */
export function checkoutPage(env: Env): Response {
  const token = env.PADDLE_CLIENT_TOKEN ?? '';
  if (!token) return json(404, { error: 'not_found' });
  const sandbox = token.startsWith('test_');
  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Tiamat Browser checkout</title>
<style>body{font:16px/1.5 system-ui,sans-serif;max-width:32rem;margin:3rem auto;padding:0 1rem;color:#222;background:#fff}
@media (prefers-color-scheme:dark){body{color:#eee;background:#151515}}</style></head>
<body><h1>Tiamat Browser</h1><p id="msg">Opening the checkout...</p>
<script src="https://cdn.paddle.com/paddle/v2/paddle.js"></script>
<script>
${sandbox ? "Paddle.Environment.set('sandbox');" : ''}
Paddle.Initialize({ token: ${JSON.stringify(token)}, eventCallback: function (e) {
  if (e && e.name === 'checkout.completed') document.getElementById('msg').textContent = 'Thank you. Your credits reach the browser in a minute; you can close this page.';
} });
</script></body></html>`;
  return new Response(html, {
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'content-security-policy':
        "default-src 'none'; script-src 'unsafe-inline' https://cdn.paddle.com; style-src 'unsafe-inline' https://cdn.paddle.com; frame-src https://*.paddle.com; connect-src https://*.paddle.com; img-src https: data:",
    },
  });
}

/**
 * Moves a running monthly plan to another level. Up is charged now for the rest of the period, and its webhook adds the
 * credits; down is charged nothing now, and the next renewal pays, and credits, the lower level. Answers {changed}.
 */
async function changeLevel(env: Env, accountId: string, current: { subId: string; level: number }, item: CatalogItem): Promise<Response> {
  if (item.credits === current.level) return json(409, { error: 'same_level' });
  const up = item.credits > current.level;
  const r = await paddleApi(env, 'PATCH', `/subscriptions/${encodeURIComponent(current.subId)}`, {
    items: [{ price_id: item.price, quantity: 1 }],
    proration_billing_mode: up ? 'prorated_immediately' : 'do_not_bill',
    on_payment_failure: 'prevent_change',
  });
  if (!r.data) return json(502, { error: 'change_failed', status: r.status });
  if (!up) await ledger(env.ACCOUNTS, accountId, { op: 'planLevel', subId: current.subId, level: item.credits });
  console.log(JSON.stringify({ ev: 'planChange', up, level: item.credits }));
  return json(200, { changed: up ? 'up' : 'down' });
}

interface PaddleTxn {
  id?: string;
  /** `subscription_update` marks the charge for moving a plan up mid-period. */
  origin?: string;
  status?: string;
  subscription_id?: string | null;
  custom_data?: { allowance_account?: unknown } | null;
  items?: { price?: { id?: string } | null; price_id?: string; quantity?: number }[];
  currency_code?: string;
  details?: { totals?: { subtotal?: string }; payout_totals?: { subtotal?: string; currency_code?: string } | null };
  billing_period?: { ends_at?: string } | null;
}

/** The account a transaction belongs to: its own custom data, else (a renewal Paddle made) its subscription's. */
async function accountOf(env: Env, txn: PaddleTxn): Promise<string | null> {
  const own = txn.custom_data?.allowance_account;
  if (typeof own === 'string' && own) return own;
  if (!txn.subscription_id) return null;
  const sub = await paddleApi(env, 'GET', `/subscriptions/${encodeURIComponent(txn.subscription_id)}`);
  const acct = (sub.data?.custom_data as { allowance_account?: unknown } | undefined)?.allowance_account;
  return typeof acct === 'string' && acct ? acct : null;
}

/** PACK_HAIKU_DAYS: the unlimited Haiku days each bought pack adds; unset or 0, none. */
const packHaikuDays = (env: Env) => Math.min(365, Math.max(0, Math.floor(Number(env.PACK_HAIKU_DAYS) || 0)));
/** PACK_ADS_OFF_DAYS: while a promotion runs, the ad-free days each bought pack adds; unset or 0, packs keep ads. */
const packAdsOffDays = (env: Env) => Math.min(365, Math.max(0, Math.floor(Number(env.PACK_ADS_OFF_DAYS) || 0)));

/**
 * What a transaction paid in US cents, the unit credits are counted in. A buyer may pay in their own currency, whose
 * smallest unit is worth more or less than a cent, so then the payout side (Paddle's conversion to USD) is read instead.
 */
function usdCents(txn: PaddleTxn): number {
  const cents = (v: string | undefined) => Number.parseInt(v ?? '0', 10) || 0;
  if (txn.currency_code === 'USD') return cents(txn.details?.totals?.subtotal);
  return txn.details?.payout_totals?.currency_code === 'USD' ? cents(txn.details.payout_totals.subtotal) : 0;
}

async function onTransactionCompleted(env: Env, txn: PaddleTxn): Promise<Response> {
  if (!txn.id) return json(400, { error: 'incomplete' });
  const accountId = await accountOf(env, txn);
  // Not ours: another product on the same Paddle account, or a checkout this server did not make.
  if (!accountId) return json(200, { ignored: true });
  const markup = markupOf(env.CREDIT_MARKUP);
  const byPrice = new Map(Object.values(catalog(env)).map((i) => [i.price, i]));
  let packCredits = 0;
  let packs = 0;
  let planCredits = 0;
  let plan: NonNullable<Purchase['plan']> | undefined;
  const paid = Number.parseInt(txn.details?.totals?.subtotal ?? '0', 10) || 0;
  for (const line of txn.items ?? []) {
    const item = byPrice.get(line.price?.id ?? line.price_id ?? '');
    if (!item) continue;
    if (item.plan) {
      const periodEnd = Date.parse(txn.billing_period?.ends_at ?? '');
      const level = item.credits > 0 ? { level: item.credits } : {};
      if (txn.subscription_id && txn.origin === 'subscription_update') {
        // The charge for moving up pays part of a period, so the ledger credits what it paid, not the level's full month.
        plan = { subId: txn.subscription_id, periodEnd: Number.isFinite(periodEnd) ? periodEnd : 0, ...level, upgrade: { paidCredits: usdCents(txn), markup } };
      } else if (txn.subscription_id && Number.isFinite(periodEnd)) {
        plan = { subId: txn.subscription_id, periodEnd, ...level };
        planCredits = item.credits;
      }
    } else {
      const n = Math.min(item.maxQuantity ?? 1, Math.max(1, line.quantity ?? 1));
      packCredits += item.credits * n;
      packs += n;
    }
  }
  if (packCredits === 0 && !plan) return json(200, { ignored: true });
  const r = await ledger(env.ACCOUNTS, accountId, {
    op: 'purchase',
    txnId: txn.id,
    packNano: creditsToNano(packCredits + planCredits, markup),
    total: paid,
    ...(plan ? { plan } : {}),
    ...(packs > 0 && packHaikuDays(env) > 0 ? { haikuMs: packs * packHaikuDays(env) * 86_400_000 } : {}),
    ...(packs > 0 && packAdsOffDays(env) > 0 ? { adsOffMs: packs * packAdsOffDays(env) * 86_400_000 } : {}),
    now: Date.now(),
  });
  console.log(JSON.stringify({ ev: 'purchase', txn: txn.id, credits: packCredits, plan: plan !== undefined, fresh: r.ok && r.credited }));
  return json(200, { ok: true });
}

interface PaddleSub {
  id?: string;
  status?: string;
  custom_data?: { allowance_account?: unknown } | null;
}

interface PaddleAdjustment {
  id?: string;
  action?: string;
  status?: string;
  transaction_id?: string;
  totals?: { subtotal?: string };
}

/** A refund or chargeback, once approved, takes back the transaction's credits in proportion to what was returned. */
async function onAdjustment(env: Env, adj: PaddleAdjustment): Promise<Response> {
  if (adj.status !== 'approved' || (adj.action !== 'refund' && adj.action !== 'chargeback') || !adj.id || !adj.transaction_id) return json(200, { ignored: true });
  const txn = await paddleApi(env, 'GET', `/transactions/${encodeURIComponent(adj.transaction_id)}`);
  if (!txn.data) return json(502, { error: 'paddle', status: txn.status });
  const t = txn.data as PaddleTxn;
  const accountId = await accountOf(env, t);
  if (!accountId) return json(200, { ignored: true });
  const total = Number.parseInt(t.details?.totals?.subtotal ?? '0', 10) || 0;
  const returned = Number.parseInt(adj.totals?.subtotal ?? '0', 10) || 0;
  const share = total > 0 ? returned / total : 1;
  await ledger(env.ACCOUNTS, accountId, { op: 'refund', txnId: adj.transaction_id, adjustmentId: adj.id, share });
  console.log(JSON.stringify({ ev: 'refund', txn: adj.transaction_id, share }));
  return json(200, { ok: true });
}

/**
 * POST /v1/paddle: Paddle's webhook. Answers 2xx for anything it does not act on, so Paddle stops retrying it, and
 * 401 for a bad signature. Every action is idempotent, since Paddle delivers at least once.
 */
export async function paddleWebhook(request: Request, body: Uint8Array<ArrayBuffer>, env: Env): Promise<Response> {
  const raw = new TextDecoder().decode(body);
  if (!(await verifyPaddleSignature(env.PADDLE_WEBHOOK_SECRET ?? '', request.headers.get('paddle-signature'), raw, Date.now()))) {
    return json(401, { error: 'bad_signature' });
  }
  let event: { event_type?: string; data?: unknown };
  try {
    event = JSON.parse(raw);
  } catch {
    return json(400, { error: 'not_json' });
  }
  const type = event.event_type ?? '';
  if (type === 'transaction.completed') return onTransactionCompleted(env, (event.data ?? {}) as PaddleTxn);
  if (type === 'adjustment.created' || type === 'adjustment.updated') return onAdjustment(env, (event.data ?? {}) as PaddleAdjustment);
  if (type.startsWith('subscription.')) {
    const sub = (event.data ?? {}) as PaddleSub;
    const acct = sub.custom_data?.allowance_account;
    if (typeof acct !== 'string' || !acct || !sub.id || !sub.status) return json(200, { ignored: true });
    await ledger(env.ACCOUNTS, acct, { op: 'planStatus', subId: sub.id, status: sub.status });
    return json(200, { ok: true });
  }
  return json(200, { ignored: true });
}
