/**
 * Tells a Tiamat account's listening apps that its credits changed, through the account server's event channel
 * (tiamat-account, "Account events"). The channel's Durable Object is named by the Tiamat account id, and carries no
 * data: the app reads its credits again over this server's own route.
 */

import type { DurableObjectNamespace } from './env.js';

/** What a publish may take before it is given up on, so a slow account server never holds up a credit change. */
const PUBLISH_TIMEOUT_MS = 3000;

/**
 * Publishes `credits` to the Tiamat account `tiamatId`. Never throws and never rejects: a credit change that has
 * already been stored must not fail because the account server was unreachable, and an app that missed the event
 * still reads its credits at its next poll.
 */
export async function publishCredits(events: DurableObjectNamespace | undefined, tiamatId: string): Promise<void> {
  if (!events) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const sent = events.get(events.idFromName(tiamatId)).fetch(new Request('https://events/publish/credits', { method: 'POST' }));
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('timed out')), PUBLISH_TIMEOUT_MS);
    });
    const answer = await Promise.race([sent, timeout]);
    if (!answer.ok) console.error(`credits event not published: ${answer.status}`);
  } catch (e) {
    console.error('credits event not published', e);
  } finally {
    clearTimeout(timer);
  }
}
