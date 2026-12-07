/**
 * Where a "Submit order" really sends, for the plain-form allowance (addons/assistant/act/plain-form.ts). The allowance is closed by
 * construction: the press must land on a practice or echo host that sends nothing anywhere real. The address word
 * checks stay as a second layer, never the gate. Pure.
 */
import type { PressContext } from './pay-step.js';
import { practiceAddress, webAddress } from './practice-address.js';

/** Stems of an address that is a sign-up, a login, a cart, a message form or a payment, matched on its letters-only words. */
const ADDRESS_WORDS =
  /\b(sign|signup|signin|signon|log|login|logon|logout|auth\w*|regist\w*|subscri\w*|newsletter|join\w*|member\w*|account\w*|user\w*|profile|cart|basket|bag|contact\w*|messag\w*|mail\w*|send\w*|reply|comment\w*|feedback|review\w*|enquir\w*|inquir\w*|donat\w*|pay\w*|checkout|buy\w*|purchas\w*|billing|invoice\w*|wallet|shop|store|ticket\w*|book\w*|reserv\w*|apply|enrol\w*|enroll\w*)\b/;

/** Whether an address says nothing of an account, a message, a cart or a payment. One that does not parse, is not a web address or has a malformed escape does not count. */
export function plainAddress(url: string | undefined): boolean {
  const u = webAddress(url);
  if (!u) return false;
  let path: string;
  try {
    path = decodeURIComponent(u.pathname);
  } catch {
    return false;
  }
  return !ADDRESS_WORDS.test(`${u.hostname} ${path} ${u.search}`.toLowerCase().replace(/[^a-z]+/g, ' '));
}

/**
 * Whether the press lands on a practice host and neither address, the form's nor the button's, says anything of money, an
 * account or a message. Both addresses must be practice hosts for every press: a click posts to the button's formaction when
 * it has one, but a submit or an Enter calls requestSubmit() with no submitter and posts to the form's action. A form action
 * that was not read, a button formaction that was not read (undefined) or either one unparseable keeps the ask.
 */
export function plainDestination(page: { url: string }, context: PressContext): boolean {
  if (typeof context.buttonFormAction !== 'string') return false;
  if (!practiceAddress(context.formAction, page.url)) return false;
  if (context.buttonFormAction && !practiceAddress(context.buttonFormAction, page.url)) return false;
  return plainAddress(page.url) && plainAddress(context.formAction) && (!context.buttonFormAction || plainAddress(context.buttonFormAction));
}
