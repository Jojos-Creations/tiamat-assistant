/**
 * The pause before posting: a press that would send text the run typed to a site where others may read it asks first,
 * on any site, even one the run may be on. The pay pause's words cover send, post, publish and tweet; this covers the
 * rest ("Submit", "Comment", "Reply", "Save", "Share") by what the press carries rather than by its name.
 * Judged from the same live read of the press as the pay pause, so it is pure and tested without a browser.
 */
import { pressesEnter } from './enter.js';
import { needsPressContext, type PressContext, type StepAction } from './pay-step.js';
import { postAsk, type PostAsk } from './site-step.js';
import type { ActionDigest } from './types.js';

/** A press carrying more typed text than this asks, whatever the form is. */
export const POST_TYPED_LIMIT = 30;
/** A search sent by GET may carry this much without asking. */
export const SEARCH_CHARS_LIMIT = 120;

const hostOf = (url: string | undefined): string => {
  try {
    return url ? new URL(url).host : '';
  } catch {
    return '';
  }
};

/**
 * The ask for a press that would post, or null. `typedChars` is what the run has typed so far. `context` is the live
 * read of the press; without one (tests, and nothing else) nothing is known about the form, so nothing is asked.
 *
 * A press of a form asks when the form holds a text area or editable box, or the form or the run holds more than
 * `POST_TYPED_LIMIT` characters. A search does not: a GET form with no text area and at most `SEARCH_CHARS_LIMIT`
 * characters, or a form marked as one with no text area and at most `POST_TYPED_LIMIT`. A click outside any form asks
 * when the run has typed and the page holds a text area or editable box with text, since such a button posts from a script.
 */
export function judgePost(action: StepAction, digest: Pick<ActionDigest, 'url' | 'elements'>, context: PressContext | 'unread' | undefined, typedChars: number): PostAsk | null {
  if (!context || context === 'unread') return null;
  const target = digest.elements.find((e) => e.ref === action.ref);
  if (!target || !needsPressContext(action, target)) return null;
  const click = action.type === 'click';
  const inForm = context.formAction !== '';
  const here = hostOf(digest.url);
  if (inForm) {
    const presses = click ? context.clickSubmits === true : action.type === 'submit' || pressesEnter(action.value) ? context.formSubmits === true : false;
    if (!presses) return null;
    const chars = context.formChars ?? 0;
    const quiet = context.formTextBox !== true && (context.formMethod === 'get' ? chars <= SEARCH_CHARS_LIMIT : context.formSearch === true && chars <= POST_TYPED_LIMIT);
    if (quiet) return null;
    const asks = context.formTextBox === true || chars > POST_TYPED_LIMIT || typedChars > POST_TYPED_LIMIT;
    return asks ? postAsk(hostOf(context.buttonFormAction) || hostOf(context.formAction) || here) : null;
  }
  return click && typedChars > 0 && context.pageTextBox === true ? postAsk(here) : null;
}
