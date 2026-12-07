/** The run's private pages (addons/assistant/act/private-page.ts): the current page's rules and the pages shown. One run at a time, so one slot. */

import {
  hidePrivateDigest,
  hidePrivateText,
  privatePageKey,
  privateRulesFor,
  withNamesFrom,
  type PrivateMark, type PrivatePattern, type PrivateRules,
} from '../../act/private-page.js';
import { SECRET_VALUE } from '../../act/secrets.js';
import { typedAmountMayShow } from '../../act/typed-amount.js';
import { goalNeedsMoney } from '../../act/private-loosen.js'; export { PRIVATE_NO_SCREENSHOT } from '../../act/private-page.js';
import type { ActionDigest } from '../../act/types.js';

/** The page the run is on, when it reads as private and the person has not shown it; else null. And the pages shown. */
let rules: PrivateRules | null = null, shown = new Set<string>(), moneyGoal = false, fieldNames = new Map<string, string>(), sawPrivate = false;

/** A new run: nothing is shown and no page has been read; `goal` says whether the task needs money figures. */
export const startPrivate = (goal?: string): void => void ((rules = null), (shown = new Set()), (sawPrivate = false), (moneyGoal = goalNeedsMoney(goal)));

/** The person's choice from the task's note: the Assistant reads the page at `url` in full from its next step to the run's end. */
export function showPrivatePage(url: unknown): void {
  if (typeof url === 'string' && url) shown.add(privatePageKey(url));
}

/** `read` as the model gets it, the summary the person's side is told, and the page's links, which neither gets; remembers the page's rules for the step's other reads. */
export function forModel({ links = [], ...read }: ActionDigest): { digest: ActionDigest; read: ActionDigest; links: string[]; summary: { url: string; title: string; elementCount: number; private?: PrivateMark } } {
  const found = privateRulesFor(read, { moneyGoal });
  const isShown = found !== null && shown.has(privatePageKey(read.url));
  sawPrivate ||= found !== null, rules = found && !isShown ? found : null, fieldNames = new Map(read.elements.map((e) => [e.ref, e.name]));
  const digest = rules ? hidePrivateDigest(read, rules) : read;
  return {
    digest, read, links,
    summary: { url: read.url, title: read.title, elementCount: read.elements.length, ...(found ? { private: { kind: found.kind, shown: isShown, ...(rules ? { title: digest.title } : {}) } } : {}) },
  };
}

/** What a look or a screenshot of the current page blacks out besides the usual personal text. */
export const privatePatterns = (): readonly PrivatePattern[] | undefined => rules?.patterns;

/** Text from the current page that reaches the model outside the digest (a read section, an address the person went to), hidden when the page is. */
export const hideFromPage = <T extends string | undefined | null>(text: T): T =>
  !rules || !text || text === SECRET_VALUE ? text : (hidePrivateText(text, withNamesFrom(rules, text)) as T);

/** What a person typed or chose on the current page: all hidden while the page is, since a typed name or amount has no label to find. */
export const hideTyped = <T extends string | undefined | null>(text: T, ref?: string): T => (rules && text && text !== SECRET_VALUE && !typedAmountMayShow(rules.amountsShown, text, fieldNames.get(ref ?? '')) ? ('[hidden]' as T) : text);

/** A consent verdict whose reason the model reads, with the page's private values hidden in it. */
export const hideVerdict = <V extends { kind: string; reason?: string }>(v: V): V => (v.reason ? { ...v, reason: hideFromPage(v.reason) } : v);

/** Whether any page this run read was judged private, shown or not: once true, its screens are not recorded. */
export const runSawPrivatePage = (): boolean => sawPrivate;
