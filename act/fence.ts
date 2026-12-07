/**
 * Page text and run context reach the model inside tags named with a random value the page never sees, and the app
 * strips every tag-shaped string out of that text first, so a page cannot close the fence and speak as the app.
 */

/** The random part of a turn's two tags. A new page tag with every new page base; one context tag for the run. */
export interface TurnTags {
  page: string;
  context: string;
}

/** 24 lower-case hex characters: the only shape a tag value may take, on the client and on the allowance server. */
export const TAG_VALUE = /^[0-9a-f]{24}$/;

/** A fresh tag value from the platform's random source (Node, Electron and Workers all have Web Crypto). */
export function newTag(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

/** `text` inside the `kind` tag. A short one-line value stays on its line; anything else gets lines of its own. */
export function fenced(kind: 'page' | 'context', tag: string, text: string, inline = false): string {
  const sep = inline ? '' : '\n';
  return `<${kind}-${tag}>${sep}${text}${sep}</${kind}-${tag}>`;
}
