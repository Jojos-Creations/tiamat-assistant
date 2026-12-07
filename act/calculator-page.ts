/** Whether a page is a calculator, not an account, for addons/assistant/act/private-loosen.ts. Pure. */
import { signedInCue } from './signed-in.js';
import type { ActionDigest } from './types.js';

const INPUT_ROLES: ReadonlySet<string> = new Set(['textbox', 'searchbox', 'spinbutton', 'combobox', 'select', 'slider']);
const CALCULATE_BUTTON = /^\s*(calculate|compute)\b/i;
const PASSWORD_NAME = /\b(password|passcode)\b/i;
const MASKED_NUMBER = /[•*·●∙]{2,}\s?\d{2,}|\b[xX]{2,}\s?\d{3,}|\.{3}\s?\d{4}\b|\b(?:ending|last\s+(?:4|four))(?:\s+(?:in|digits))?\s*:?\s*\d{2,}/;

/**
 * A page that is a calculator, not an account: a Calculate or Compute button, three or more inputs to fill, no password
 * field, no sign that the reader is signed in (a sign-out control or wording, a greeting by name, "my account") and no
 * masked number. Its legend and results use finance words an account page uses too ("Balance", "Payoff Date"), so only
 * the weak signs stop being decisive there.
 */
export function readsAsCalculator(text: string, elements: ActionDigest['elements']): boolean {
  if (!elements.some((e) => (e.role === 'button' || e.role === 'link') && CALCULATE_BUTTON.test(e.name))) return false;
  if (elements.filter((e) => INPUT_ROLES.has(e.role)).length < 3) return false;
  if (elements.some((e) => e.secret === true || PASSWORD_NAME.test(e.name))) return false;
  return !signedInCue(text, elements) && !MASKED_NUMBER.test(text);
}
