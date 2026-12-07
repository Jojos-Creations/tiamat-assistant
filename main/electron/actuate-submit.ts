/** Submitting the form a ref belongs to, the way a person does. */

import type { WebContents } from 'electron';
import { DEFAULT_SUBMIT_FN } from './default-submit.js';
import { FIND_BY_REF_FN } from './find-by-ref.js';
import { clickRef, clipText, evalForRef, refArg } from './actuate-refs.js';

/**
 * Submits the form a ref belongs to by clicking its default submit button (through clickRef, so the cover check and the
 * real click path apply), because a page's own click handler on that button (a script that renders the result and stops
 * the reload) never runs for `form.requestSubmit()`. The button is the one the pay/delete/send guard judged
 * (`sbSubmitButton`, shared with addons/assistant/main/electron/actuate-press.ts). Only a form with no pressable submit button, or whose button
 * posts elsewhere than the form (formaction, formmethod, formtarget, formenctype), is submitted with `requestSubmit`: the
 * guards judged this submit by the form's own address, so the form goes where they looked. The guards judge the `submit`
 * action before it gets here, so they run on the same action whichever way it is carried out.
 */
export async function submitRef(target: WebContents, ref: string): Promise<void> {
  const script = `(() => {${FIND_BY_REF_FN}${DEFAULT_SUBMIT_FN}
    const found = sbFindByRef(document, ${refArg(ref)}, 0, 0);
    if (!found) return null;
    const el = found.el;
    const form = el.form || (el.tagName === 'FORM' ? el : el.closest('form'));
    const plain = (b) => !b.hasAttribute('formaction') && !b.hasAttribute('formmethod') && !b.hasAttribute('formtarget') && !b.hasAttribute('formenctype');
    const first = sbSubmitButton(el, form);
    const button = first && plain(first) ? first : null;
    if (button) {
      if (!button.hasAttribute('data-sb-ref')) {
        window.__sbActRefSeq = (window.__sbActRefSeq || 0) + 1;
        button.setAttribute('data-sb-ref', 'e' + window.__sbActRefSeq);
      }
      return JSON.stringify({ click: button.getAttribute('data-sb-ref') });
    }
    if (form && typeof form.requestSubmit === 'function') { form.requestSubmit(); return JSON.stringify({ done: true }); }
    if (typeof el.click === 'function') { el.click(); return JSON.stringify({ done: true }); }
    return JSON.stringify({ done: false });
  })();`;
  const json = (await evalForRef(target, ref, script)) as string | null;
  const result = json ? (JSON.parse(json) as { click?: string; done?: boolean }) : null;
  if (!result || (!result.click && !result.done)) throw new Error(`submit: ref ${ref} not found in the live page`);
  if (result.click) await clickRef(target, clipText(result.click, 40));
}
