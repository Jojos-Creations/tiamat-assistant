/**
 * The pause before paying: the Assistant never presses a page's pay, buy, send or delete control for the person
 * without asking first.
 *
 * Judged from words alone, like the consent guard: the name of what an action presses, the text of the box that
 * holds it, the page's title and address. An action presses more than the control it names: Enter in a field and a
 * submit press the form's default button, a dropdown choice can be the step itself, and a bare "OK" or "Continue" is
 * the step when the box or page around it is about paying or deleting. Pure, so it is tested without a browser.
 */

import { pressesEnter } from './enter.js';
import { checkoutAddress, labelStep } from './pay-signals.js';
import { sendsMoney, stepKindOfAddress, takesPayment } from './pay-page.js';
import { PLAIN_ORDER_NAME, plainOrderForm } from './plain-form.js';
import { clean, stepKindOfName, type StepKind } from './step-name.js';
import { mentionsStep } from './step-foreign.js';
import { clausesOf, readingsOf, splitClauses } from './step-readings.js';
import { isSiteNotice } from './site-step.js';

export { checkoutAddress, labelStep } from './pay-signals.js';

export { clausesOf, stepKindOfAddress, stepKindOfName, takesPayment };

export type { StepKind } from './step-name.js';

/** How the step was recognised, which decides how the card words it. */
export type StepBy = 'name' | 'box' | 'dialog' | 'page' | 'address' | 'unread' | 'label' | 'checkout';

/** What the person is asked about before the step is taken. */
export interface StepAsk {
  kind: StepKind;
  /** The page's own name for the control, or '' when it has none. */
  control: string;
  host: string;
  by: StepBy;
  /** The other label of the control that names the step; set only when `by` is 'label'. */
  label?: string;
  /** Paying is switched off (the alpha), so the person is offered only to finish the step themselves or to stop. */
  handBack?: true;
}

/** Whether a stop is about money, and so carries the alpha line. */
export const isMoneyStep = (kind: StepKind): boolean => kind === 'pay' || kind === 'buy';

/** What the person answers. `logins`, `read` and `back` are accepted only from a card that offered them. */
export type PauseAnswer = 'continue' | 'mine' | 'stop' | 'logins' | 'read' | 'back';

/** What a submit or Enter at a control would press, read from the live page (addons/assistant/main/electron/actuate-press.ts). */
export interface PressContext {
  /** The name of the default submit button of the form the control is in; '' when there is no form or no such button. */
  button: string;
  /** Where that form sends what it holds; '' when there is no form. */
  formAction: string;
  /** The pressed button's own formaction, resolved against the page: '' when it has none, an unparseable value when it has a broken one. Absent means the read did not look, which is unread. */
  buttonFormAction?: string;
  /** The text of the nearest dialog around the control; '' when it sits in none. */
  box: string;
  /** The text of each label the control that is read carries, the pressed one first; read for a step named by a label the digest does not show. */
  words?: readonly string[];
  /** What the page is a checkout by: a card field ('card'), a payment frame ('frame'), or neither (''). */
  checkout?: 'card' | 'frame' | '';
  /** Whether pressing the control sends a form, a search form included: a submit button or image input for a click, any form for a submit or an Enter. */
  sends?: boolean;
  /** Whether a click on the control submits its form (a submit button, or an image input, of a form that is not a search). */
  clickSubmits?: boolean;
  /** Whether a submit or an Enter from a field of the form submits it (the form is not a search form). */
  formSubmits?: boolean;
  /** The form's method as the browser reads it; absent when the control is in no form or the read left it out. */
  formMethod?: 'get' | 'post';
  /** Whether the form holds a text area or an editable box. */
  formTextBox?: boolean;
  /** Whether the form is a search: a `role=search` form, or a search field in it. */
  formSearch?: boolean;
  /** The characters the form's text controls hold together, counted to 5000. */
  formChars?: number;
  /** Whether a text area or editable box anywhere on the page holds text. */
  pageTextBox?: boolean;
  /** The text of the form the control is in (its labels and button words); '' when it is in none or the read left it out. */
  formText?: string;
  /** Whether formText stopped short of the whole form; only an explicit false (the read saw all of it) counts as read. */
  formClipped?: boolean;
}

/** A name that only says yes or go on, and so takes whatever step the box or page around it is about. No name counts. */
const BARE_YES =
  /^(ok(ay)?|yes|yep|sure|confirm(ed)?|continue|next|submit|done|finish|complete|proceed|go|apply|agree|accept|i agree|i accept|place|got it|bestätigen|weiter|confirmer|continuer|valider|confirmar|continuar|conferma|avanti|bevestigen|doorgaan)\b/i;

export function isBareYes(name: string | undefined): boolean {
  const n = clean(name);
  return n === '' || BARE_YES.test(n);
}

/** Which step a dialog's text is about, or null. */
export function stepKindOfBox(text: string | undefined): StepKind | null {
  const t = clean(text);
  if (!t) return null;
  const bare = { pay: /\bpayment\b/i, buy: /\b(order|purchase)\b/i };
  return (['delete', 'pay', 'buy', 'send'] as const).find((k) => mentionsStep(k, t) || (k !== 'delete' && k !== 'send' && readingsOf(t).some((r) => bare[k].test(r)))) ?? null;
}

/** A name that signs the person up to be charged, which is the pay step on a page that takes payment and nothing elsewhere. */
const COMMITS_ON_PAY_PAGE = /^(subscribe|start\s+(my\s+|your\s+|the\s+)?(free\s+)?trial|try\s+(it\s+)?free|book(\s+(now|it|this))?|reserve(\s+now)?|get\s+started|join(\s+now)?|upgrade(\s+now)?)\b/i;
/** The commitments that name a charge outright, so they count at the start of any clause: "Read the terms and subscribe". */
const SIGNS_UP = /^(subscribe|start\s+(my\s+|your\s+|the\s+)?(free\s+)?trial|try\s+(it\s+)?free|book(\s+(now|it|this))?|reserve(\s+now)?)\b/i;

const hostOf = (url: string): string => {
  try {
    return new URL(url).host;
  } catch {
    return '';
  }
};

/** An action as the pause sees it. */
export interface StepAction {
  type: string;
  ref?: string;
  value?: string;
}

/** The control an action names, as the digest lists it. */
export interface StepTarget {
  role: string;
  name: string;
  href?: string;
}

/** Whether an action presses anything on the page at all. */
export function pressesPage(action: StepAction): boolean {
  return action.type === 'click' || action.type === 'submit' || action.type === 'select' || (action.type === 'fill' && pressesEnter(action.value));
}

/** A click on a field to type in presses nothing, whatever the field is called. */
const TYPED_INTO: ReadonlySet<string> = new Set(['textbox', 'searchbox']);

/** Whether the action is judged from the live page's read at all: every press of a control that is not a field. */
export function needsPressContext(action: StepAction, target: StepTarget): boolean {
  return pressesPage(action) && action.type !== 'select' && !(action.type === 'click' && TYPED_INTO.has(target.role));
}

/** Whether a failed read must ask: a submit or an Enter, and a bare yes that a box could be around. An ordinary click falls back to its name. */
export function mustReadPress(action: StepAction, target: StepTarget): boolean {
  if (!pressesPage(action) || action.type === 'select') return false;
  if (action.type !== 'click') return true;
  return stepKindOfName(target.name) === null && isBareYes(target.name);
}

/**
 * The step an action would take, or null when it takes none of the four.
 *
 * `context` is the live read for a submit, an Enter or a bare yes. `undefined` means the run has no way to read
 * (tests, and nothing else: the app always reads), so only the names in the digest are judged. `'unread'` means the
 * read was tried and failed, and a press that cannot be read is asked about.
 */
export function judgeStep(
  action: StepAction,
  page: { url: string; title: string; excerpt?: string; elements: readonly (StepTarget & { ref: string })[] },
  context?: PressContext | 'unread',
): StepAsk | null {
  if (action.type === 'navigate') {
    const kind = stepKindOfAddress(action.value);
    return kind ? { kind, control: '', host: hostOf(action.value ?? ''), by: 'address' } : null;
  }
  if (!pressesPage(action)) return null;
  const target = page.elements.find((e) => e.ref === action.ref);
  if (!target) return null;
  const host = hostOf(page.url);
  const ask = (kind: StepKind, control: string, by: StepBy): StepAsk => ({ kind, control: clean(control).slice(0, 60), host, by });

  if (action.type === 'select') {
    const chosen = stepKindOfName(action.value);
    return chosen ? ask(chosen, action.value ?? '', 'name') : null;
  }
  const click = action.type === 'click';
  if (click && TYPED_INTO.has(target.role)) return null;

  // An Enter typed into a field, or a submit from one, does not press the field: its own name is not what is pressed.
  const pressesTarget = click || !TYPED_INTO.has(target.role);
  const named = pressesTarget ? stepKindOfName(target.name) : null;
  if (named && !(named === 'buy' && plainOrderForm(click ? 'click' : 'submit', target.name, page, context))) return ask(named, target.name, 'name');
  // A click is judged by its own other labels here; a submit's labels belong to its default button, which is judged by its own name first below.
  const labelled = (): StepAsk | null => {
    // A form read as plain says "Submit order" in each of the control's own labels; those are the same words, not more of them.
    const own = click ? target.name : context && context !== 'unread' ? context.button : '';
    const plain = plainOrderForm(click ? 'click' : 'submit', own, page, context);
    const labels = context && context !== 'unread' ? context.words?.filter((w) => !(plain && PLAIN_ORDER_NAME.test(clean(w)))) : undefined;
    const viaLabel = labelStep(labels);
    if (!viaLabel) return null;
    return { ...ask(viaLabel.kind, click ? target.name : (context && context !== 'unread' ? context.button : ''), 'label'), label: clean(viaLabel.word).slice(0, 60) };
  };
  if (click) {
    const byLabel = labelled();
    if (byLabel) return byLabel;
  }
  if (click) {
    const linked = stepKindOfAddress(target.href);
    if (linked) return ask(linked, target.name, 'address');
  }
  if (context === 'unread') return ask('send', click ? target.name : '', 'unread');

  // What is pressed in the end: the control itself for a click, the form's default button otherwise.
  const pressed = click ? target.name : clean(context?.button) || (pressesTarget ? target.name : '');
  if (!click && context) {
    const button = stepKindOfName(context.button);
    if (button && !(button === 'buy' && plainOrderForm('submit', context.button, page, context))) return ask(button, context.button, 'name');
    const sentTo = stepKindOfAddress(context.buttonFormAction) ?? stepKindOfAddress(context.formAction);
    if (sentTo) return ask(sentTo, pressed, 'address');
    if (!pressed && (sendsMoney(context.formAction) || sendsMoney(context.buttonFormAction))) return ask('pay', '', 'page');
  }
  if (!click) {
    const byLabel = labelled();
    if (byLabel) return byLabel;
  }
  if (takesPayment(page) && readingsOf(pressed).some((t) => COMMITS_ON_PAY_PAGE.test(t) || splitClauses(t).some((c) => SIGNS_UP.test(c)))) return ask('pay', pressed, 'page');
  // The checkout backstop: a press that sends a form on a page that is a checkout by its card field, its payment frame or
  // its address. It is last, so it asks only where no rule above did.
  const live = context ?? null;
  const onCheckout = Boolean(live?.checkout) || checkoutAddress(page.url) || checkoutAddress(live?.formAction) || checkoutAddress(live?.buttonFormAction);
  const sends = click ? live?.clickSubmits === true : live?.formSubmits === true;
  const backstop = onCheckout && sends ? ask('pay', pressed, 'checkout') : null;
  if (!isBareYes(pressed)) return backstop;
  const boxed = stepKindOfBox(context?.box);
  if (boxed) return ask(boxed, pressed, 'box');
  if (takesPayment(page) || live?.checkout) return ask('pay', pressed, 'page');
  return backstop;
}

const DOING: Record<StepKind, string> = { pay: 'paying', buy: 'buying', send: 'sending', delete: 'deleting' };
const UNDONE: Record<StepKind, string> = { pay: 'Nothing has been charged.', buy: 'Nothing has been charged.', send: 'Nothing has been sent.', delete: 'Nothing has been deleted.' };

/** The card's words for one ask. No amount is named: the page's total is not something the run knows. */
export function wordStep(ask: StepAsk): { title: string; body: string; allow: string } {
  const at = ask.host ? ` at ${ask.host}` : '';
  const button = ask.control ? `the “${ask.control}” button` : 'sending a form';
  const next =
    ask.by === 'label'
      ? `The next step is ${ask.control ? `the “${ask.control}” button` : 'a control'}${at}. Another label on it reads “${ask.label}”.`
      : ask.by === 'checkout'
        ? ask.control
          ? `The next step is the “${ask.control}” button${at}. I stopped because this looks like a checkout page and this sends a form.`
          : `The next step sends a form${at}, and this looks like a checkout page.`
      : ask.by === 'address' && !ask.control
      ? `The next step opens an address${at} that looks like it is for ${DOING[ask.kind]}.`
      : ask.by === 'address'
        ? `The next step is ${button}${at}, which leads to an address for ${DOING[ask.kind]}.`
        : ask.by === 'dialog'
          ? `The next step is saying yes to a box${at} that says “${ask.control}”.`
        : ask.by === 'unread'
          ? `The next step sends a form${at} that I could not read first.`
          : ask.by === 'box'
            ? `The next step is ${button}${at}, in a box about ${DOING[ask.kind]}.`
            : ask.by === 'page'
              ? `The next step is ${button}${at}, on a page that takes payment.`
              : `The next step is ${button}${at}.`;
  const handBack = ask.handBack ? ` In the alpha, ${DOING[ask.kind]} is left to you.` : '';
  return { title: `I stopped before ${DOING[ask.kind]}`, body: `${next} ${UNDONE[ask.kind]}${handBack}`, allow: ask.handBack ? '' : `Let it ${ask.kind}` };
}

/** How a run that ended at the pause says so. Each is the `notice` of the run's last event. */
export const PAUSE_NOTICES = {
  mine: 'Stopped at the step you chose to finish yourself. Nothing was pressed.',
  timeout: 'Stopped at a step that needed your answer, and the time for this task ran out. Nothing was pressed.',
  nobody: 'Stopped at a step that needs a person’s answer, and there is no one to ask here. Nothing was pressed.',
  unjudged: 'Stopped at a step that could not be checked first. Nothing was pressed.',
} as const;

export function isPauseNotice(notice: string | undefined): boolean {
  return notice !== undefined && ((Object.values(PAUSE_NOTICES) as string[]).includes(notice) || isSiteNotice(notice));
}
