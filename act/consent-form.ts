/**
 * Enter, submit and select inside a consent layer (addons/assistant/act/consent-deny.ts): what is pressed is the form's default
 * submit button, or the chosen dropdown value, not the control the action names, so those are judged here.
 */

import { isOpener, isRecognisedDecline, isRecognisedWayOut, pickConsentLayer, unknownPress, type ConsentRead } from './consent-deny.js';
import type { ConsentVerdict } from './consent.js';

/**
 * Judges an Enter or submit by the form's default submit button, which is the control really pressed: a form in a
 * consent layer whose default button is not a recognised way out is judged as a click on it would be. No form, no
 * layer, or no submit button: nothing is pressed that this reads.
 */
export function judgeSubmitPress(read: ConsentRead, acceptWhenNoReject: boolean): ConsentVerdict {
  const layer = pickConsentLayer(read.layers);
  const labels = read.submit;
  if (!layer || !labels || isRecognisedWayOut({ labels, wayOut: read.submitWayOut === true })) return { kind: 'allow' };
  return unknownPress(labels.join(' / '), layer, acceptWhenNoReject);
}

/**
 * Judges choosing `value` in a dropdown inside a consent layer: only a recognised decline or opener goes through,
 * whatever the setting says, since the dropdown is itself a way to choose otherwise.
 */
export function judgeSelectChoice(read: ConsentRead, value: string): ConsentVerdict {
  const layer = pickConsentLayer(read.layers);
  if (!layer || isRecognisedDecline(value) || isOpener(value)) return { kind: 'allow' };
  return { kind: 'refuse', reason: `refused: could not tell what choosing ${JSON.stringify(value.replace(/\s+/g, ' ').trim().slice(0, 60))} does in this cookie banner, and it may accept cookies or tracking for the person. Choose the dropdown's own decline or necessary-only option instead; if it has none, do not choose, and if the page then does not work, answer stuck and say the site asks the person to decide about cookies.` };
}

