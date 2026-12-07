/**
 * Labelling only. When the model reports stuck on a page that is a bot check or a sign-in wall, the stop says which kind,
 * so the person is told "a sign-in" or "a bot check" rather than a bare "stuck". The wall detectors (walls.ts,
 * challenge-marker.ts) hand a wall they find to the person and wait; this reads the same page text after the model has
 * already given up, and changes nothing about what the person is handed. Nothing here acts on a page.
 */

import type { ActionDigest } from './types.js';

export type StuckWallKind = 'login' | 'challenge';

const CHALLENGE_TEXT =
  /verify (?:that )?you(?:'re| are) (?:a )?human|are you a (?:human|robot)|not a robot|press (?:&|and) hold|unusual traffic|just a moment|checking your browser|pardon our interruption|confirm you(?:'re| are) not a bot|bot (?:check|detection)|captcha|robot or human|bot or not|security check|access (?:to this page has been )?denied|request blocked/i;
const SIGN_IN_TEXT = /\b(?:sign|log)[\s-]?in\b|\blog into\b|\bcontinue with (?:google|email|apple|facebook)\b/i;
/** A bot check or a sign-in wall is a thin page; a long article that mentions a captcha or a login is not one. */
const THIN_EXCERPT_CHARS = 700;

/** The wall `digest` shows, or null for an ordinary page. A challenge outranks a sign-in because a check often sits in front of the form. */
export function stuckWallKind(digest: ActionDigest): StuckWallKind | null {
  const names = digest.elements.map((e) => e.name).join(' ');
  const heading = `${digest.title} ${digest.outline?.join(' ') ?? ''}`;
  const thin = digest.excerpt.length < THIN_EXCERPT_CHARS;
  if (CHALLENGE_TEXT.test(heading) || (thin && CHALLENGE_TEXT.test(`${digest.excerpt} ${names}`))) return 'challenge';
  const password = digest.elements.some((e) => e.secret === true && e.visible);
  if (password && (SIGN_IN_TEXT.test(heading) || SIGN_IN_TEXT.test(names))) return 'login';
  if (thin && SIGN_IN_TEXT.test(`${heading} ${digest.excerpt}`) && SIGN_IN_TEXT.test(names)) return 'login';
  return null;
}

/** The progress field a stuck turn carries when its page is a wall: `{}` otherwise, so it spreads into the event. */
export const stuckWallLabel = (digest: ActionDigest): { wallKind?: StuckWallKind } => {
  const kind = stuckWallKind(digest);
  return kind ? { wallKind: kind } : {};
};
