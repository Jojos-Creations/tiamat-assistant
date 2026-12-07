/** The strings of a turn as the request may carry them: what came from a page, cleaned of the app's phrases and tags. */

import type { TurnInput } from './prompt.js';
import type { AgentAction, DigestElement } from './types.js';
import type { PageText } from './page-text.js';
import { cleanExcerpt, cleanPageText as clean, stripTags } from './app-markers.js';
import { roleWord } from './digest-role.js';

const cleanText = (t: PageText): PageText => ({ title: clean(t.title), excerpt: cleanExcerpt(t.excerpt), ...(t.outline ? { outline: t.outline.map(clean) } : {}) });

/** A ref is written bare, so it is also kept to one line. */
const oneLine = (v: string): string => clean(v).replace(/\s+/g, ' ');

/** Every string field cleaned, so a field the writers start to show later is clean already. */
function cleanStrings<T extends object>(o: T): T {
  const out: Record<string, unknown> = { ...(o as Record<string, unknown>) };
  for (const [k, v] of Object.entries(o)) if (typeof v === 'string') out[k] = clean(v);
  return out as T;
}

const cleanElement = (e: DigestElement): DigestElement => ({ ...cleanStrings(e), ref: oneLine(e.ref), role: roleWord(clean(e.role)) });

const cleanAction = (a: AgentAction): AgentAction => ({ ...cleanStrings(a), ...(a.ref !== undefined ? { ref: oneLine(a.ref) } : {}) });

/**
 * The turn with every string that came from a page, a person's typing or an earlier run folded and stripped of tags
 * and app phrases. The run context is stripped of tags only: its own lines are the app's, written around page text.
 */
export function cleanTurn(turn: TurnInput): TurnInput {
  const elements = turn.digest.elements.map(cleanElement);
  const { title, excerpt, outline } = cleanText(turn.digest);
  const out: TurnInput = {
    ...turn,
    digest: { ...turn.digest, url: clean(turn.digest.url), title, excerpt, ...(outline ? { outline } : {}), elements },
    history: turn.history.map(cleanAction),
  };
  // The same list object means "nothing changed since the top", so a base that is the digest's list stays that list.
  if (turn.base) out.base = turn.base === turn.digest.elements ? elements : turn.base.map(cleanElement);
  if (turn.baseText) out.baseText = cleanText(turn.baseText);
  if (turn.lastError !== undefined) out.lastError = clean(turn.lastError);
  if (turn.note !== undefined) out.note = clean(turn.note);
  if (turn.look) out.look = { ...turn.look, ref: oneLine(turn.look.ref), name: clean(turn.look.name) };
  if (turn.screenshot) out.screenshot = { ...turn.screenshot, labels: turn.screenshot.labels.map((l) => ({ ...l, ref: oneLine(l.ref) })) };
  if (turn.openPages !== undefined) out.openPages = stripTags(turn.openPages);
  if (turn.recentRuns !== undefined) out.recentRuns = stripTags(turn.recentRuns);
  return out;
}
