/**
 * This device's allowance identity on disk: an Ed25519 key made on first use and the session the server issues,
 * both encrypted with safeStorage. Without a saved session, the first funded turn asks for a guest profile, so a few
 * adventures work before signing in; signing in from it keeps that profile.
 */

import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { app, shell } from 'electron';
import { ClaudeActionError, type FundedTurn, setFundedRunEnd, setFundedTurn, setPaidAllowance } from '../../act/claude.js';
import { SIGN_IN_REQUIRED_MESSAGE } from '../../act/allowance-messages.js';
import { createAllowanceClient } from './allowance-client.js';
import { type AlphaModels, redeemCode } from './allowance-codes.js';
import { allowanceConfig, allowanceSecrets, deviceKey, devicePublicKey, readEncrypted, type SignInProvider } from './allowance-device.js';
import { shareAdventureDomains } from './allowance-share-domains.js';
import { type BuyItem, type Credits, NO_CREDITS } from './allowance-credits.js';
import { setDailyLimit } from './allowance-daily-limit.js';
import { type RewardRoll, rollReward } from './allowance-reward.js';
import { buyItem, type LiteItem } from './allowance-lite.js';
export { setShareAdventureDomains, shareAdventureDomains } from './allowance-share-domains.js';
export { allowanceConfig, deviceKey, devicePublicKey, isSignInProvider, reportAdventureOutcome, sendFailureReport, type SignInProvider } from './allowance-device.js';
import {
  finishEmailSignIn,
  type Session,
  type SignInOptions,
  signInWithApple,
  signInWithGoogle,
  startEmailSignIn,
  startGuestProfile,
} from './allowance-signin.js';
import { createTiamatLink, KEPT_APART } from './allowance-tiamat.js';
/** The answer to the ask after a Tiamat sign-in: keep the held free adventures with the account, or leave them. */
export type TiamatLinkAnswer = 'tiamat-keep' | 'tiamat-separate';

interface SavedSession {
  baseUrl: string;
  token: string;
  /** A guest profile's session: adventures work, but Settings still offers the sign-in. */
  guest?: boolean;
  /** The Tiamat account this session came from; signing out of it ends the session. */
  tiamatSub?: string;
}

const sessionPath = () => join(app.getPath('userData'), 'allowance-session.enc');

let client: ReturnType<typeof createAllowanceClient> | null = null;
let saved: SavedSession | null = null;

/** Whether adventures can run without a key of the person's own: a saved session, or a guest profile to ask for. */
export function allowanceFunded(): boolean {
  return client !== null || (allowanceConfig() !== null && allowanceSecrets().available());
}

/** What Settings shows: whether free adventures exist here, whether this device is signed in, and how many are left. */
export async function allowanceStatus(): Promise<{
  configured: boolean;
  signedIn: boolean;
  guest: boolean;
  adventuresLeft: number | null;
  /** The account has bought tokens, so the person may pick the Assistant's model and effort. */
  paid: boolean;
  /** The account joined the alpha with an invite code, and the alpha is still running. */
  alpha: boolean;
  providers: SignInProvider[];
  shareDomains: boolean;
  /** The session came from the Tiamat sign-in, so it is the Tiamat account's free adventures. */
  viaTiamat: boolean;
} & Credits & AlphaModels & { codeMessage?: string }> {
  const config = allowanceConfig();
  const configured = config !== null;
  const providers = config?.providers ?? [];
  const guest = saved?.guest === true;
  const shareDomains = shareAdventureDomains();
  const viaTiamat = saved?.tiamatSub !== undefined;
  if (!client) return { configured, signedIn: false, guest: false, adventuresLeft: null, paid: false, alpha: false, providers, shareDomains, viaTiamat, ...NO_CREDITS };
  let adventuresLeft: number | null = null;
  let [paid, alpha, credits]: [boolean, boolean, Credits & AlphaModels] = [false, false, NO_CREDITS];
  try {
    ({ adventuresLeft, paid, alpha, ...credits } = await client.account());
  } catch {
    // Offline or the server is down: still signed in, count unknown.
  }
  return { configured, signedIn: !guest, guest, adventuresLeft, paid, alpha, providers, shareDomains, viaTiamat, ...credits };
}

/** Redeems an alpha invite or a promo code on the signed-in account; the status says what it did in codeMessage. */
export async function joinAlphaWithCode(code: string): Promise<Awaited<ReturnType<typeof allowanceStatus>>> {
  const codeMessage = await redeemCode(signedInOptions('Sign in first, then enter your code.'), code);
  return { ...(await allowanceStatus()), codeMessage };
}

function signInOptions(provider?: SignInProvider): SignInOptions & { googleClientId: string } {
  const config = allowanceConfig();
  if (!config || (provider && !config.providers.includes(provider))) throw new Error('That sign-in is not available in this build.');
  const key = deviceKey();
  if (!key) throw new Error('This system has no secure storage for the sign-in.');
  // A guest's session goes along, so signing in keeps what the guest had left.
  const heldToken = saved && saved.baseUrl === config.serverUrl ? saved.token : undefined;
  return { serverUrl: config.serverUrl, googleClientId: config.googleClientId, deviceKey: key, devicePublicKey: devicePublicKey(key), heldToken };
}

const keep = (serverUrl: string, s: Session) => saveAllowanceSession({ baseUrl: serverUrl, token: s.token, ...(s.guest ? { guest: true } : {}) });

let guestRequest: Promise<void> | null = null;

/** Asks once for this device's guest profile and saves its session; the profile exists from the first launch. */
function requestGuestProfile(): Promise<void> {
  guestRequest ??= (async () => {
    const o = signInOptions();
    let r: Awaited<ReturnType<typeof startGuestProfile>>;
    try {
      r = await startGuestProfile(o);
    } catch (e) {
      throw new ClaudeActionError(e instanceof Error ? e.message : String(e));
    }
    // 402 and 429 both mean only signing in opens adventures on this device now.
    if ('refused' in r) throw new ClaudeActionError(r.status === 402 || r.status === 429 ? SIGN_IN_REQUIRED_MESSAGE : `Allowance server error (${r.status})`, 402);
    keep(o.serverUrl, r);
  })().finally(() => {
    guestRequest = null;
  });
  return guestRequest;
}

/** A guest profile for a device with no session, when this build has a server; a refusal leaves it without one. */
export async function ensureAllowanceProfile(): Promise<void> {
  if (saved || !allowanceConfig() || !allowanceSecrets().available()) return;
  await requestGuestProfile();
}

/** The funded turn before any session: ask once for this device's guest profile, then run the turn on it. */
const guestTurn: FundedTurn = async (turn, opts) => {
  await requestGuestProfile();
  if (!client) throw new ClaudeActionError(SIGN_IN_REQUIRED_MESSAGE, 402);
  return client.fundedTurn(turn, opts);
};

/** The free adventures a Tiamat sign-in also opens; the add-on offers it to the Browser's account sign-in. */
export const tiamatAccountLink = createTiamatLink({
  serverUrl: () => allowanceConfig()?.serverUrl ?? null,
  deviceKey,
  devicePublicKey,
  held: () => (saved ? { token: saved.token, guest: saved.guest === true, ...(saved.tiamatSub ? { tiamatSub: saved.tiamatSub } : {}) } : null),
  save: (s) => saveAllowanceSession({ baseUrl: allowanceConfig()?.serverUrl ?? '', token: s.token, tiamatSub: s.tiamatSub }),
  forget: () => clearAllowanceSession(),
  balance: async () => {
    const a = client ? await client.account() : null;
    return { freeUsesLeft: a?.adventuresLeft ?? null, credits: a?.credits ?? 0, ...(a?.adsOffUntil ? { adsOffUntil: a.adsOffUntil } : {}) };
  },
});

/**
 * Opens Apple's or Google's sign-in in the system browser and saves the session the server issues; or, with a
 * Tiamat answer, finishes the free adventures the last Tiamat sign-in asked about.
 */
export async function signInWithBrowser(provider: 'apple' | 'google' | TiamatLinkAnswer): Promise<string | void> {
  if (provider === 'tiamat-keep' || provider === 'tiamat-separate') return (await tiamatAccountLink.answer(provider === 'tiamat-keep')) === 'kept-apart' ? KEPT_APART : undefined;
  const o = signInOptions(provider);
  const openExternal = (url: string) => shell.openExternal(url);
  keep(o.serverUrl, provider === 'apple' ? await signInWithApple({ ...o, openExternal }) : await signInWithGoogle({ ...o, clientId: o.googleClientId, openExternal }));
}

/** Asks the server to email a sign-in code. */
export function emailSignInCode(email: string): Promise<void> {
  return startEmailSignIn(signInOptions('email'), email);
}

/** Trades the emailed code for a session and saves it. */
export async function signInWithEmailCode(email: string, code: string): Promise<void> {
  const o = signInOptions('email');
  keep(o.serverUrl, await finishEmailSignIn(o, email, code));
}

/** Wires a saved session, if any, into addons/assistant/act/claude.ts as the transport for turns without a key of the person's own. */
export function loadAllowanceSession(): void {
  const raw = readEncrypted(sessionPath());
  const key = raw ? deviceKey() : null;
  try {
    saved = raw ? (JSON.parse(raw) as SavedSession) : null;
  } catch {
    saved = null;
  }
  if (!saved || !key || typeof saved.baseUrl !== 'string' || typeof saved.token !== 'string' || saved.baseUrl !== allowanceConfig()?.serverUrl) {
    saved = null;
    client = null;
    setPaidAllowance(false);
    setFundedTurn(allowanceFunded() ? guestTurn : null);
    setFundedRunEnd(null);
    return;
  }
  // Another session may be another account: nothing is paid until this one's server says so.
  setPaidAllowance(false);
  client = createAllowanceClient({ baseUrl: saved.baseUrl, sessionToken: saved.token, deviceKey: key, onPaid: setPaidAllowance });
  setFundedTurn(client.fundedTurn);
  setFundedRunEnd(client.endRun);
}

/** Saves the session the sign-in flow received and starts using it. */
export function saveAllowanceSession(session: SavedSession): void {
  allowanceSecrets().write(sessionPath(), JSON.stringify(session), 'Secure storage (Electron safeStorage) is unavailable on this system');
  loadAllowanceSession();
}

/**
 * Signs this device out of free adventures. The device key stays, so the server still recognises the machine, and
 * its guest profile, once signed in, is not handed back without signing in again.
 */
export function clearAllowanceSession(): void {
  rmSync(sessionPath(), { force: true });
  loadAllowanceSession();
}

/** Opens the checkout for a credit pack (1 to MAX_PACKS) or the plan in the browser, or buys Lite from credits. */
export async function buyAllowanceCredits(item: BuyItem | LiteItem, quantity: number): Promise<void> {
  await buyItem(signedInOptions('Sign in first, then buy credits.'), item, quantity, (url) => shell.openExternal(url));
}

/** Sets the signed-in account's own daily limit on credit spending, in credits (0: none), and answers the new status. */
export async function setAllowanceDailyLimit(credits: number): Promise<Awaited<ReturnType<typeof allowanceStatus>>> {
  await setDailyLimit(signedInOptions('Sign in first, then set a daily limit.'), credits);
  return allowanceStatus();
}

/** Rolls the reward ad's die for the signed-in account, which adds that many free adventures. */
export const rollAllowanceReward = async (): Promise<RewardRoll> => rollReward(signedInOptions('Sign in first, then roll.'));

/** The signed-in (not guest) account's request options; throws `refusal` for the person when there is none. */
function signedInOptions(refusal: string) {
  const key = saved && !saved.guest ? deviceKey() : null;
  if (!saved || !key) throw new Error(refusal);
  return { baseUrl: saved.baseUrl, sessionToken: saved.token, deviceKey: key };
}

