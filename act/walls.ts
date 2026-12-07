/**
 * Detect a login wall or a CAPTCHA/bot-check wall with code, never by asking
 * the model — see plans/records/act-wall-detection-and-handoff.md.
 *
 * Two layers, wired in from addons/assistant/main/electron/actuate.ts:
 *
 *  - Layer A (`detectLoginWall`) runs once, before the acting loop's first
 *    turn (actuate.ts's `navigate`, the only place act-service.ts calls it —
 *    every mid-loop navigation goes through a direct `win.loadURL` inside
 *    `executeAction` instead, so this genuinely only ever fires pre-loop).
 *    It is handed a document produced by a plain, code-only fetch through the
 *    session's own cookies — the same shape src/extract/index.ts's `read()`
 *    already produces, including its hard-block callout ("403 Forbidden") on
 *    a failed fetch, reused unmodified here rather than reinvented. Four
 *    signals, each mechanical: that hard-block callout text; a password
 *    field sitting inside a `<form>` in the raw HTML (checked against the raw
 *    HTML on purpose — src/extract/clean.ts's takeInventory deliberately
 *    drops login/signin-signature forms from the extracted document's own
 *    omissions, so the reduced SimpleDocument alone can never answer this);
 *    thin extracted content next to sign-in text with no signed-in account
 *    marker; or a landed URL path that is itself a login route.
 *
 *  - Layer B (`CHALLENGE_MARKER_SCRIPT` / `interpretChallengeMarker`) runs on
 *    every turn, inside the live loop (actuate.ts's `buildDigest`) — a small
 *    script injected into the live page that looks for known CAPTCHA/
 *    challenge vendor fingerprints (reCAPTCHA, hCaptcha, Cloudflare
 *    Turnstile), a drawn frame whose src or name says captcha, a page title
 *    that is wholly a bot-check title ("Just a moment...", "Checking your
 *    browser..."), "verify you are human" text anywhere in the body, or a
 *    drawn button or checkbox whose whole name is "I am human", "I'm not a
 *    robot" or "Press and hold".
 *
 * Neither layer — nor anything reachable from addons/assistant/main/electron/actuate.ts — ever
 * references a CAPTCHA or challenge widget's own submit control.
 * CHALLENGE_MARKER_SCRIPT (challenge-marker.ts) is the entire challenge-facing surface, and
 * it only ever *reads* (querySelector, innerText); it never calls `.click()`
 * or `.submit()`, never dispatches an event, and never assigns to anything
 * it finds. That absence is architectural, not a prompt instruction — see
 * the plan's Online insights for the documented, sourced reason a model's
 * own "never solve a CAPTCHA" policy was judged insufficient on its own.
 */

import type { Block, Inline, SimpleDocument } from '../host-types.js';

/** 'blocked' is a destination a blocklist refused; unlike the other two, a person cannot clear it by acting on the page. */
export type WallKind = 'login' | 'challenge' | 'blocked';

/** Which Layer A rule fired: a hard 401/403 block, a password form, a thin page with sign-in text, or a login route. */
export type LoginSignal = 'hard-block' | 'password-form' | 'thin' | 'login-path';

export interface WallDetection {
  kind: WallKind;
  reason: string;
  /** Set on a Layer A login wall: the rule that fired, so a caller can tell a weak signal from a certain one. */
  signal?: LoginSignal;
}

/**
 * src/extract/index.ts's fetchHtml throws `"${status} ${statusText}"` on a
 * non-ok response (e.g. "403 Forbidden", "401 Unauthorized") — that message
 * is reproduced verbatim in the callout addons/assistant/main/electron/actuate.ts builds on a
 * failed wall-check fetch. Only 401/403-shaped failures count as a hard
 * block; anything else (DNS failure, timeout, wrong content-type) is a real
 * error a human hand-off cannot fix, and must not hang the run waiting for
 * one.
 */
const HARD_BLOCK_PATTERN = /\b(401|403|forbidden|unauthorized|access denied)\b/i;

/**
 * A password field living inside a `<form>` in the raw HTML — the one shape
 * a login page reliably has that src/extract/clean.ts's chrome-stripping
 * never preserves (see the file header above). Bounded lookahead so one
 * unclosed `<form>` on a huge page can't turn this into a quadratic scan.
 */
const LOGIN_FORM_PATTERN =
  /<form\b[^>]*>[\s\S]{0,4000}?<input[^>]+type\s*=\s*["']?password["']?[\s\S]{0,4000}?<\/form>/i;

/** Sign-in language a thin, mostly-empty page uses to ask for a session. */
const SIGN_IN_TEXT_PATTERN = /\b(sign[\s-]?in|log[\s-]?in)\b/i;

/** A page this short is a wall or an error, never real content — the same order of magnitude as render.ts's own shell check. */
const THIN_CONTENT_CHARS = 200;

/** A landed URL (post-redirect) whose path alone says "this is the login route". */
const LOGIN_PATH_PATTERN = /\/(login|log-in|signin|sign-in|auth)(\/|$|\?)/i;

function inlineText(inlines: Inline[]): string {
  return inlines.map((i) => ('text' in i ? i.text : '')).join(' ');
}

function blockText(block: Block): string {
  switch (block.type) {
    case 'heading':
      return block.text;
    case 'paragraph':
      return inlineText(block.inlines);
    case 'list':
      return block.items.map((item) => inlineText(item.inlines)).join(' ');
    case 'table':
      return block.rows.flat().join(' ');
    case 'code':
      return block.text;
    case 'quote':
      return inlineText(block.inlines);
    case 'figure':
      return block.alt;
    case 'callout':
      return inlineText(block.inlines);
    case 'entries':
      return block.items.map((entry) => `${entry.title} ${entry.snippet ?? ''}`).join(' ');
    case 'divider':
      return '';
  }
}

function calloutText(doc: SimpleDocument): string {
  return doc.blocks
    .filter((b) => b.type === 'callout')
    .map(blockText)
    .join(' ');
}

function allVisibleText(doc: SimpleDocument): string {
  const blocksText = doc.blocks.map(blockText).join(' ');
  const accountText = doc.account.items.map((item) => item.label).join(' ');
  return `${blocksText} ${accountText}`;
}

function totalTextLength(doc: SimpleDocument): number {
  return doc.blocks.reduce((sum, b) => sum + blockText(b).length, 0);
}

export interface LoginWallCheckInput {
  /**
   * The page reached via a plain, code-only fetch through the session's own
   * cookies — src/extract/index.ts's own reduced document shape, including
   * its hard-block callout on a failed fetch.
   */
  doc: SimpleDocument;
  /** The raw HTML behind `doc`; empty when the fetch itself failed (the hard-block case already covers that failure via `doc`'s callout). */
  html: string;
  /** The window's post-redirect URL, not the URL originally requested. */
  landedUrl: string;
}

/** Layer A: see the file header. Checks are ordered cheapest-and-most-certain first; the first match wins. */
export function detectLoginWall(input: LoginWallCheckInput): WallDetection | null {
  const { doc, html, landedUrl } = input;

  const callout = calloutText(doc);
  if (HARD_BLOCK_PATTERN.test(callout)) {
    return { kind: 'login', reason: `hard block: ${callout.trim()}`, signal: 'hard-block' };
  }

  if (LOGIN_FORM_PATTERN.test(html)) {
    return { kind: 'login', reason: 'a password field inside a <form> in the fetched page', signal: 'password-form' };
  }

  const text = allVisibleText(doc);
  if (totalTextLength(doc) < THIN_CONTENT_CHARS && SIGN_IN_TEXT_PATTERN.test(text) && !doc.account.signedIn) {
    return { kind: 'login', reason: 'thin page with sign-in text and no signed-in account marker', signal: 'thin' };
  }

  let path = landedUrl;
  try {
    path = new URL(landedUrl).pathname;
  } catch {
    /* landedUrl wasn't a parseable absolute URL — fall back to matching the whole string */
  }
  if (LOGIN_PATH_PATTERN.test(path)) {
    return { kind: 'login', reason: `landed URL path looks like a login route: ${path}`, signal: 'login-path' };
  }

  return null;
}

/**
 * The resume signal for a Layer A login wall: the password field is gone
 * AND src/extract/navigation.ts's own signed-in marker (`account.signedIn`,
 * built from its `SIGNED_IN_PATTERN`) is present — reused unmodified as the
 * plan requires, never a new heuristic invented for this entry.
 */
export function isLoginWallCleared(html: string, doc: SimpleDocument): boolean {
  return !LOGIN_FORM_PATTERN.test(html) && doc.account.signedIn;
}
