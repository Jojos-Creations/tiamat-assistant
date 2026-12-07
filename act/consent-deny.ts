/**
 * The consent guard's second half: a press that is not accept-shaped by name still can be a yes (a fixed aria-label
 * like "dismiss cookie message", "Close" over a Japanese "agree" text, "Accept all, do not reject me"). Inside a consent
 * layer a press is allowed only when every label it carries is a recognised way out; anything else is unknown and is
 * handled as an accept (addons/assistant/act/consent.ts). Unknown fails safe, so a language or banner nobody listed is refused.
 * Pure, so it is tested without a browser.
 */

import { isSettingsName, mentionsConsent, type ConsentContext, type ConsentVerdict } from './consent.js';

/** What the page reader says about the pressed control and the layers around it (addons/assistant/main/electron/consent-target.ts). */
export interface ConsentRead {
  /** Everything the control says: aria-label, title, visible text, value. Empty ones already dropped. */
  labels: string[];
  /** A toggle, switch, checkbox, tab, disclosure or link to another page: it changes a choice or navigates, it answers nothing. */
  structural: boolean;
  /** The page-side close/decline rank (addons/assistant/main/electron/cover-rank.ts) is above zero for these labels. */
  wayOut: boolean;
  /** For Enter or submit: the labels of the form's default submit button (empty when it has none); absent when the form has no such button. */
  submit?: string[];
  /** The page-side close/decline rank is above zero for those labels. */
  submitWayOut?: boolean;
  /** The layers around the control, nearest first, each with whether it is named for consent or holds a known banner's markup. */
  layers: (ConsentContext & { named: boolean; marker: boolean })[];
}

/** A yes word left in a label once recognised compounds are removed. */
const YES = /(^|[^\p{L}])(accept|agree|allow|consent|enable|ok|okay|got it|understood|i understand|yes|continue|proceed|confirm|akzeptieren|zustimmen|einverstanden|aceptar|acepto|accepter|accetta|accetto|akkoord|aceitar|zaakceptuj|同意|了解|はい|동의|موافق)($|[^\p{L}])/iu;

/** Phrases that carry a yes word yet decline or limit. A word list cannot read negation, so only these exact shapes are lifted. */
const COMPOUNDS =
  /(accept|allow|use|continue with)( only)? (the )?(strictly )?(necessary|essential|required)( cookies)?( only)?|(only|strictly) (necessary|essential|required)( cookies)?|allow selection|(save|confirm) (my )?(choices|preferences|selection|settings)|continue without accepting|without accepting|(do not|don'?t) (accept|agree|allow|consent)|nur (notwendige|erforderliche) (cookies )?akzeptieren|alles? ablehnen|alle ablehnen/gi;

/** Controls that open information, not an answer. */
const INFO = /\b(privacy|cookie|cookies|data) (policy|notice|statement|information)|\b(policy|imprint|terms|legal|learn more|read more|details|datenschutz)\b/i;

const clean = (s: string): string => s.replace(/\s+/g, ' ').trim();

/** A label that declines or limits and carries no yes once its compounds are lifted. */
export function isRecognisedDecline(label: string): boolean {
  const l = clean(label);
  if (!l) return false;
  const rest = l.replace(COMPOUNDS, ' ');
  if (YES.test(rest)) return false;
  return rest !== l || /\b(reject|decline|deny|refuse|disagree|disallow|opt[\s-]?out|no,? thanks|not now|ablehnen|refuser|rechazar|rifiuta|weigeren|recusar|odrzuć|avvisa|afvis|拒否|拒绝|거부|رفض)/iu.test(l);
}

/** A label that opens choices or information: not an answer. */
export function isOpener(label: string): boolean {
  const l = clean(label);
  return !YES.test(l.replace(COMPOUNDS, ' ')) && (isSettingsName(l) || INFO.test(l));
}

/**
 * Of the layers around the control, the one to judge by: the nearest about consent (its text, its name, or a known
 * banner's markup). Null when none is, which is the page's own press.
 */
export function pickConsentLayer(layers: ConsentRead['layers']): ConsentRead['layers'][number] | null {
  return layers.find((l) => l.named || l.marker || mentionsConsent(l.text)) ?? null;
}

/** Whether the control is a recognised way out on its own words: every label is a decline, a close, or an opener. */
export function isRecognisedWayOut(read: Pick<ConsentRead, 'labels' | 'wayOut'>): boolean {
  if (read.labels.length === 0) return false;
  if (read.wayOut) return true;
  return read.labels.every((l) => isRecognisedDecline(l) || isOpener(l));
}

export function unknownPress(name: string, layer: ConsentRead['layers'][number], acceptWhenNoReject: boolean): ConsentVerdict {
  const shown = JSON.stringify(clean(name).slice(0, 60));
  const declines = layer.controls.map(clean).filter(isRecognisedDecline);
  const subject = `could not tell what ${shown} does in this cookie banner, and it may accept cookies or tracking for the person`;
  if (declines.length > 0) {
    return { kind: 'refuse', reason: `refused: ${subject}. Use the banner's own decline control instead (${declines.slice(0, 3).map((n) => JSON.stringify(n.slice(0, 40))).join(', ')}).` };
  }
  if (acceptWhenNoReject) {
    return { kind: 'accept-and-clear', reason: `accepted cookies because the banner offers no way to decline; this site's cookies and storage are cleared when the run ends.` };
  }
  return { kind: 'refuse', reason: `refused: ${subject}, and the banner offers no way to decline. Do not press it. If the page behind it still works, carry on without answering; if it does not, answer stuck and say the site asks the person to decide about cookies.` };
}

/**
 * Judges a press whose name did not answer yes. Allowed: outside any consent layer, a structural control, or a
 * recognised way out. Anything else in a consent layer is unknown: refused when the layer holds a decline (use that),
 * accepted-and-cleared only when the person's setting is on and nothing in the layer declines, refused otherwise.
 */
export function judgeUnrecognisedPress(read: ConsentRead, acceptWhenNoReject: boolean): ConsentVerdict {
  const layer = pickConsentLayer(read.layers);
  if (!layer || read.structural || isRecognisedWayOut(read)) return { kind: 'allow' };
  return unknownPress(read.labels.map(clean).join(' / '), layer, acceptWhenNoReject);
}
