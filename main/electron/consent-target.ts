/**
 * The consent guard's second check in the loop (addons/assistant/act/consent-deny.ts): judges a press by what the page reads say
 * (addons/assistant/main/electron/consent-reads.ts) and reads the stored consent a let-through click wrote. Loads without Electron: reads are deps.
 */
import type { WebContents } from 'electron';
import { judgeUnrecognisedPress, pickConsentLayer, type ConsentRead } from '../../act/consent-deny.js';
import type { ConsentVerdict } from '../../act/consent.js'; import { judgeSelectChoice, judgeSubmitPress } from '../../act/consent-form.js'; import { newTraces, tracesSayYes, type ConsentTrace } from '../../act/consent-traces.js';

/** The two reads the guard needs beyond the layer text: wired as `RunDeps.consentPress`. */
export interface ConsentPressReaders {
  read: (target: WebContents, ref: string) => Promise<ConsentRead>;
  traces: (target: WebContents) => Promise<ConsentTrace[]>;
}

type Readers = { consentPress?: ConsentPressReaders };

/**
 * Judges a press whose name did not answer yes: a click by its labels, Enter or submit by the form's default button, a
 * select by the chosen value. An unread press cannot be ruled out, so a failed read refuses. An allowed click in a consent layer is marked `watch`.
 */
export async function judgeOtherPress(d: Readers, target: WebContents, action: { type: string; ref?: string; value?: string }, name: string, acceptWhenNoReject: boolean, sites: Set<string>, url: string): Promise<ConsentVerdict> {
  if (!d.consentPress || !action.ref) return { kind: 'allow' };
  let read: ConsentRead;
  try {
    read = await d.consentPress.read(target, action.ref);
  } catch (err) {
    return { kind: 'refuse', reason: `refused: could not read what ${JSON.stringify(name)} belongs to (${err instanceof Error ? err.message : String(err)}), so it cannot be ruled out as accepting cookies for the person` };
  }
  const click = action.type === 'click';
  const verdict = click ? judgeUnrecognisedPress(read, acceptWhenNoReject) : action.type === 'select' ? judgeSelectChoice(read, action.value ?? '') : judgeSubmitPress(read, acceptWhenNoReject);
  if (verdict.kind === 'accept-and-clear') {
    try {
      sites.add(new URL(url).origin);
    } catch {
      return { kind: 'refuse', reason: `refused: the page has no web address (${url}) whose cookies could be cleared afterwards` };
    }
  }
  return click && verdict.kind === 'allow' && pickConsentLayer(read.layers) !== null && !read.structural ? { kind: 'allow', watch: true } : verdict;
}

/**
 * Runs a press; when the verdict says watch, reads the stored consent before and after and, if the click wrote a yes,
 * records the site to be cleared at run end and returns the notice for the person. Never fails the press itself.
 */
export async function watchedPress<T>(
  d: Readers,
  target: WebContents,
  verdict: ConsentVerdict,
  url: string,
  sites: Set<string>,
  press: () => Promise<T>,
): Promise<{ returned: T; notice?: string }> {
  const traces = d.consentPress?.traces;
  if (verdict.kind !== 'allow' || !verdict.watch || !traces) return { returned: await press() };
  const before = await traces(target).catch(() => null);
  const returned = await press();
  const after = before && (await traces(target).catch(() => null));
  if (!before || !after || !tracesSayYes(newTraces(before, after))) return { returned };
  try {
    sites.add(new URL(url).origin);
  } catch {
    return { returned };
  }
  return { returned, notice: `that click turned out to be a yes to cookies; this site's cookies and storage are cleared when the run ends.` };
}
