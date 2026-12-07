/** buildDigest: the page digest the model reads each turn, with the blank-page and challenge-wall waits. */

import type { WebContents } from 'electron';
import type { ActionDigest } from '../../act/types.js';
import { clampDigest } from '../../act/digest.js';
import { mergeFrames, withoutKeep } from '../../act/frame-merge.js';
import { refInRange } from '../../act/refs.js';
import { RUN_GRANULARITY } from '../../act/address-provenance.js';
import { type FrameBoxes, frameCoverage, keepsFrameText, readFrameBoxes } from '../../act/frame-rule.js';
import { goalSites, siteOf } from '../../act/site-boundary.js';
import { currentGuarded } from './guarded-sites.js';
import { excerptScriptFor } from './digest-excerpt.js';
import { digestScriptFor } from './digest-script.js';
import { evalMain, SCRIPT_TIMEOUT_MS } from './frame-eval.js';
import { evalMainIsolated } from './frame-eval-isolated.js';
import { awaitHandoff, checkChallengeWall } from './actuate-walls.js';
import { framesToRead, hostOf, readFrame } from './actuate-frames.js';
import { sleep } from './sleep.js';

/**
 * The blank-page wall's own, much shorter ceiling. A login or a CAPTCHA is something a person can do; "this page is
 * empty" mostly is not, so waiting ten minutes on it only stalls the run. When it passes, the run ends with an error.
 */
let blankHandoffMaxWaitMs = 2 * 60 * 1000;

/** Test hook: shortens (or restores) the blank-page ceiling so a test does not wait two minutes. */
export function setBlankHandoffMaxWaitMs(ms: number): void {
  blankHandoffMaxWaitMs = ms;
}


/** A page that has shown the model nothing yet: no controls and next to no words. */
function nearlyEmpty(d: ActionDigest): boolean {
  return d.elements.length === 0 && d.excerpt.trim().length < 40;
}

/** Nothing at all: no title, no words, no controls. */
function fullyBlank(d: ActionDigest): boolean {
  return d.elements.length === 0 && d.excerpt.trim() === '' && d.title.trim() === '';
}

/** Whether the live document is an ordinary HTML page with a body and no embedded plugin content (a PDF viewer, a bare video and a bare image are not). */
const PAGE_KIND_SCRIPT = `(() => {
  const d = document;
  const html = /^(text\\/html|application\\/xhtml\\+xml)$/.test(d.contentType) && !!d.body;
  return JSON.stringify({ html, plugin: !!d.querySelector('embed, object, video, audio') });
})()`;

/** False for pages that are empty by nature: no address yet (about:blank, a redirect in between), a PDF or other non-HTML document, an embed. */
async function blankCouldBeWall(target: WebContents): Promise<boolean> {
  if (target.isDestroyed()) return false;
  const url = target.getURL();
  if (url === '' || url === 'about:blank') return false;
  try {
    const kind = JSON.parse((await evalMain(target, PAGE_KIND_SCRIPT)) as string) as { html?: boolean; plugin?: boolean };
    return kind.html === true && kind.plugin !== true;
  } catch {
    return false;
  }
}

/** The top document has been read as blank; it is a wall only when it could be one and every frame in it (a frameset's included) reads as blank too; a frame that cannot be read leaves the page unjudged, not blank. */
async function isBlankWall(target: WebContents): Promise<boolean> {
  if (!(await blankCouldBeWall(target))) return false;
  const reads = await Promise.all(framesToRead(target, true).map((frame) => readFrame(frame)));
  return reads.every((d) => d !== null && fullyBlank(d));
}

/** How long a page that has just loaded may take to fill in before an empty read is believed (bounded; the eval timeout still applies per read). */
const FILL_WAIT_MS = 2_500;
const FILL_POLL_MS = 250;
/** A page that is still blank after this much longer, once the load has finished, is handed to the person. */
const BLANK_SETTLE_MS = 1_000;

/** The elements the model was last shown on a page, by ref: what a ref meant when the live page has since re-rendered and lost it. */
export const shownRefs = new WeakMap<WebContents, Map<string, { role: string; name: string; frame?: string }>>();

/** What the top page said about its frames' boxes, kept beside the digest it came with and never in it. */
const boxesOf = new WeakMap<ActionDigest, FrameBoxes>();

/** How long the text step waits for the isolated world on a page that is still loading. */
const LOADING_TEXT_WAIT_MS = 3_000;

/** The page's controls from its own world, and its text from an isolated one: the page's script cannot reach the walk that decides what is visible. */
async function readTop(target: WebContents, goal: string | undefined, timeoutMs: number): Promise<ActionDigest> {
  const json: unknown = await evalMain(target, digestScriptFor(goal, false), timeoutMs);
  // The isolated world answers only once the page stops loading, unlike the top frame. A page that never does gets no
  // text, never the unfiltered text from the page's own world.
  const loading = !target.isDestroyed() && target.isLoading();
  let text: unknown = null;
  try {
    text = await evalMainIsolated(target, excerptScriptFor(goal), loading ? Math.min(timeoutMs, LOADING_TEXT_WAIT_MS) : timeoutMs);
  } catch (err) {
    if (!loading) throw err;
  }
  let parts: unknown = null;
  try {
    parts = typeof text === 'string' ? JSON.parse(text) : null;
  } catch {
    parts = null;
  }
  const clamped = clampDigest(json, target.isDestroyed() ? '' : target.getURL(), { parts });
  const digest = { ...clamped, elements: clamped.elements.filter((e) => refInRange(e.ref, null)) };
  boxesOf.set(digest, readFrameBoxes(json));
  return digest;
}

export async function buildDigest(target: WebContents, timeoutMs = SCRIPT_TIMEOUT_MS, goal?: string): Promise<ActionDigest> {
  await checkChallengeWall(target, timeoutMs);
  let top = await readTop(target, goal, timeoutMs);
  // A page that is still filling in (a single-page app that has drawn its shell, a page whose scripts have not run) reads
  // as empty or nearly so. Wait for it, a bounded while, and read again once it has something to say.
  if (nearlyEmpty(top) && !target.isDestroyed()) {
    const until = Date.now() + FILL_WAIT_MS;
    while (nearlyEmpty(top) && Date.now() < until && !target.isDestroyed()) {
      await sleep(FILL_POLL_MS);
      try {
        top = await readTop(target, goal, timeoutMs);
      } catch {
        // mid-navigation: try again until the wait is up
      }
    }
  }
  // Still nothing after the load and a settle: a page that gives a person nothing to read or click. That is a wall the
  // person has to look at (detection and hand-off only, never a way around it), not a blank page for the model to guess at.
  // Only an HTML page whose frames are empty too counts; a PDF, an about:blank and a page that is all frame are not blank.
  if (fullyBlank(top) && !target.isDestroyed() && (await blankCouldBeWall(target))) {
    if (target.isLoading()) await sleep(BLANK_SETTLE_MS);
    await sleep(BLANK_SETTLE_MS);
    top = await readTop(target, goal, timeoutMs);
    if (fullyBlank(top) && !target.isDestroyed() && (await isBlankWall(target))) {
      const outcome = await awaitHandoff(
        target,
        { kind: 'challenge', reason: 'the page is blank: no title, no text and no controls after it loaded' },
        async () => {
          const again = await readTop(target, goal, SCRIPT_TIMEOUT_MS);
          return !fullyBlank(again) || !(await isBlankWall(target));
        },
        blankHandoffMaxWaitMs,
      );
      if (outcome === 'timeout') {
        throw new Error(`the page stayed blank: no title, no text and no controls for ${Math.round(blankHandoffMaxWaitMs / 1000)} seconds after it loaded, so there is nothing to act on here`);
      }
      if (!target.isDestroyed()) top = await readTop(target, goal, timeoutMs);
    }
  }
  if (target.isDestroyed()) return { ...top, elements: top.elements.map(withoutKeep) };

  const reads = await Promise.all(framesToRead(target, nearlyEmpty(top)).map(async (frame) => ({ frame, digest: await readFrame(frame) })));
  const guarded = currentGuarded();
  const run = { granularity: RUN_GRANULARITY, guarded, current: siteOf(target.getURL(), RUN_GRANULARITY, guarded), named: new Set(goalSites(goal ?? '', RUN_GRANULARITY, guarded)) };
  const boxes = boxesOf.get(top) ?? { width: 0, height: 0, boxes: [] };
  const result = mergeFrames(top, reads.map(({ frame, digest }) => ({ host: hostOf(frame.url), digest, keepText: keepsFrameText({ url: frame.url, coverage: frameCoverage(boxes, frame.url) }, run) })));
  shownRefs.set(target, new Map(result.elements.map((e) => [e.ref, { role: e.role, name: e.name, ...(e.frame ? { frame: e.frame } : {}) }])));
  return result;
}
