/** The slice of the Workers runtime this server uses, typed here so it builds and tests without workers-types. */

export interface DurableObjectId {
  toString(): string;
}

export interface DurableObjectStub {
  fetch(request: Request): Promise<Response>;
}

export interface DurableObjectNamespace {
  idFromName(name: string): DurableObjectId;
  get(id: DurableObjectId): DurableObjectStub;
}

export interface DurableObjectStorage {
  get<T>(key: string): Promise<T | undefined>;
  put<T>(key: string, value: T): Promise<void>;
  delete(key: string): Promise<boolean>;
  list<T>(options: { prefix: string }): Promise<Map<string, T>>;
}

export interface DurableObjectState {
  storage: DurableObjectStorage;
}

export interface Env {
  ANTHROPIC_API_KEY: string;
  /** Signs session tokens; the sign-in routes mint them. */
  SESSION_SECRET: string;
  /** "on" lets funded runs and turns through; anything else is the kill switch. */
  FUNDED_TURNS: string;
  /** What all funded turns together may spend per UTC day, in dollars. */
  DAILY_CAP_USD: string;
  /** What one account may spend per UTC day, in dollars, however many adventures it has left. */
  ACCOUNT_DAILY_CAP_USD: string;
  /** Adventures a new account starts with. */
  WELCOME_ADVENTURES: string;
  /** Adventures a device gets before signing in, and what all guests together may spend per UTC day, in dollars. */
  GUEST_ADVENTURES?: string;
  GUEST_DAILY_CAP_USD?: string;
  /** Tests and staging only. */
  ANTHROPIC_BASE_URL?: string;
  /** Google OAuth desktop client; its "secret" is not secret for desktop apps but stays on the server anyway. */
  GOOGLE_CLIENT_ID: string;
  GOOGLE_CLIENT_SECRET: string;
  /** Sign in with Apple: the Services ID, team, key id and the .p8 key from the Apple developer portal. */
  APPLE_SERVICES_ID: string;
  APPLE_TEAM_ID: string;
  APPLE_KEY_ID: string;
  APPLE_PRIVATE_KEY: string;
  /** The Tiamat account server whose ID tokens sign in, spelled as its tokens' `iss`; unset, that sign-in is refused. */
  TIAMAT_ORIGIN?: string;
  /** The `aud` a Tiamat ID token must carry: the Browser's client id there. */
  TIAMAT_CLIENT_ID?: string;
  /** Emailed sign-in codes go through Resend; EMAIL_DAILY_CAP stays under its plan's daily quota. */
  RESEND_API_KEY: string;
  EMAIL_FROM: string;
  EMAIL_DAILY_CAP: string;
  /** Alpha invite codes, comma separated, each good for one account; unset, nobody can join the alpha. */
  ALPHA_INVITE_CODES?: string;
  /** How many signed-in accounts join the alpha with no code, first come first served; unset or 0, only codes let in. */
  ALPHA_OPEN_SEATS?: string;
  /** Cloudflare Turnstile secret. Set, POST /v1/profile and POST /v1/email/start need a passed widget token and open alpha seats go only to devices that passed; unset, neither check runs. */
  TURNSTILE_SECRET?: string;
  /** The UTC day the alpha ends (YYYY-MM-DD), from its first moment; unset, no alpha is running. */
  ALPHA_ENDS?: string;
  /** What one alpha account may spend per UTC day, in dollars; it replaces ACCOUNT_DAILY_CAP_USD during the alpha. */
  ALPHA_ACCOUNT_DAILY_CAP_USD?: string;
  /** Reads the outcome totals and failure reports (GET /v1/stats/*); unset, nothing can read them. */
  STATS_TOKEN?: string;
  /** Keys the hash that names an account in its usage rows; unset, no usage is recorded or read. */
  STATS_HASH_SECRET?: string;
  /**
   * The model free, guest and plan runs use, and its stuck-turn retry (a model id, or "none"). Unset, Haiku with a
   * Sonnet retry. Both are run-time settings (src/settings.ts); a run keeps the model it started on.
   */
  FREE_MODEL?: string;
  FREE_FALLBACK_MODEL?: string;
  /** Finished alpha runs that open the model choice (Sonnet, Opus) on an account's alpha runs; unset or 0, only a promo does. */
  ALPHA_STRONG_AFTER_RUNS?: string;
  /** The most the open promo codes may cost in model use if fully used, in dollars; unset or 0, no limit. */
  PROMO_COST_CAP_USD?: string;
  /** Makes and lists promo codes (POST and GET /v1/admin/promos); unset or under 16 characters, nobody can. */
  ADMIN_TOKEN?: string;
  /** Free adventures a signed-in account is topped back up to at each refill; unset or 0, no refill. */
  DAILY_REFILL_ADVENTURES?: string;
  /** UTC days from one refill to the next; unset or 0, every day. */
  REFILL_EVERY_DAYS?: string;
  /** Days of unlimited Haiku (the plan's, with PLAN_HAIKU_DAILY_USD) each bought credit pack adds; unset or 0, none. */
  PACK_HAIKU_DAYS?: string;
  /** An ads-off promotion on packs: the ad-free days each pack bought while it is set adds; unset or 0, packs keep ads. */
  PACK_ADS_OFF_DAYS?: string;
  /** Friends one alpha tester's invite code may let into the alpha per UTC day; unset, 10. The tester never sees it. */
  ALPHA_FRIENDS_PER_DAY?: string;
  /** Friends one alpha tester's invite code may let in, in all; unset, 50. */
  ALPHA_FRIENDS_PER_TESTER?: string;
  /** Friends all testers' invite codes may let in together; unset, 1000; 0 turns friend invites off. */
  ALPHA_FRIENDS_TOTAL?: string;
  /** Testers whose invite codes let no more friends in, by account id or by the code itself, comma separated; unset or "", nobody's. */
  ALPHA_FRIENDS_OFF?: string;
  /** Free adventures an invite gives each side once the friend finishes its first adventures; unset or 0, invites are off. */
  REFERRAL_RUNS?: string;
  /** Days between rolls of the reward ad's die, for 1-6 free adventures; unset or 0, the reward ad is off. */
  REWARD_ROLL_DAYS?: string;
  /** A month of Lite (unlimited Haiku) bought from credits, in credits; unset or 0, Lite is not sold for credits. */
  LITE_MONTH_CREDITS?: string;
  /** Price over model cost: a credit is one cent of price, so a $10 pack buys $10 / CREDIT_MARKUP of model use. Unset, 3. */
  CREDIT_MARKUP?: string;
  /** What paid turns may spend in one UTC day per account, in credits, so a stolen session cannot drain a balance at once. */
  PAID_DAILY_CAP_CREDITS?: string;
  /** The limit on what credits may spend in one UTC day for someone who chose no limit of their own, in credits. Unset, 300. */
  DAILY_LIMIT_CREDITS?: string;
  /** "on": every run on Haiku with no stronger retry, credits pay for nothing and nothing is sold except to TEST_BUYERS. Unset, off. */
  HAIKU_ONLY?: string;
  /** Account ids, comma separated, that may buy while HAIKU_ONLY is on, and only against Paddle's sandbox. A run-time setting. */
  TEST_BUYERS?: string;
  /** A monthly plan's fair-use cap on its Haiku runs, in dollars of model cost per UTC day. */
  PLAN_HAIKU_DAILY_USD?: string;
  /** Unfinished paid runs are given back up to this share of the month's paid spending, but at least REFUND_FLOOR_CREDITS. */
  REFUND_SHARE?: string;
  REFUND_FLOOR_CREDITS?: string;
  /**
   * What is for sale, as JSON: {"pack": {"price": "pri_...", "credits": 2500, "maxQuantity": 4}, "plan-25":
   * {"price": "pri_...", "credits": 2500, "plan": true}}. Credits are cents of price, per unit. An entry with no price id is not sold.
   */
  PADDLE_CATALOG?: string;
  /** Paddle's API (sandbox or live), a key that can create transactions and read and update subscriptions, and the webhook's secret. */
  PADDLE_API_BASE?: string;
  PADDLE_API_KEY?: string;
  PADDLE_WEBHOOK_SECRET?: string;
  /** Paddle.js's client-side token for the checkout page; `test_...` is the sandbox. Unset, the page is not served. */
  PADDLE_CLIENT_TOKEN?: string;
  /** This server's GET /checkout address, given to Paddle as each transaction's checkout page. */
  CHECKOUT_URL?: string;
  /** Tests only. */
  GOOGLE_TOKEN_URL?: string;
  APPLE_AUTH_URL?: string;
  APPLE_TOKEN_URL?: string;
  RESEND_URL?: string;
  TURNSTILE_URL?: string;
  ACCOUNTS: DurableObjectNamespace;
  BUDGET: DurableObjectNamespace;
  DEVICES: DurableObjectNamespace;
  PENDING: DurableObjectNamespace;
  STATS: DurableObjectNamespace;
  REPORTS: DurableObjectNamespace;
  INVITES: DurableObjectNamespace;
  ADMIN: DurableObjectNamespace;
  /**
   * The Tiamat account server's AccountEvents objects, named by Tiamat account id: a credit change is published to
   * the account's listening apps there (account-events.ts). Unbound, nothing is published.
   */
  ACCOUNT_EVENTS?: DurableObjectNamespace;
}
