# Allowance server

Runs Assistant adventures on Tiamat Browser's Anthropic key for people with no key of their own: a few as a guest, and
more once they sign in to their Tiamat account. Builds from before that sign in with Apple, Google or an emailed code,
which keep working. The design and its reasons are in plan issue #90.

Nothing here is deployed by the code: the steps below need an owner's accounts.

## One-time setup

1. **Anthropic key.** In the Anthropic Console, make a workspace for this server, set its monthly spend limit (the hard
   backstop behind `DAILY_CAP_USD`), and create an API key in that workspace.
2. **Google sign-in.** In Google Cloud console, create a project, set up the OAuth consent screen (external, scope
   `openid` only), then Credentials > Create credentials > OAuth client ID, type **Desktop app**. Note the client ID and
   client secret.
3. **Apple sign-in.** In the Apple developer portal (Certificates, Identifiers & Profiles): register an App ID with
   Sign in with Apple enabled, then a **Services ID** with Sign in with Apple enabled and grouped under that App ID.
   Under Keys, create a key with Sign in with Apple, download its `.p8` file (Apple offers it once), and note the key
   ID and your team ID. The Services ID's return URL is set in step 5, once the server has a URL.
4. **Email codes.** Make a [Resend](https://resend.com) account, add and verify a domain you own (it sends from that
   domain), and create an API key with sending access. The free plan sends 100 emails a day and 3,000 a month;
   `EMAIL_DAILY_CAP` stops at 90 so a busy day fails politely.
5. **Cloudflare.** Make an account and subscribe to Workers Paid (Durable Objects need it). Then, from this folder:

   ```bash
   npx wrangler login
   npx wrangler secret put ANTHROPIC_API_KEY      # the key from step 1
   npx wrangler secret put SESSION_SECRET         # any long random string, e.g. `openssl rand -base64 48`
   npx wrangler secret put GOOGLE_CLIENT_SECRET   # from step 2
   npx wrangler secret put APPLE_PRIVATE_KEY      # paste the whole .p8 file from step 3
   npx wrangler secret put RESEND_API_KEY         # from step 4
   ```

   In `wrangler.toml`, fill in `GOOGLE_CLIENT_ID`, `APPLE_SERVICES_ID`, `APPLE_TEAM_ID`, `APPLE_KEY_ID`, and
   `EMAIL_FROM` (an address on the domain from step 4), then `npx wrangler deploy`. The Worker is named `tiamat-allowance` and answers at
   `https://allowance.trytiamat.com`, the custom domain `wrangler.toml` routes to it.
   Back in the Apple portal, configure the Services ID's Sign in with Apple: add the server's host under domains and
   `https://<host>/v1/apple/callback` as the return URL.
6. **The app.** Run it with `SB_ALLOWANCE_URL` (the URL from step 5) and `SB_GOOGLE_CLIENT_ID` set. Without the
   URL, Settings shows nothing about free adventures; without the client ID, it offers only Apple and email. To leave
   out a sign-in the server is not set up for, set `SB_ALLOWANCE_PROVIDERS`, e.g. `google,email`. A release build
   (`npm run dist:release`) bakes these into the installed app and refuses to build without the URL, or without the
   client ID while Google is offered. CI reads them from the repository's Actions variables of the same names
   (Settings, Secrets and variables, Actions, Variables).

## Retired profile storage

Settings and spaces sync through the Tiamat account, not through this server. The server keeps no profile routes,
no link codes and no key copies, and its `ProfileStore`, `LinkStore` and `BackupIndex` Durable Object classes only
refuse calls (`src/retired.ts`). They stay exported because deleting a deployed class deletes its data, which is a
separate decision made with a `deleted_classes` migration. The `ESCROW_SECRET` and `B2_*` secrets are no longer read.

## Turning it on and off

`FUNDED_TURNS` in `wrangler.toml` is the kill switch: anything but `"on"` refuses every run and turn. Change it and run
`npx wrangler deploy` again. `DAILY_CAP_USD` caps what all accounts together spend per UTC day,
`ACCOUNT_DAILY_CAP_USD` what one account spends, and `WELCOME_ADVENTURES` what a new account starts with (only the
first two accounts on a device get it). `GUEST_ADVENTURES` is what a device gets before signing in, and
`GUEST_DAILY_CAP_USD` the share of the day's cap that all guests together may spend.

A turn reserves its worst case on the account and on the day's pool before Anthropic is called, and settles to the
billed usage after. When that usage cannot be read (the call timed out, the connection dropped, the reply was not JSON
or carried no `usage`), the whole reservation is charged, since Anthropic may have billed it; an error Anthropic
answered itself costs nothing. A reservation the day's pool refuses, or that the pool cannot be asked for, is freed on
the account at once, and a reservation an account is still holding when the UTC day turns is dropped with it, since its
run expired long before.

Changing `SESSION_SECRET` signs everyone out.

## The alpha

An invited tester joins with `POST /v1/alpha {"code": "..."}`, signed in (a guest is sent to sign in first). Until the
start of the UTC day in `ALPHA_ENDS`, that account's free runs spend no adventures, and its turns are held to
`ALPHA_ACCOUNT_DAILY_CAP_USD` a day instead of `ACCOUNT_DAILY_CAP_USD`; `DAILY_CAP_USD` and the Console limit still cap
everyone together, so raise `DAILY_CAP_USD` for the alpha too. After that day the account counts adventures again.
`GET /v1/account` and `POST /v1/runs` say `alpha: true` while it applies.

Codes go in a secret, comma separated, each good for one account: `npx wrangler secret put ALPHA_INVITE_CODES`. An
entry is either the code itself or `sha256:<hex>` of it (`printf '%s' 'the-code' | sha256sum`), so the secret can hold
hashes only; a sent code is hashed and compared in constant time. Adding codes later means putting the whole list
again. Leave `ALPHA_ENDS` empty to run no alpha.

Without a code: the first `ALPHA_OPEN_SEATS` signed-in accounts (100 in `wrangler.toml`) join on their own, the first
time they ask `GET /v1/account` or start a run during the alpha, one seat per account, kept in the `INVITES` object.
With the `TURNSTILE_SECRET` secret set (`npx wrangler secret put TURNSTILE_SECRET`, the secret key of a Cloudflare
Turnstile widget), `POST /v1/profile` and `POST /v1/email/start` need a `turnstileToken` in the body that Cloudflare's
siteverify passes (400 without one, 403 when refused, 503 when Cloudflare is unreachable), and an open seat goes only
to a device that passed it. Unset, neither check runs, and a `turnstileToken` in the body is accepted and ignored, so
an app that already sends one keeps working while the secret is still unset. Per-address limits count an IPv6 address by its /64.
Guests take no seat. Codes keep working once the seats are full; set `ALPHA_OPEN_SEATS = "0"` to go back to codes only.

A wrong code and a code someone else already used both answer `403 bad_invite`, so a guesser cannot tell them apart,
and after 5 such answers in a UTC day the account gets `429 too_many_invite_tries` until the next day.

Every free run and the cost of its turns are added to that day's usage rows, one per account, with `alpha: true` on
alpha accounts. A row is named by an HMAC-SHA-256 of the account id under `STATS_HASH_SECRET`
(`npx wrangler secret put STATS_HASH_SECRET`, any long random string), so a reader of the rows cannot match one to an
account id; with the secret unset, no usage is recorded and `GET /v1/stats/usage` answers `503 stats_hash_secret_unset`.
The rows show how much one person really uses:

```bash
curl -H "Authorization: Bearer $STATS_TOKEN" https://<host>/v1/stats/usage?day=2026-11-20
```

## Abuse limits on sign-in

An emailed code works for 10 minutes, once, on the device that asked for it, and dies after 5 wrong guesses. One
address gets a code at most once a minute and 5 times a day; one device asks for at most 10 a day, across addresses;
one internet address has at most 5 sent a day, across devices and addresses (`429 too_many_emails_from_ip`, counted
under the same keyed hash of the address the guest limit uses). Common throwaway-inbox domains are refused
(`src/disposable.ts`). Whatever the sign-in, only the first two accounts on a device get the welcome adventures.

An address names one account however it is spelled: it is lower-cased, a `+tag` is dropped from the local part, and
on `gmail.com` (or `googlemail.com`, which becomes `gmail.com`) dots in the local part are dropped too. The code is
still sent to the address as typed.

## Signing in with the Tiamat account

`POST /v1/session {"provider": "tiamat", "idToken", "challenge", "deviceKey"}` signs in with the ID token the Tiamat
account server issued the Browser. The token must be RS256, signed by a key in `TIAMAT_ORIGIN/.well-known/jwks.json`,
with `iss` equal to `TIAMAT_ORIGIN`, `aud` equal to `TIAMAT_CLIENT_ID`, unexpired, and its `nonce` equal to
base64url(sha256("tiamat-allowance\n" + deviceKey + "\n" + challenge)). The challenge is spent on the device's registry,
so a token answers one sign-in from one device. The account id is the hash of `tiamat:<sub>`.

While `TIAMAT_ORIGIN` or `TIAMAT_CLIENT_ID` is unset, or the key set cannot be read (the account server answers 404
there until its `ID_TOKEN_KEY` is set), the answer is `503 tiamat_unavailable`, and the Browser keeps whatever session
it held. A held session links as for the other providers (see Guests): the Tiamat id becomes an alias of the held
profile, so nothing is copied and Paddle's `allowance_account` keeps naming the same ledger. The answer carries
`linked: false` when the Tiamat account already had a ledger of its own, which the held profile then stays beside.

The Browser asks before it sends a held session that is signed in (not a guest's), so on a shared computer one
person's credits do not pass to the next person's Tiamat account unasked.

### Telling the Browser its credits changed

The token's `sub` is the Tiamat account id, and the sign-in stores it on the profile that holds the balance. When that
balance changes (a paid turn settling, a pack, a promo, a refund, a Lite month), the ledger POSTs `/publish/credits` to
the account server's `AccountEvents` object for that id, through the `ACCOUNT_EVENTS` binding in `wrangler.toml`
(`script_name = "tiamat-account"`), and the Browser reads its credits again at once. A turn's reservation does not
publish; its settling does. A profile with no Tiamat id publishes nothing, and a publish that fails or takes over three
seconds is logged and dropped: the credit change stands, and the Browser still reads again every two minutes. Deploy
`tiamat-account` with its event channel first: the binding names a class in that Worker.

## Guests

`POST /v1/profile`, signed by the device key, gives a device that has not signed in a guest profile with
`GUEST_ADVENTURES`. Each device key gets one profile, and asking again returns the same one; each internet address
starts at most 3 new guest profiles per UTC day, counted under a keyed hash of the address. When a guest runs out, or
guests have spent their share of the day, the server answers `402 sign_in_required` and the app asks the person to
sign in. Signing in while holding a guest session keeps that profile: the welcome adventures (first two accounts on a
device, as above) are added to what the guest had left. An account that already exists signs in to its own profile
instead. Once a guest profile has signed in, `POST /v1/profile` no longer opens it.

## Bought tokens and the model choice

Free and guest runs always use Haiku 5.5 at low effort, whatever `POST /v1/runs` asks for. They have no stronger retry
(`FREE_FALLBACK_MODEL = "none"`; set it to `claude-sonnet-5-5` to give back one Sonnet retry after a stuck turn, paid
from the free pool). An account with bought tokens left (`paidNano` on its ledger) gets the `model` and `effort`
the run names (from the app's own lists in `act/models.ts`; anything else is a 400). Its turns are billed to those
tokens instead of a free adventure, are refused with `paid_tokens_used` when the tokens left cannot cover a turn's worst
case, and do not draw on the free daily pool or the per-account daily cap. `GET /v1/account` and `POST /v1/runs` say
`paid`, which is what shows the choice in the app's Settings.

A paid run that names no model runs on Sonnet 5.5. A stuck turn on a paid run retries once on the next model up:
Haiku to Sonnet, Sonnet to Opus; Opus has none.

**Finish with Sonnet.** Under the newest stuck run, the app offers to finish it on Sonnet from where it stopped. That
starts a new run with `"rescue": true`, which always runs Sonnet 5.5 from credits (bonus credits first) and uses no
adventure. An account with no credits is refused with `paid_tokens_used` and nothing is spent; the app then says
credits are needed instead of showing the button. A step costs about 3 to 9 credits at 3x, by page size, and
the run is held to Sonnet's run spend limit.

## Selling credits

A credit is one cent of price. The ledger keeps bought value as model cost, so crediting a purchase divides by
`CREDIT_MARKUP` (3: a $25 pack buys $8.33 of model use) and every balance the app shows multiplies back. What is for
sale is `PADDLE_CATALOG` in `wrangler.toml`: one credit pack bought 1 to `maxQuantity` at a time, the monthly
plan's levels (`plan-10` to `plan-200`), and Lite by card. Changing a price or the credits it carries is a change there and a deploy, never an app update.

- **Buying.** `POST /v1/checkout {"item": "pack", "quantity": 2}` (signed in; a guest gets `402 sign_in_required`)
  makes a Paddle transaction tagged with the account in `custom_data.allowance_account`, and answers the address of
  this server's `GET /checkout` page, where Paddle.js opens it. The app opens that in the system browser.
- **Crediting.** Paddle calls `POST /v1/paddle`. A signed `transaction.completed` for a catalog price credits the
  tagged account once per transaction id, however often Paddle redelivers. A renewal carries the account in its
  subscription's custom data, which the server reads from Paddle. An approved refund or chargeback
  (`adjustment.*`) takes back the refunded share of that transaction's credits; spent credits stay spent.
- **No credit expires.** Bought credits (packs and each plan payment), bonus credits and promotional ones stay until
  spent, even after a plan ends.
- **Bonus credits.** Promo codes can give free bonus credits (`bonusCredits`). They sit on their own ledger line, are
  spent before bought ones, come back to their own line when a failed run is given back, and are shown in the app as
  free with no cash value, so a cash-out request (California, balances under $15) covers only bought credits.
- **The monthly plan.** Each paid plan transaction (first or renewal) adds the plan's credits to the bought balance,
  where they pile up like a pack's. A plan member's Haiku runs use no adventure and no credits, skip the free daily pool, and are held to
  `PLAN_HAIKU_DAILY_USD` of model cost a day. A `subscription.*` event with status `canceled` or `paused` ends the
  perks at once; a missed renewal keeps them for three days while Paddle retries the card.
- **Plan levels.** The monthly plan is sold at several levels, one catalog plan entry each, whose credits are the
  level's price in cents ($25 a month pays 2,500 credits a month); the perks are the same at every level. While a level
  runs, `POST /v1/checkout` with another level changes the subscription (`PATCH /subscriptions/{id}`) and answers
  `{changed: "up" | "down"}` with no checkout. Up is `prorated_immediately`, charged to the saved card at once and
  refused without a change if the card declines (`502 change_failed`); its `transaction.completed` (origin
  `subscription_update`) credits what it paid in US cents (Paddle's USD payout when the buyer paid in another currency), never more than
  the step between the levels; refunding it takes those credits back but leaves the paid month running. Down is `do_not_bill`:
  nothing is charged or credited now, and the next renewal pays and credits the lower level. The API key needs
  subscription write for this.
- **Lite by card.** `lite-quarter` and `lite-year` are plan entries with `"credits": 0`: a subscription billed every 3
  months or every year that gives the plan's Haiku runs and keeps ads off for each paid period, with no credits. One
  plan runs at a time, so a person on any plan is refused another (`409 already_on_plan`). Only a plan entry may carry
  no credits; a pack with none is left out of the catalog.
- **Limits.** Paid turns stop at `PAID_DAILY_CAP_CREDITS` a day per account (`403 paid_daily_cap`), so a stolen
  session cannot drain a balance in one go.
- **Own daily limit.** Each person also has a daily limit of their own, checked before that ceiling (`403 daily_limit`):
  `DAILY_LIMIT_CREDITS` (300, $3) until they choose another with `POST /v1/daily-limit {"credits"}`, where 0 means
  none. Balances answer `dailyLimitCredits` and `spentTodayCredits`, so the app can show both. Days are UTC.
- **Unfinished runs.** When a run ends the app sends `POST /v1/runs/end {"runId", "finished"}`. A paid run that did
  not finish, and whose last action the server saw was not `done`, gets its cost back, up to `REFUND_SHARE` of the
  month's paid spending or `REFUND_FLOOR_CREDITS`, whichever is more. A second end of the same run gives nothing.
- **Free refill.** A signed-in account is topped back up to `DAILY_REFILL_ADVENTURES` once every `REFILL_EVERY_DAYS`
  UTC days (every day when unset), on top of its welcome adventures. Guests and accounts made without a welcome (the third on a device) get none.

`GET /v1/account` also answers `sells`, the catalog names on sale now, so the app shows only buttons that work, and
`planLevels`, the priced plan levels cheapest first as `{item, credits}`.
`GET /v1/account` and `POST /v1/runs` answer `credits` (bonus ones included), `bonusCredits`, with a plan `plan:
{renews, level?, canceled?}` (`level`: the running level's credits a month, absent on Lite by card), and with pack Haiku time `haikuUntil`; a plan or pack Haiku run says `onPlan: true`.

To turn it on, in the Paddle dashboard (sandbox first):

1. Under Catalog, on the Tiamat Browser product, make the pack's one-time price and the plan's monthly price, and put
   their `pri_...` ids in `PADDLE_CATALOG`.
2. Under Developer tools, Notifications, add a destination `https://allowance.trytiamat.com/v1/paddle` for
   `transaction.completed`, `subscription.updated`, `subscription.canceled`, `subscription.paused`,
   `subscription.resumed`, `adjustment.created` and `adjustment.updated`. The account server keeps its own destination; Paddle sends to both.
3. Under Authentication, make an API key that can write transactions and read transactions and subscriptions, and a
   client-side token. Under Checkout settings, approve the domain `allowance.trytiamat.com`.
4. Put the three secrets and deploy:

   ```bash
   npx wrangler secret put PADDLE_API_KEY && npx wrangler secret put PADDLE_WEBHOOK_SECRET && npx wrangler secret put PADDLE_CLIENT_TOKEN && npx wrangler deploy
   ```

Going live means a live key, token and webhook secret, live price ids, and `PADDLE_API_BASE =
"https://api.paddle.com"`.

## Unlimited Haiku with packs

Each credit pack bought adds `PACK_HAIKU_DAYS` days (90 in `wrangler.toml`) of unlimited Haiku, stacking on any time
already held, so 4 packs add a year. Inside that time a run on the free model works as the plan's does: no adventure,
no credits, not drawn from the shared pool, held to `PLAN_HAIKU_DAILY_USD` a day. Picking Sonnet or Opus still spends
credits. A refund takes back the same share of the time it added. `GET /v1/account` answers `haikuUntil`, and
Settings says until when. Set it to 0 to stop adding time to new purchases; time already bought stays.

Packs keep ads. Lite keeps them off until the end of the Haiku time its month joined, and the monthly plan while it
is live. An ads-off promotion on packs is a live setting: while `PACK_ADS_OFF_DAYS` is above 0, each pack bought adds
that many ad-free days (stacking, taken back in proportion to a refund), which stay after the promotion ends.
`GET /v1/account` answers `adsOffUntil`, which the app adds to the Tiamat account's no-ads year.

## The status board's summary

`src/entry.ts` is the deployed module: the server plus `StatusFeed`, a named entrypoint whose `summary()` the status
watcher (`tiamat-status`, in the tiamat-account repository) calls through a service binding. A named entrypoint has no
public address and takes no token; only a Worker in the same Cloudflare account that binds to it can call it. It
answers totals only (`src/feed.ts`): today's pool (spent, held, the guests' part, how many turns the cap turned away
and when the first was), whether usage is being recorded, the alpha's places (open seats taken, codes claimed, friends let in and the most by one tester), and for today and yesterday the
accounts with use, how many are in the alpha, how many had no funded use in the 7 days before, runs, cost, and what the heaviest
one and five accounts spent. No account id or usage row name leaves the server.

## Invites

Off until the live setting `REFERRAL_RUNS` is above 0, meant to be turned on once the alpha's open places are
taken. Then `GET /v1/account` answers `referral` for a signed-in account: its invite code (`TB-XXXX-XXXX`, made on the
first ask and held in the admin store by hash), the free adventures each side gets, the 3 adventures needed, and the rewards earned this
year of the cap of 12. A friend enters the code in `POST /v1/codes`; it is taken only from an account made in the
last 14 days, once per account, never from the inviter itself. When the friend's third adventure ends in `done`,
the friend's ledger adds the free adventures to its own and the worker gives the inviter the same, once per friend, up to 12
in any 365 days. While the setting is 0 the friend's count waits and nothing is paid.

### Alpha friend invites

While the alpha runs, `GET /v1/account` answers `alphaInvite` for an alpha account: its invite code (the same code as
`referral`, made on the first ask) and `alphaEnds`. Someone not in the alpha who enters that code in `POST /v1/codes`
joins the alpha (`200 {alpha: true}`). While `REFERRAL_RUNS` is above 0 the same entry also records the referral, and
the answer carries `referral` too; a friend the limits turn away still gets the referral. A code from an account
outside the alpha lets nobody in. Friends get codes of their own, so friends of friends join too, bounded by the total.

Each tester's code lets in at most `ALPHA_FRIENDS_PER_DAY` friends a UTC day (10 when unset) and
`ALPHA_FRIENDS_PER_TESTER` in all (50), and all codes together `ALPHA_FRIENDS_TOTAL` (1000; 0 turns friend invites
off). The limits are never sent, so the app shows none: a code resting for the day answers `429 invite_resting`, a
full one `403 invite_closed`. `ALPHA_FRIENDS_OFF` takes invite codes (`TB-XXXX-XXXX`, as seen where it was passed
around, in any case) or account ids; a code it names lets nobody in, its tester keeps the alpha, and while
`REFERRAL_RUNS` is 0 it is answered like an unknown code (with referrals on it still records the referral). A friend already let in who sends the code again takes no second place. A tester entering its own code gets
`409 own_code`. The status feed counts the friends let in and the most let in by one tester.

## Reward ad

The app shows the reward ad once a signed-in free account has seen 100 ads on that device (house ads included, a
background counting twice). `GET /v1/account` answers `rewardRollAt`, when the account may roll next, while
`REWARD_ROLL_DAYS` is above 0. `POST /v1/reward-roll` rolls a die on the server and adds 1 to 6 free adventures,
once every `REWARD_ROLL_DAYS`; it answers `rolled`, `adventuresLeft` and the next `rewardRollAt`. A guest is refused
(`sign_in_required`), an account whose ads are off gets `ads_off`, and a second roll too soon gets `roll_not_yet`.
The server cannot see how many ads were shown, so the 30-day limit is what bounds a client that lies: at most 6
adventures a month. Reward runs draw on `DAILY_CAP_USD` like every free run. Every roll wins and none is sold.

## Lite from credits

A signed-in account can buy a month (30 days) of the same unlimited Haiku from its bought credits, with no checkout
and so no Paddle fee: `POST /v1/lite {"buy": true}` takes `LITE_MONTH_CREDITS` (400, $4, in `wrangler.toml`) and
stacks the month on any Haiku time held. Only bought credits pay: bonus credits from promos never do, and an account
without enough bought credits gets `paid_tokens_used` with nothing taken. `{"autoRenew": true}` turns monthly renewal
on and `false` off; it is off until the person turns it on. With it on, the first run or balance check after the Haiku
time ends buys the next month, if bought credits cover it; time from packs is used up first. `GET /v1/account`
answers `liteMonthCredits` and `liteAutoRenew`, and Settings shows the price, a Buy a month button and the renewal
switch. Set `LITE_MONTH_CREDITS` to 0 to stop selling it; months already bought stay.

## Changing things without a deploy

Some settings, promo codes and the alpha's model choice change at run time, through two admin routes that take
`Authorization: Bearer <ADMIN_TOKEN>`. Put the token once (any random string of 16 characters or more; with it unset
or shorter, nobody can use the routes), and keep a copy on your own computer:

```bash
cd ~/git/tiamat-assistant/server/allowance && openssl rand -hex 24 | tee ~/.tiamat-admin-token | npx wrangler secret put ADMIN_TOKEN
```

### Settings

`POST /v1/admin/settings` overrides the deployed var of the same name; `null` puts one back. Each value is checked
against a hard limit, and a request with any bad value changes nothing. A change reaches every request within 30
seconds and applies to runs that start after it; a run already going keeps its model. `GET /v1/admin/settings` shows
every setting's value now, the overrides, and the last 100 changes with their times.

The Accepts column gives the most a setting can be set to, never what it is set to now: `wrangler.toml` holds the
deployed values and `GET /v1/admin/settings` the live ones.

| Setting | Accepts |
| --- | --- |
| `FUNDED_TURNS` | `on` or `off`: the kill switch for all Assistant use on the server |
| `HAIKU_ONLY` | `on` or `off`: `on` runs everything on Haiku with no Sonnet retry, refuses Finish with Sonnet (`403 haiku_only`), sells nothing except to `TEST_BUYERS` (`403 not_selling`), and answers `paid: false` and `haikuOnly: true` so the app offers no model choice or purchase (a `TEST_BUYERS` account is still shown `sells`) |
| `TEST_BUYERS` | Account ids, comma separated (at most 20; `""` for nobody), that may still buy while `HAIKU_ONLY` is `on`: checkout, Lite from credits and the plan levels answer them, and their account answer carries `sells`. It acts only when `PADDLE_CLIENT_TOKEN` starts `test_` and `PADDLE_API_BASE` is Paddle's sandbox (the default); with live keys it changes nothing. Their runs stay on Haiku |
| `FREE_MODEL`, `FREE_FALLBACK_MODEL` | a priced model id; the retry also takes `none` |
| `DAILY_CAP_USD` | the shared daily pool, up to $200 |
| `ACCOUNT_DAILY_CAP_USD`, `ALPHA_ACCOUNT_DAILY_CAP_USD`, `PLAN_HAIKU_DAILY_USD` | per-account daily caps, up to $5, $10 and $2 |
| `GUEST_DAILY_CAP_USD` | the share of the daily pool that all guests together may spend, up to $50 |
| `DAILY_REFILL_ADVENTURES`, `WELCOME_ADVENTURES`, `GUEST_ADVENTURES` | up to 20, 200 and 20 |
| `REFILL_EVERY_DAYS` | days between free refills, up to 31 |
| `ALPHA_ENDS` | a day from today to a year out, or `""` to end the alpha now |
| `ALPHA_OPEN_SEATS`, `ALPHA_STRONG_AFTER_RUNS` | up to 10,000 |
| `PAID_DAILY_CAP_CREDITS`, `REFUND_SHARE`, `REFUND_FLOOR_CREDITS` | up to 50,000 credits, a share from 0 to 1, up to 2,000 credits |
| `DAILY_LIMIT_CREDITS` | the own daily limit of someone who chose none, up to 50,000 credits; 0 means none |
| `PACK_HAIKU_DAYS` | days of unlimited Haiku each bought pack adds, up to 365 |
| `PACK_ADS_OFF_DAYS` | an ads-off promotion on packs: ad-free days each pack bought adds, up to 365; 0 ends it |
| `REWARD_ROLL_DAYS` | the reward ad: days between rolls of its die for 1-6 free adventures, up to 90; 0 turns it off |
| `ALPHA_FRIENDS_PER_DAY`, `ALPHA_FRIENDS_PER_TESTER`, `ALPHA_FRIENDS_TOTAL` | friends one tester's code lets into the alpha a day (up to 100) and in all (up to 1,000), and all codes together (up to 10,000; 0 turns friend invites off) |
| `ALPHA_FRIENDS_OFF` | invite codes or account ids, comma separated (at most 20; `""` for none), whose codes let nobody into the alpha |
| `REFERRAL_RUNS` | invites: free adventures the inviter and the friend each get once the friend finishes 3 adventures, up to 500; 0 turns invites off |
| `LITE_MONTH_CREDITS` | what a Lite month costs in bought credits, up to 10,000; 0 stops selling it |
| `PROMO_COST_CAP_USD` | the most open promo codes may cost if fully used, up to $10,000 |
| `EMAIL_DAILY_CAP` | sign-in emails a day, up to 100 |

Prices, `CREDIT_MARKUP`, the Paddle catalog, secrets and addresses stay deploy-only. A Sonnet free model costs about
ten times Haiku per run, so the same caps pay for about a tenth as many runs.

```bash
curl -sS -X POST https://allowance.trytiamat.com/v1/admin/settings -H "Authorization: Bearer $(cat ~/.tiamat-admin-token)" -d '{"FREE_MODEL": "claude-sonnet-5-5"}'
```

### Promo codes

`POST /v1/admin/promos` makes a code from `{code, adventures?, bonusCredits?, dailyCapUsd?, capUntil?, alphaModels?,
redeemBy, maxUses}`: 4 to 32 letters, digits or dashes; up to 1,000 adventures; up to 10,000 bonus credits; a daily
cap on free runs up to $20, through the UTC day `capUntil`; `alphaModels: true` opens the model choice on alpha runs.
It works through the UTC day `redeemBy`, for `maxUses` accounts, once per account.

**Guardrail.** Promotional credits never expire, so their cost must stay easy to absorb. Each code's worst case is
what it costs in model use if every use is taken and spent in full (adventures at the free model's run limit, bonus
credits at their model cost, a raised cap used every day). A new code is refused (`409 over_promo_cost_cap`) when it
would take the open codes' total past `PROMO_COST_CAP_USD`; keep that under about a month of credit profit and check
it monthly. `GET /v1/admin/promos` lists codes, their uses and worst cases, and `openWorstCaseUsd`. Welcome and refill
adventures are not counted here: they run through the shared daily pool, which `DAILY_CAP_USD` already holds.

People type a code into the same field as an alpha invite, which sends `POST /v1/codes {code}`, signed in: an invite
joins the alpha while it runs, anything else is tried as a promo. Wrong codes share the invite's 5 tries a day.

```bash
curl -sS -X POST https://allowance.trytiamat.com/v1/admin/promos -H "Authorization: Bearer $(cat ~/.tiamat-admin-token)" -d '{"code": "LAUNCH-10", "adventures": 10, "redeemBy": "2026-12-31", "maxUses": 100}'
```

### The alpha's model choice

Alpha runs stay on the free model unless the account's model choice is open: after `ALPHA_STRONG_AFTER_RUNS` alpha runs
that reached `done` (as the server saw them; unset or 0, never), or with an `alphaModels` promo. Then the model the
person picks in Settings (Sonnet or Opus) runs, still held to `ALPHA_ACCOUNT_DAILY_CAP_USD` and each run's spend limit,
so a busy Opus tester reaches the cap sooner rather than draining the pool. `GET /v1/account` answers `strongModels:
true` once open, and `alphaRunsDone` and `strongAfterRuns` while the count is on.

## Learning from adventures

When an adventure ends, the app sends `POST /v1/outcomes`, signed by the device key. It carries only kinds and
counts: how the adventure ended, why it got stuck, the step mode, whether the stronger retry ran, the last action's
type, the kind of issue and wall, the step count and the app version. The server adds it to the day's totals in
`OutcomeStats` and keeps nothing else, not even the device key. The site's domain is added only when the person turns
on "share the site's name" in Settings. Past 3,000 domains in a day, new ones are counted as `(other)`.

On a stuck adventure, the person can choose "Send a failure report". The dialog shows the goal, the pages and each
step before sending, and screenshots go only when ticked. `POST /v1/reports` keeps it in `ReportStore` for 30 days,
without the device key. Both routes take only a device key the server already knows, one given a guest profile or
signed in on (`403 unknown_device` otherwise), so a made-up key per request counts nothing. Each device may send 200
outcomes and 10 reports a day, and each internet address (an IPv4 address or an IPv6 /64) 500 outcomes and 30
reports a day whatever the keys (`429 too_many_from_ip`). These routes spend nothing on Anthropic, so the
`FUNDED_TURNS` switch does not stop them.

To read them, set a long random `STATS_TOKEN` (`npx wrangler secret put STATS_TOKEN`), then:

```bash
curl -H "Authorization: Bearer $STATS_TOKEN" https://<host>/v1/stats/outcomes?day=2026-11-01
curl -H "Authorization: Bearer $STATS_TOKEN" https://<host>/v1/stats/reports
curl -H "Authorization: Bearer $STATS_TOKEN" https://<host>/v1/stats/reports/<id>
```
