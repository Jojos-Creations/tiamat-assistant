/**
 * A page's title, excerpt and outline ride in the message's opening block with its element list, so a later turn on
 * the same page reads them from the prompt cache too. They are sent again only when they differ from that block.
 */

import type { ActionDigest, DigestElement } from './types.js';
import { pageBase, type PageBase } from './element-delta.js';
import { PROMPT_LINES as L } from './app-markers.js';
import { newTag, type TurnTags } from './fence.js';

export interface PageText {
  title: string;
  excerpt: string;
  outline?: string[];
}

/** The page a turn is described against: its first element list, the text read with it, and the run's fence tags. */
export interface TurnBase extends PageBase { text: PageText; tags: TurnTags }

export const pageText = (d: Pick<ActionDigest, 'title' | 'excerpt' | 'outline'>): PageText => ({ title: d.title, excerpt: d.excerpt, ...(d.outline?.length ? { outline: d.outline } : {}) });

/** `wrap` fences the page-written part; it leaves the text as it is when the turn has no tags. */
type Wrap = (text: string) => string;
const asIs: Wrap = (t) => t;

function render(t: PageText, wrap: Wrap): string[] {
  const lines = [`${L.title} ${t.title}`, `${L.excerpt} ${t.excerpt}`];
  if (t.outline?.length) lines.push(`${L.outline} ${t.outline.map((h) => JSON.stringify(h)).join(' | ')}`);
  return [wrap(lines.join('\n'))];
}

/** The opening block's text lines: the page as first read. */
export const pageTextBlock = (t: PageText, wrap = asIs): string => [L.firstRead, ...render(t, wrap)].join('\n');

/** What a turn says about the page's text: nothing new while it matches the opening block, else the text as it is now. */
export function pageTextLines(base: PageText, now: PageText, wrap = asIs): string[] {
  const same = base.title === now.title && base.excerpt === now.excerpt && JSON.stringify(base.outline ?? []) === JSON.stringify(now.outline ?? []);
  return same ? [L.textSame] : [L.textChanged, ...render(now, wrap)];
}

/** The base for this turn (pageBase), with the text read when that base was taken; a new base gets a new page tag. */
export function turnBase(prev: TurnBase | undefined, digest: ActionDigest): TurnBase {
  const base = pageBase(prev, digest.url, digest.elements);
  return base === prev ? prev : { ...base, text: pageText(digest), tags: { page: newTag(), context: prev?.tags.context ?? newTag() } };
}

/** What a caller passes on with a turn: the base's elements, text and tags, as the options of proposeAction name them. */
export const baseOptions = (b: TurnBase): { base: DigestElement[]; baseText: PageText; tags: TurnTags } => ({ base: b.elements, baseText: b.text, tags: b.tags });
