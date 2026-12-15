/**
 * This device's allowance key, made on first use and encrypted with safeStorage, the server this build talks to, and
 * what the device sends signed by its key alone: finished adventures' outcomes and failure reports.
 */

import { createPublicKey, type KeyObject } from 'node:crypto';
import { join } from 'node:path';
import { app, nativeImage } from 'electron';
import { usingOwnKey } from '../../act/claude.js';
import { type FailureReport, outcomeToSend, parseReport, REPORT_LIMITS } from '../../act/outcome.js';
import { signedRequest } from './allowance-client.js';
import { bakedAllowance } from './allowance-baked.js';
import { resolveAllowanceSettings } from './allowance-settings.js';
import { shareAdventureDomains } from './allowance-share-domains.js';
import type { SealedSecrets } from '../../host-types.js';
import { hostLib } from '../../host-lib.js';

export type SignInProvider = 'apple' | 'google' | 'email';
const PROVIDERS: readonly SignInProvider[] = ['apple', 'google', 'email'];
export const isSignInProvider = (p: unknown): p is SignInProvider => PROVIDERS.includes(p as SignInProvider);

/**
 * Where free adventures come from: SB_ALLOWANCE_URL and friends from the environment in an unpackaged app, else what
 * a release build baked in. Unset until the server is deployed, and then the Settings section stays hidden. The provider list
 * narrows the sign-in choices, for a server not yet set up for one of them; Google also needs its client id.
 */
export function allowanceConfig(): { serverUrl: string; googleClientId: string; providers: SignInProvider[] } | null {
  const settings = resolveAllowanceSettings(process.env, bakedAllowance(), app.isPackaged);
  if (!settings) return null;
  const { serverUrl, googleClientId, listedProviders } = settings;
  const providers = PROVIDERS.filter((p) => (listedProviders ? listedProviders.includes(p) : true) && (p !== 'google' || googleClientId !== ''));
  return providers.length > 0 ? { serverUrl, googleClientId, providers } : null;
}

const devicePath = () => join(app.getPath('userData'), 'allowance-device.enc');

/** Where the allowance keeps its secrets: safeStorage, refused where it offers only a fixed key. */
export const allowanceSecrets = (): SealedSecrets => hostLib().files.sealed;

/** A file sealed with safeStorage, or null when it is missing or cannot be opened here. */
export function readEncrypted(path: string): string | null {
  return allowanceSecrets().read(path);
}

/** This device's private key, made and saved on first use. Null when the OS offers no secure storage. */
export function deviceKey(): KeyObject | null {
  return allowanceSecrets().deviceKey(devicePath());
}

/** The raw public key, base64url, that a session token is issued to. */
export function devicePublicKey(key: KeyObject): string {
  const der = createPublicKey(key).export({ format: 'der', type: 'spki' });
  // An Ed25519 SPKI is a 12-byte header and the 32-byte key.
  return der.subarray(der.length - 32).toString('base64url');
}

/** A request signed by this device alone, to a server this build knows; null when there is none to send to. */
function deviceRequest(path: string, body: Record<string, unknown>, timeoutMs: number) {
  const config = allowanceConfig();
  const key = config ? deviceKey() : null;
  if (!config || !key) return null;
  return signedRequest({ baseUrl: config.serverUrl, deviceKey: key }, 'POST', path, { ...body, deviceKey: devicePublicKey(key) }, timeoutMs);
}

/**
 * Counts one finished adventure on the server, from the renderer's summary: the app adds its version, whether the
 * allowance paid for it, and the site's name only with the switch on. Anything the server would not count is
 * dropped here, and a failure to send is ignored: an outcome is never worth bothering the person about.
 */
export async function reportAdventureOutcome(summary: unknown, startUrl: unknown): Promise<void> {
  const outcome = outcomeToSend(summary, startUrl, { shareDomain: shareAdventureDomains(), funded: !usingOwnKey(), app: app.getVersion() });
  if (!outcome) return;
  try {
    await deviceRequest('/v1/outcomes', { outcome }, 10_000);
  } catch {
    // Offline or the server is down: this outcome is not counted.
  }
}

/** A screenshot shrunk to a JPEG small enough for a report, or null when it will not fit. */
function reportJpeg(dataUrl: string): string | null {
  const image = nativeImage.createFromDataURL(dataUrl);
  if (image.isEmpty()) return null;
  const small = image.getSize().width > 900 ? image.resize({ width: 900 }) : image;
  const jpeg = `data:image/jpeg;base64,${small.toJPEG(60).toString('base64')}`;
  return jpeg.length <= REPORT_LIMITS.screenshotChars ? jpeg : null;
}

/** Sends a failure report the person reviewed and chose to send. Throws a sentence a person can read when it fails. */
export async function sendFailureReport(raw: unknown): Promise<void> {
  const r = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>;
  const pictures = Array.isArray(r.screenshots) ? (r.screenshots as Array<{ turn?: unknown; png?: unknown }>) : [];
  const screenshots = pictures
    .slice(0, REPORT_LIMITS.screenshots)
    .map((s) => (typeof s.png === 'string' && Number.isInteger(s.turn) ? { turn: s.turn as number, jpeg: reportJpeg(s.png) } : null))
    .filter((s): s is { turn: number; jpeg: string } => s !== null && s.jpeg !== null);
  const report: FailureReport | null = parseReport({ ...r, v: 1, app: app.getVersion(), screenshots });
  if (!report) throw new Error('This report could not be put together. Try again without the screenshots.');
  const sent = deviceRequest('/v1/reports', { report }, 30_000);
  if (!sent) throw new Error('Failure reports are not available in this build.');
  const { status } = await sent;
  if (status === 429) throw new Error('This computer has sent too many reports today. Try again tomorrow.');
  if (status !== 200) throw new Error(`The report did not send (${status}). Try again later.`);
}
