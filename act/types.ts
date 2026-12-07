/**
 * The acting tier's closed vocabulary.
 *
 * Everything a model can propose fits in one flat shape with a fixed set of
 * `type`s — never a free-form command string, never new fields per type.
 * That flatness is deliberate: apply.ts's loop guard compares the whole
 * action ("same type + ref + value as the immediately preceding action"),
 * which only works because every action shares the same three fields.
 */

import type { ACTION_TYPE_LIST } from './action-types.js';
import type { DigestElement } from './digest-types.js'; import type { DigestOmitted } from './digest-omitted.js'; import type { DigestLinks } from './digest-links.js';

export type { DigestElement };

export type ActionType = (typeof ACTION_TYPE_LIST)[number];

export interface AgentAction {
  type: ActionType;
  /** Stable ref id of the target element, from the current digest. Required for click/fill/select/submit/look. */
  ref?: string;
  /** fill/select's new value, navigate's destination URL, scroll's direction, read's heading text, pin's note on what the page holds, or done's answer to a goal that asked to find/report something. Absent for click/submit/stuck. */
  value?: string;
  /**
   * 'human' when a person interacted directly with the shared, visible
   * `<webview>` mid-run (front-page-live-browsing-view) rather than the
   * model proposing it -- undefined/absent for every action the model
   * itself proposes, which is every action that existed before this field.
   * Additive-only: apply.ts's sameAction/type-union checks never read it, so
   * an agent-proposed action's own validation is unaffected either way; it
   * exists purely so history (see addons/assistant/main/electron/act-service.ts's
   * reportHumanAction) and claude.ts's own prompt-building can tell the two
   * apart.
   */
  actor?: 'human';
  /** A human fill in a password, card or one-time-code field: its value is withheld unless the run allows secrets. */
  secret?: boolean;
  /** The page a pin was taken on, set by the app: a model that pins several pages must not lose track of which is which. */
  at?: string;
}

/** What the model is shown each turn: the page's interactive surface, not its full content. */
export interface ActionDigest extends DigestOmitted, DigestLinks {
  url: string;
  title: string;
  /** Short text excerpt for context — not the page's full extracted content. */
  excerpt: string;
  /** The page's headings in order (text only), so the model can ask to read the section under one (the `read` action). */
  outline?: string[];
  elements: DigestElement[];
}
