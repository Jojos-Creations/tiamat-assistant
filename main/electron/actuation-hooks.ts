/**
 * The driver's navigation events, judged before a request goes. They are synchronous, so a move that needs the person
 * is stopped here and recorded by the run (addons/assistant/main/electron/act-nav-hooks.ts); only a run that holds the window judges anything.
 */
import type { WebContents } from 'electron';
import { isWebUrl } from '../../host-lib.js';
import type { PageMove } from './act-nav-hooks.js';

/** Decides a move the page makes by itself before its request goes: true lets it through, false stops it. */
export type NavGuard = (move: PageMove) => boolean;

const guards = new WeakMap<object, NavGuard>();

/** Judges the moves `contents` makes by itself for as long as a run holds it. Returns the release. */
export function guardNavigation(contents: object, guard: NavGuard): () => void {
  guards.set(contents, guard);
  return () => {
    if (guards.get(contents) === guard) guards.delete(contents);
  };
}

type FrameDetails = { url: string; isMainFrame: boolean; frame?: { url: string } | null; initiator?: { processId: number; routingId: number } | null };

export function hookNavigation(contents: Pick<WebContents, 'on' | 'getURL'> & { mainFrame?: { processId: number; routingId: number } }): void {
  const judge = (event: { preventDefault: () => void }, move: () => PageMove): void => {
    const guard = guards.get(contents);
    if (guard && !guard(move())) event.preventDefault();
  };
  contents.on('will-navigate', (event, url) => {
    if (!isWebUrl(url)) event.preventDefault();
    else judge(event, () => ({ kind: 'navigate', url, from: contents.getURL() }));
  });
  // A redirect of the main frame: preventing it stops the whole navigation, so no request reaches the next site.
  contents.on('will-redirect', (event) => {
    const { url, isMainFrame } = event as unknown as FrameDetails;
    if (isMainFrame && isWebUrl(url)) judge(event, () => ({ kind: 'redirect', url, from: contents.getURL() }));
  });
  // The main frame's own moves arrive as will-navigate. A frame that already holds a page and is steered by the main
  // frame (a form posting into it) is judged; a frame with no page yet is the page loading its own content.
  contents.on('will-frame-navigate', (event) => {
    const { url, isMainFrame, frame, initiator } = event as unknown as FrameDetails;
    if (isMainFrame || !isWebUrl(url)) return;
    const main = contents.mainFrame;
    const steered = Boolean(frame && frame.url !== '' && initiator && main && initiator.processId === main.processId && initiator.routingId === main.routingId);
    judge(event, () => ({ kind: 'frame', url, from: contents.getURL(), steered }));
  });
}
