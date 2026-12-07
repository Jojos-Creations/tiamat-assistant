/**
 * Validate a proposed action before it ever touches a real page. The model is never trusted, only checked: the type
 * is in the closed union, any ref it targets is present in THIS turn's digest (not a stale one from a page that has
 * since changed), and it is not a verbatim repeat of the immediately preceding action (the loop guard).
 */
import { ACTION_TYPES, canLookAt, checkWidgetAction, digestKey, REF_REQUIRED, sameAction } from './action-limits.js';
import type { ActionDigest, AgentAction } from './types.js';

export interface ApplyResult {
  ok: boolean;
  reason: string;
  /** Set when the run ends instead of the model trying again: what the person is told. */
  stop?: string;
}
/** The run's address check (address-provenance.ts): a refusal, or null when the action's addresses pass. */
export type AddressCheck = (action: AgentAction) => ApplyResult | null;

const fail = (reason: string): ApplyResult => ({ ok: false, reason });

export function applyAction(
  action: AgentAction,
  digest: ActionDigest,
  previous: AgentAction | null,
  /** The page the previous action was proposed against, as digestKey() read it; absent means "assume unchanged". */
  previousKey?: string,
  addresses?: AddressCheck,
): ApplyResult {
  if (!ACTION_TYPES.has(action.type)) return fail(`unknown action type: ${action.type}`);
  const refused = addresses?.(action); if (refused) return refused;

  if (previous && sameAction(action, previous) && (previousKey === undefined || previousKey === digestKey(digest))) {
    return fail('repeated identical action — loop guard');
  }

  const widget = checkWidgetAction(action, digest); if (widget) return widget;
  if (REF_REQUIRED.has(action.type)) {
    if (!action.ref) return fail(`${action.type} requires a ref`);
    const el = digest.elements.find((e) => e.ref === action.ref);
    if (!el) return fail(`stale ref: ${action.ref} not in current digest`);
    if (action.type === 'look') {
      if (!canLookAt(el)) return fail(`look needs an image, a chart or a link marked picture; ref ${action.ref} is a ${el.role}`);
    } else if (!el.enabled) return fail(`ref ${action.ref} is disabled`);
  }

  if (action.type === 'read' && !action.value?.trim()) return fail('read requires the text of a heading from the page outline');

  if (action.type === 'pin' && !action.value?.trim()) return fail('pin requires a note saying what this page holds');

  if (action.type === 'navigate') {
    if (!action.value) return fail('navigate requires a destination URL');
    // Page text reaches the prompt, so an injected page must not be able to send the signed-in panel to file: or a custom scheme.
    if (!URL.canParse(action.value)) return fail(`navigate target is not an absolute URL: ${action.value}`);
    const protocol = new URL(action.value).protocol;
    if (protocol !== 'http:' && protocol !== 'https:') return fail(`navigate only goes to http(s) URLs, not ${protocol}`);
  }

  return { ok: true, reason: 'valid' };
}
