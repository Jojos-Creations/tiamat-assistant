/** What a submit or Enter at a control would press, for the pause before paying (addons/assistant/act/pay-step.ts). Only reads the page. */

import type { WebContents } from 'electron';
import type { PressContext } from '../../act/pay-step.js';
import { CONTROL_NAME_FNS } from './control-name.js';
import { PAUSE_WORDS_FN } from './pause-words.js';
import { CHECKOUT_FN } from './checkout-signal.js';
import { DEFAULT_SUBMIT_FN } from './default-submit.js';
import { FIND_BY_REF_FN } from './find-by-ref.js';
import { clipText, evalForRef, refArg } from './actuate-refs.js';
import { boundedAddress, DESTINATION_FN } from './press-destination.js';
import { boundedPost, postReadScript } from './press-post-read.js';

/** `kind` is what the press is: a click presses the control itself, a submit presses the form's first pressable submit button, an Enter the browser's default one. */
export async function pressContextOf(target: WebContents, ref: string, kind: 'click' | 'submit' | 'enter'): Promise<PressContext> {
  // A submit presses the form's default button: the first submit button it owns that can be pressed (sbSubmitButton).
  const script = `(() => {${FIND_BY_REF_FN}${CONTROL_NAME_FNS}${PAUSE_WORDS_FN}${CHECKOUT_FN}${DESTINATION_FN}${DEFAULT_SUBMIT_FN}
    const found = sbFindByRef(document, ${refArg(ref)}, 0, 0);
    if (!found) return JSON.stringify(null);
    const el = found.el;
    const text = (n) => ((n && (n.innerText || n.textContent)) || '').replace(/\\s+/g, ' ').trim();
    const form = el.form || (el.tagName === 'FORM' ? el : el.closest('form'));
    const submits = (b) => {
      const t = (b.getAttribute('type') || (b.tagName === 'BUTTON' ? 'submit' : '')).toLowerCase();
      return (b.tagName === 'BUTTON' || b.tagName === 'INPUT') && (t === 'submit' || t === 'image') && !b.disabled;
    };
    // A submit is judged by the button the same function picks to click it (addons/assistant/main/electron/default-submit.ts); an Enter, by the browser's own default (first submit in tree order, hidden or not).
    const button = sbSubmitButton(el, form, ${JSON.stringify(kind)} === 'enter');
    const name = button ? accessibleName(button) : '';
    let box = '';
    for (let n = el; n && n !== el.ownerDocument.body; n = n.parentElement || (n.getRootNode() && n.getRootNode().host) || null) {
      if (n.matches && n.matches('dialog[open], [role="dialog"], [role="alertdialog"], [aria-modal="true"]')) { box = text(n); break; }
    }
    const pausedEl = ${JSON.stringify(kind)} === 'click' ? el : button;
    const words = pausedEl ? pauseWords(pausedEl) : [];
    // A search form, or a field of type search, is searching rather than checking out, so its submit is not a step here.
    const search = (el.tagName === 'INPUT' && String(el.type).toLowerCase() === 'search') || !!el.closest('[role="search"]') || !!(form && form.closest('[role="search"]'));
    const clickSubmits = !!form && !search && (el.tagName === 'BUTTON' || el.tagName === 'INPUT') && submits(el);
    const formSubmits = !!form && !search;
    ${postReadScript(kind)}
    return JSON.stringify({ ...post, button: name, formText: form ? text(form) : '', formAction: sbFormAddress(form), buttonFormAction: sbAddress(${JSON.stringify(kind)} === 'click' ? (submits(el) ? el : null) : button, 'formaction'), box, words, checkout: sbCheckoutSignal(el.ownerDocument), clickSubmits, formSubmits });
  })();`;
  const raw = JSON.parse((await evalForRef(target, ref, script)) as string) as { button?: unknown; formAction?: unknown; buttonFormAction?: unknown; box?: unknown; words?: unknown; checkout?: unknown; clickSubmits?: unknown; formSubmits?: unknown; formText?: unknown } & Record<string, unknown> | null;
  if (raw === null) throw new Error(`ref ${ref} is no longer on the page`);
  // The page's world ran the script, so everything is bounded here: at most twelve words of 120 characters. A form text that reached its cut is flagged: its tail may hold the money notice.
  const words = Array.isArray(raw.words) ? raw.words.slice(0, 12).map((w) => clipText(w, 120)).filter(Boolean) : [];
  const checkout = raw.checkout === 'card' || raw.checkout === 'frame' ? raw.checkout : '';
  return { button: clipText(raw.button, 80), formAction: clipText(raw.formAction, 500), buttonFormAction: boundedAddress(raw.buttonFormAction), box: clipText(raw.box, 1500), words, checkout, clickSubmits: raw.clickSubmits === true, formSubmits: raw.formSubmits === true, ...boundedPost(raw), formText: clipText(raw.formText, 1500), formClipped: typeof raw.formText !== 'string' || raw.formText.length >= 1500 };
}
