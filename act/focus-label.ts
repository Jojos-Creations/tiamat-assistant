import type { ActionDigest, AgentAction } from './types.js';

const MAX_FOCUS_LABEL_CHARS = 200;

/**
 * What the person's phone panel should point at after `action`: the name of the element a click, fill or select
 * worked on, the heading a read asked for, or the answer a run finished with. Nothing for the actions that have no
 * place on the page (navigate, scroll, pin, stuck).
 */
export function focusLabelFor(action: AgentAction, digest: ActionDigest): string | undefined {
  let label: string | undefined;
  switch (action.type) {
    case 'click':
    case 'fill':
    case 'select':
    case 'submit':
    case 'look':
      label = digest.elements.find((e) => e.ref === action.ref)?.name;
      break;
    case 'read':
    case 'done':
      label = action.value;
      break;
    default:
      return undefined;
  }
  const clean = label?.replace(/\s+/g, ' ').trim().slice(0, MAX_FOCUS_LABEL_CHARS);
  return clean || undefined;
}
