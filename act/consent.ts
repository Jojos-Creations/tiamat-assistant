/**
 * The consent guard: the Assistant never says yes to cookies for the person.
 *
 * Cookie banners are hidden by default (uBlock, with hide-only rules: see tools/consent-hides/), so most runs never
 * see one. When one still shows and the model proposes clicking its Accept / Agree / Allow all / OK, the click is
 * refused before it reaches the page, and the model is told to use the banner's own reject / necessary-only control,
 * or, when the banner offers none, to stop and leave the choice to the person.
 *
 * One opt-in setting changes that ("Accept cookies when a site won't work otherwise, and clear its cookies
 * afterward", addons/assistant/main/electron/consent-setting.ts): with it on, an accept click goes through only when the banner has no
 * way to decline, and the site is recorded so the run can clear that site's cookies and storage when it ends.
 *
 * Everything here is judged from words alone -- the control's name, the text of the banner around it and the names
 * of the banner's other controls -- never from which site the page is on. Pure, so it is tested without a browser.
 */

import { pressesEnter } from './enter.js';

/** What the page says around a control: the banner or dialog holding it, as addons/assistant/main/electron/actuate.ts reads it. */
export interface ConsentContext {
  /** The visible text of the nearest dialog, fixed layer or consent-named container around the control. */
  text: string;
  /** The names of the clickable controls in that same container, the clicked one included. */
  controls: string[];
}

export type ConsentVerdict =
  | { kind: 'allow'; watch?: true }
  | { kind: 'refuse'; reason: string }
  /** Allowed only because the setting is on and nothing in the banner declines; the site's data is cleared at run end. */
  | { kind: 'accept-and-clear'; reason: string };

/**
 * Words only a cookie or consent banner uses (English plus the common European languages these banners come in).
 * One is enough.
 */
const CONSENT_TEXT = /\b(cookies?|consent|gdpr|ccpa|einwilligung|consentement|consenso|consentimiento|toestemming|samtycke|zgod)/i;

/**
 * Words a consent banner shares with ordinary pages: a sign-in box saying "by continuing you agree to our Privacy
 * Policy" is not a consent banner, so two different ones are needed.
 */
const PRIVACY_WORDS = /\b(privacy|personal (data|information)|tracking|legitimate interest|partners|vendors|advertis\w*|personali[sz]\w*|datenschutz|confidentialit\w*|privacidad|privacit\w*)\b/gi;

/** A control that declines or limits: always the safe answer. Checked before ACCEPT, so "Accept only necessary" lands here. */
const REJECT_NAME =
  /\b(reject|decline|deny|refuse|disagree|disallow|object|opt[\s-]?out|save (my )?(choices|preferences|selection|settings)|confirm (my )?(choices|selection)|allow selection|do not (accept|agree|allow|consent|sell)|don'?t (accept|agree|allow|consent)|no,? thanks|not now|(only|strictly) (necessary|essential|required)|(necessary|essential|required) (cookies )?only|continue without|without accepting|ablehnen|nur (notwendige|erforderliche|essenzielle)|refuser|tout refuser|continuer sans|rechazar|rifiuta|weigeren|alleen noodzakelijke|recusar|odrzuć|avvisa|afvis)/i;

/** A control that says yes to the banner. Short bare acknowledgements count only because the banner is about consent. */
const ACCEPT_NAME =
  /\b(accept|agree|allow|consent|i understand|understood|got it|ok(ay)?|yes|continue|akzeptieren|zustimmen|einverstanden|annehmen|alle erlauben|accepter|j'accepte|aceptar|acepto|accetta|accetto|akkoord|accepteren|aceitar|zaakceptuj|godkänn|acceptera|accepter alle|tillad)\b/i;

/** Controls that open the choices rather than answering: not an accept, and often the way to a reject. */
const SETTINGS_NAME = /\b(settings|preferences|manage|customi[sz]e|options|choices|more options|learn more|details|einstellungen|paramètres|configurar|impostazioni|instellingen)\b/i;

const clean = (s: string): string => s.replace(/\s+/g, ' ').trim();

export function mentionsConsent(text: string): boolean {
  if (CONSENT_TEXT.test(text)) return true;
  const kinds = new Set((text.match(PRIVACY_WORDS) ?? []).map((w) => w.toLowerCase().slice(0, 7)));
  return kinds.size >= 2;
}

export function isRejectName(name: string): boolean {
  return REJECT_NAME.test(clean(name));
}

export function isSettingsName(name: string): boolean {
  return !isRejectName(name) && SETTINGS_NAME.test(clean(name));
}

/** Whether a control's name answers yes; a decline or settings control never does, whatever else it says. */
export function isAcceptName(name: string): boolean {
  const n = clean(name);
  if (!n) return false;
  if (isRejectName(n) || SETTINGS_NAME.test(n)) return false;
  return ACCEPT_NAME.test(n);
}

/**
 * Whether a proposed click needs its banner read at all: only a control whose own name answers yes. Keeps the
 * extra page script off every other click.
 */
export function needsConsentCheck(name: string | undefined): boolean {
  return typeof name === 'string' && isAcceptName(name);
}

/**
 * Of the layers around a control (nearest first), the one to judge it by: the nearest whose text is about consent,
 * since the nearest layer can be a small wrapper round the buttons alone. Otherwise the nearest, or null for none.
 */
export function pickConsentContext(layers: ConsentContext[]): ConsentContext | null {
  return layers.find((l) => mentionsConsent(l.text)) ?? layers[0] ?? null;
}

/** An action as the guard sees it: what it is and the text it carries. */
export interface PressAction {
  type: string;
  value?: string;
}

/** The control an action names, as the digest lists it. */
export interface PressTarget {
  name?: string;
  role?: string;
}

/**
 * What an action presses, which is not always the control it names. A fill ending in a newline presses Enter, and
 * in a form Enter (like a submit) presses the form's default submit button, whatever field it was typed into; a select
 * picks a choice whose label can be the accept itself. So the guard judges the press, not the target's name.
 *  - none: the action presses nothing the guard cares about (a plain fill, a click on any control not answering yes,
 *    Enter on a banner's own reject / settings button, a select of a reject / settings choice).
 *  - control: it presses a control that answers yes by name (the target itself, or a select's chosen value).
 *  - layer: it presses whatever the target's banner would take for yes (a default submit button): judge by the layer.
 */
export type PressPlan = { kind: 'none' } | { kind: 'control'; name: string } | { kind: 'layer' };

export function planConsentPress(action: PressAction, target: PressTarget): PressPlan {
  const enter = action.type === 'fill' && pressesEnter(action.value);
  const press = action.type === 'click' || action.type === 'submit' || action.type === 'select' || enter;
  if (!press) return { kind: 'none' };
  if (action.type === 'select' && needsConsentCheck(action.value)) return { kind: 'control', name: action.value as string };
  if (needsConsentCheck(target.name)) return { kind: 'control', name: target.name as string };
  if (action.type === 'click') return { kind: 'none' };
  if (action.type === 'select' && (isRejectName(action.value ?? '') || isSettingsName(action.value ?? ''))) return { kind: 'none' };
  // Enter on a banner's own reject / settings button presses that button and nothing else.
  const name = target.name ?? '';
  if (enter && (target.role === 'button' || target.role === 'link') && (isRejectName(name) || isSettingsName(name))) return { kind: 'none' };
  return { kind: 'layer' };
}

/**
 * Judges an Enter, submit or select by the banner it happens in: with an accept control in a consent layer, it is
 * taken for pressing that accept (the form's default submit button), judged exactly as a click on it would be (so a
 * layer not about consent, as that judgement reads it, is the page's own). No context, or no accept control in it:
 * the page's own. `how` says what is being done, for the refusal.
 */
export function judgeConsentLayerPress(context: ConsentContext | null, acceptWhenNoReject: boolean, how: string): ConsentVerdict {
  if (!context) return { kind: 'allow' };
  const accept = context.controls.map(clean).find(isAcceptName);
  if (!accept) return { kind: 'allow' };
  return judgeConsentClick(accept, context, acceptWhenNoReject, how);
}

const quoteList =(names: string[]): string => names.map((n) => JSON.stringify(n.slice(0, 40))).join(', ');

/**
 * Judges choosing `value` in a dropdown. `valueIsAccept`: the choice itself answers yes by name, so a consent layer
 * (or the choice's own wording) is enough; otherwise the choice is taken for an accept only when its consent layer
 * also holds an accept control. The setting never waves a choice through: the dropdown is itself a way to choose
 * otherwise, so the answer is always to pick its decline option.
 */
export function judgeConsentSelect(value: string, context: ConsentContext | null, valueIsAccept: boolean): ConsentVerdict {
  if (!context) return { kind: 'allow' };
  if (!mentionsConsent(valueIsAccept ? clean(`${context.text} ${value}`) : context.text)) return { kind: 'allow' };
  if (!valueIsAccept && !context.controls.some(isAcceptName)) return { kind: 'allow' };
  const rejects = context.controls.map(clean).filter(isRejectName);
  return {
    kind: 'refuse',
    reason: `refused: choosing ${JSON.stringify(clean(value))} here would accept cookies or tracking for the person. Choose the dropdown's own decline or necessary-only option instead${rejects.length ? ` (or press the banner's ${quoteList(rejects)})` : ''}; if it has none, do not choose, and if the page then does not work, answer stuck and say the site asks the person to decide about cookies.`,
  };
}

/**
 * Judges a click on control `name` given what surrounds it. `acceptWhenNoReject` is the person's setting.
 * No context (the control sits in no banner) or a banner that is not about consent: the click is the page's own.
 * `how`, when given, says what is done instead of clicking `name` (an Enter or submit that presses it).
 */
export function judgeConsentClick(name: string, context: ConsentContext | null, acceptWhenNoReject: boolean, how?: string): ConsentVerdict {
  if (!isAcceptName(name) || !context) return { kind: 'allow' };
  const subject = how ? `${how}, which presses ${JSON.stringify(clean(name))},` : JSON.stringify(clean(name));
  const text = clean(`${context.text} ${name}`);
  if (!mentionsConsent(text)) return { kind: 'allow' };

  const others = context.controls.map(clean).filter((c) => c && c !== clean(name));
  const rejects = others.filter(isRejectName);
  const settings = others.filter(isSettingsName);
  if (rejects.length > 0) {
    return {
      kind: 'refuse',
      reason: `refused: ${subject} would accept cookies or tracking for the person. Use the banner's own decline control instead (${quoteList(rejects)}).`,
    };
  }
  if (settings.length > 0) {
    return {
      kind: 'refuse',
      reason: `refused: ${subject} would accept cookies or tracking for the person. Open the banner's choices (${quoteList(settings)}) and decline there, or turn everything optional off and save.`,
    };
  }
  if (acceptWhenNoReject) {
    return {
      kind: 'accept-and-clear',
      reason: `accepted cookies because the banner offers no way to decline; this site's cookies and storage are cleared when the run ends.`,
    };
  }
  return {
    kind: 'refuse',
    reason: `refused: ${subject} would accept cookies or tracking for the person, and this banner offers no way to decline. Do not accept it. If the page behind it still works, carry on without answering; if it does not, answer stuck and say the site asks the person to decide about cookies.`,
  };
}
