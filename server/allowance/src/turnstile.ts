/** Cloudflare Turnstile's server side: the bot check on the routes that hand out free adventures or send mail. */

import type { Env } from './env.js';

const SITEVERIFY = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
const TOKEN_MAX = 2048;
/** Cloudflare answers in well under a second; past this the check counts as unreachable. */
const SITEVERIFY_TIMEOUT_MS = 5000;

/** Whether this server asks for the check at all: without the secret binding it is skipped, so nothing breaks before one is set. */
export const turnstileOn = (env: Env) => Boolean(env.TURNSTILE_SECRET);

export type Verdict = 'skipped' | 'passed' | 'missing' | 'failed' | 'unreachable';

/**
 * Checks a widget token with siteverify. A missing, wrong or unreachable answer never counts as passed; an unreachable
 * Cloudflare is its own verdict so the route can say to try again rather than blame the person.
 */
export async function checkTurnstile(env: Env, request: Request, token: unknown): Promise<Verdict> {
  if (!env.TURNSTILE_SECRET) return 'skipped';
  if (typeof token !== 'string' || token === '' || token.length > TOKEN_MAX) return 'missing';
  const form = new URLSearchParams({ secret: env.TURNSTILE_SECRET, response: token });
  const ip = request.headers.get('cf-connecting-ip');
  if (ip) form.set('remoteip', ip);
  try {
    const res = await fetch(env.TURNSTILE_URL ?? SITEVERIFY, { method: 'POST', body: form, signal: AbortSignal.timeout(SITEVERIFY_TIMEOUT_MS) });
    if (!res.ok) return 'unreachable';
    const answer = (await res.json()) as { success?: unknown } | null;
    return answer?.success === true ? 'passed' : 'failed';
  } catch {
    return 'unreachable';
  }
}
