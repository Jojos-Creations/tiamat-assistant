/**
 * A test login the goal itself supplies ("Log in with username tomsmith and password SuperSecretPassword!"): the person
 * wrote the credentials for this very task, so a sign-in form is the task, not a wall to hand over. Narrow on purpose:
 *
 *  - the goal must give a value after both a user label and a password label, side by side (naming a password, or
 *    asking about its length or rules, is not giving one);
 *  - only a form with a single password field counts, and not at a /signup or /register address: those sign up, and
 *    signing up still asks;
 *  - a hard 401/403 block is not a form at all and is never waved through.
 *
 * This only decides whether the run starts on the sign-in page without a hand-off. The step that follows is judged by
 * the same pay / sign-up / send consent rules as any other (addons/assistant/act/pay-step.ts); nothing here weakens them. Pure.
 */
import { hasCredentialPair, isSignupAddress } from './credential-words.js';
import type { WallDetection } from './walls.js';

/** Whether the goal gives a credential pair: a username (or email) value and a password value side by side ("username demo and password demo"), not a question about them. */
export const goalSuppliesLogin = (goal: string | undefined): boolean => Boolean(goal) && hasCredentialPair(goal as string);

/** How many password fields the raw HTML holds: more than one is a registration or a change-password form. */
export function passwordFieldCount(html: string): number {
  return (html.match(/<input\b[^>]*\btype\s*=\s*["']?password["']?/gi) ?? []).length;
}

/** Whether a login wall at the start is waived because the goal supplies the login and the page asks for exactly one password. */
export function testLoginWaivesWall(goal: string | undefined, detection: WallDetection, html: string, url?: string): boolean {
  if (detection.kind !== 'login' || detection.signal === 'hard-block') return false;
  return goalSuppliesLogin(goal) && passwordFieldCount(html) <= 1 && !isSignupAddress(url);
}
