import { devEnv, isPackagedApp } from '../../act/dev-env.js';

/** The settings a release build bakes into the packaged package.json; see tools/release-settings.mjs. */
export interface BakedAllowance {
  allowanceUrl?: unknown;
  googleClientId?: unknown;
  providers?: unknown;
}

export interface AllowanceSettings {
  serverUrl: string;
  googleClientId: string;
  /** Null means every sign-in the app knows. */
  listedProviders: string[] | null;
}

const text = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

/**
 * In an unpackaged app the environment wins when it names a server, so a developer can point a build elsewhere;
 * otherwise, and always in a packaged app, the baked release settings apply. Null when neither names a server.
 */
export function resolveAllowanceSettings(
  env: NodeJS.ProcessEnv,
  baked: BakedAllowance | null | undefined,
  packaged: boolean = isPackagedApp(),
): AllowanceSettings | null {
  const envUrl = text(devEnv('SB_ALLOWANCE_URL', env, packaged));
  if (envUrl) {
    const listed = devEnv('SB_ALLOWANCE_PROVIDERS', env, packaged)?.split(',').map((p) => p.trim());
    return { serverUrl: envUrl, googleClientId: text(devEnv('SB_GOOGLE_CLIENT_ID', env, packaged)), listedProviders: listed ?? null };
  }
  const bakedUrl = text(baked?.allowanceUrl);
  if (!bakedUrl) return null;
  const providers = Array.isArray(baked?.providers) ? baked.providers.filter((p): p is string => typeof p === 'string') : null;
  return { serverUrl: bakedUrl, googleClientId: text(baked?.googleClientId), listedProviders: providers };
}
