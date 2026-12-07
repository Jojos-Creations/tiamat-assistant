/**
 * The consent guard of one acting run (addons/assistant/act/consent.ts), asked before an action reaches the page. It judges what the
 * action presses, not only the ref's name: a control whose name answers yes, a select's chosen value, an Enter, submit
 * or select in a banner (by the form's default button or the chosen value), and any click in a consent layer (addons/assistant/main/electron/consent-target.ts).
 * An accept the setting allows records the site for clearing at run end.
 */
import type { WebContents } from 'electron';
import { judgeConsentClick, judgeConsentLayerPress, judgeConsentSelect, planConsentPress, type ConsentContext, type ConsentVerdict } from '../../act/consent.js';
import type { ActionDigest, AgentAction } from '../../act/types.js';
import type { RunDeps } from './act-run-types.js'; import { judgeOtherPress } from './consent-target.js';

export function createConsentJudge(d: Pick<RunDeps, 'consentContext' | 'consentPress' | 'acceptCookiesWhenNeeded'>, target: WebContents, consentSites: Set<string>) {
  return async (action: AgentAction, digest: ActionDigest): Promise<ConsentVerdict> => {
    if (!action.ref || !d.consentContext) return { kind: 'allow' };
    const el = digest.elements.find((e) => e.ref === action.ref);
    if (!el) return { kind: 'allow' };
    const plan = planConsentPress(action, el);
    if (plan.kind === 'none') return action.type === 'click' ? judgeOtherPress(d, target, action, el.name, d.acceptCookiesWhenNeeded?.() === true, consentSites, digest.url) : { kind: 'allow' };
    let context: ConsentContext | null;
    try {
      context = await d.consentContext(target, action.ref);
    } catch (err) {
      return {
        kind: 'refuse',
        reason: `refused: could not read what ${JSON.stringify(el.name)} belongs to (${err instanceof Error ? err.message : String(err)}), so it cannot be ruled out as accepting cookies for the person`,
      };
    }
    const setting = d.acceptCookiesWhenNeeded?.() === true;
    const how = action.type === 'submit' ? 'submitting this form' : 'pressing Enter here';
    let verdict: ConsentVerdict;
    if (action.type === 'select' && plan.kind === 'layer') {
      verdict = judgeConsentSelect(action.value ?? '', context, false);
    } else if (action.type === 'select' && plan.kind === 'control' && plan.name === action.value) {
      // A choice is never an accept the setting waves through: the dropdown is itself a way to choose otherwise.
      verdict = judgeConsentSelect(plan.name, context, true);
    } else if (plan.kind === 'control') {
      verdict = judgeConsentClick(plan.name, context, setting, plan.name === el.name ? undefined : how);
    } else {
      verdict = judgeConsentLayerPress(context, setting, how);
    }
    if (verdict.kind === 'accept-and-clear') {
      try {
        consentSites.add(new URL(digest.url).origin);
      } catch {
        return { kind: 'refuse', reason: `refused: the page has no web address (${digest.url}) whose cookies could be cleared afterwards` };
      }
    }
    return verdict.kind === 'allow' && plan.kind === 'layer' ? judgeOtherPress(d, target, action, el.name, setting, consentSites, digest.url) : verdict;
  };
}
