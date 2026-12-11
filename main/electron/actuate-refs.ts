/** Acting on one ref: where it is, then click, fill, select, submit and scroll. */

import { BrowserWindow, type WebContents, type WebFrameMain } from 'electron';
import { coveredMessage, COVER_INFO_FN } from './cover-info.js';
import { FIND_BY_REF_FN } from './find-by-ref.js';
import { evalIn, evalMain } from './frame-eval.js';
import { frameForRef, FRAME_TIMEOUT_MS, hostOf, sameUrl } from './actuate-frames.js';
import { SCRIPT_CLICK_BODY, SCRIPT_FILL_BODY, scriptInput } from './script-input.js';
import { sleep } from './sleep.js';

/** ref values are always our own "e<n>" tokens minted by DIGEST_SCRIPT above — this is a safely-escaped literal, not untrusted page input. */
export function refArg(ref: string): string {
  return JSON.stringify(ref);
}


/** Runs a ref-directed script in the frame that owns the ref: the top page unless the ref was minted in a frame the page cannot read. */
export function evalForRef(target: WebContents, ref: string, script: string): Promise<unknown> {
  const frame = frameForRef(target, ref);
  return frame ? evalIn(frame, script) : evalMain(target, script);
}

/** The iframes of one document, in tree order, with the top-left of each one's content in that document's viewport. */
const IFRAME_LIST_SCRIPT = `(() => {
  const out = [];
  const visit = (root) => {
    for (const el of root.querySelectorAll('*')) {
      if (el.tagName === 'IFRAME') {
        const r = el.getBoundingClientRect();
        const style = getComputedStyle(el);
        out.push({
          src: el.hasAttribute('srcdoc') ? 'about:srcdoc' : el.src || 'about:blank',
          x: r.left + el.clientLeft + (parseFloat(style.paddingLeft) || 0),
          y: r.top + el.clientTop + (parseFloat(style.paddingTop) || 0),
        });
      }
      if (el.shadowRoot) visit(el.shadowRoot);
    }
  };
  visit(document);
  return JSON.stringify(out);
})();`;

/**
 * Where a frame's viewport sits in the top page's viewport, found by walking up through each parent's
 * iframe elements. A click is placed in the top page's coordinates; the frame only knows its own.
 */
async function frameOffset(frame: WebFrameMain): Promise<{ x: number; y: number }> {
  const parent = frame.parent;
  if (!parent) return { x: 0, y: 0 };
  const above = await frameOffset(parent);
  const list = JSON.parse((await evalIn(parent, IFRAME_LIST_SCRIPT, FRAME_TIMEOUT_MS)) as string) as { src: string; x: number; y: number }[];
  const siblings = parent.frames;
  let mine: { x: number; y: number } | undefined;
  if (list.length === siblings.length) {
    // Frames are created in document order, so the n-th frame is the n-th iframe element.
    mine = list[siblings.indexOf(frame)];
  } else {
    const sameSrc = list.filter((l) => sameUrl(l.src, frame.url));
    mine = sameSrc[siblings.filter((f) => sameUrl(f.url, frame.url)).indexOf(frame)];
  }
  if (!mine) throw new Error(`could not tell where the frame ${hostOf(frame.url)} sits on the page`);
  return { x: above.x + mine.x, y: above.y + mine.y };
}

type CoverInfo = { covered: string; closeRef?: string; closeName?: string };

/** The covered refs each page last refused a click on, so a second try at the same one is told plainly that it will not work. */
const lastCovered = new WeakMap<WebContents, string>();

export async function elementRect(
  target: WebContents,
  ref: string,
): Promise<{ x: number; y: number } | CoverInfo | null> {
  // A click lands where the element is on screen, so one below the fold has to be brought into view first.
  const script = `(() => {${FIND_BY_REF_FN}${COVER_INFO_FN}
    const found = sbFindByRef(document, ${refArg(ref)}, 0, 0);
    if (!found) return null;
    found.el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
    // The scroll can move the element's iframe too, so its frame offset is measured again after it.
    const moved = sbFindByRef(document, ${refArg(ref)}, 0, 0) || found;
    const r = moved.el.getBoundingClientRect();
    const doc = moved.el.ownerDocument;
    const view = doc.defaultView;
    // Only the part of the element a person can see: inside the window, and inside any scrolling or clipping box it sits in.
    let box = { l: r.left, t: r.top, r: r.right, b: r.bottom };
    const clip = (c) => { box = { l: Math.max(box.l, c.left), t: Math.max(box.t, c.top), r: Math.min(box.r, c.right), b: Math.min(box.b, c.bottom) }; };
    clip({ left: 0, top: 0, right: view.innerWidth, bottom: view.innerHeight });
    for (let n = sbParent(moved.el); n && n.nodeType === 1 && !/^(BODY|HTML)$/.test(n.tagName); n = sbParent(n)) {
      const cs = getComputedStyle(n);
      if (/(auto|scroll|hidden|clip)/.test(cs.overflow + cs.overflowX + cs.overflowY)) clip(n.getBoundingClientRect());
    }
    const seeing = box.r > box.l && box.b > box.t;
    if (!seeing) box = { l: r.left, t: r.top, r: r.right, b: r.bottom };
    const w = box.r - box.l;
    const h = box.b - box.t;
    // The point that gets clicked must show this element, not a banner or panel laid over it. Look through
    // shadow roots to the element actually drawn there, then try a grid of points across the visible part.
    const drawnAt = (x, y) => {
      let hit = doc.elementFromPoint(x, y);
      while (hit && hit.shadowRoot) {
        const inner = hit.shadowRoot.elementFromPoint(x, y);
        if (!inner || inner === hit) break;
        hit = inner;
      }
      return hit;
    };
    const sample = () => {
      let cover = null;
      for (const fy of [0.5, 0.25, 0.75]) {
        for (const fx of [0.5, 0.25, 0.75, 0.1, 0.9]) {
          const x = box.l + w * fx;
          const y = box.t + h * fy;
          const hit = drawnAt(x, y);
          // Nothing drawn there (outside the window): not a cover.
          if (!hit) continue;
          if (sbIsTarget(hit, moved.el)) return { point: { x, y } };
          cover = cover || hit;
        }
      }
      return { cover };
    };
    const seen = sample();
    if (seen.point) return JSON.stringify({ x: seen.point.x + moved.offsetX, y: seen.point.y + moved.offsetY });
    const cover = seen.cover;
    // Nothing was drawn at any sample point: the element is off the window, there is nothing covering it to name.
    if (!cover) return JSON.stringify({ x: box.l + w / 2 + moved.offsetX, y: box.t + h / 2 + moved.offsetY });
    return JSON.stringify(sbCoverInfo(cover || moved.el.parentElement || moved.el, moved.el));
  })();`;
  const frame = frameForRef(target, ref);
  const json = (await (frame ? evalIn(frame, script) : evalMain(target, script))) as string | null;
  const rect = json ? (JSON.parse(json) as { x: number; y: number } | CoverInfo) : null;
  if (!frame || !rect || 'covered' in rect) return rect;
  // The scroll that brought the element into view also scrolls the frames above it, a beat later.
  await sleep(60);
  const offset = await frameOffset(frame);
  const point = { x: rect.x + offset.x, y: rect.y + offset.y };
  // Something on the top page can lie over the frame itself (a banner, a menu).
  const hit = (await evalMain(
    target,
    `(() => {${COVER_INFO_FN}
      const el = document.elementFromPoint(${Math.round(point.x)}, ${Math.round(point.y)});
      return el && el.tagName !== 'IFRAME' ? JSON.stringify(sbCoverInfo(el)) : '';
    })();`,
  )) as string;
  return hit ? (JSON.parse(hit) as CoverInfo) : point;
}

export async function clickRef(target: WebContents, ref: string): Promise<void> {
  const rect = await elementRect(target, ref);
  if (!rect) throw new Error(`click: ref ${ref} not found in the live page`);
  if ('covered' in rect) {
    const again = lastCovered.get(target) === ref;
    lastCovered.set(target, ref);
    throw new Error(coveredMessage(ref, rect, again));
  }
  lastCovered.delete(target);
  const frame = frameForRef(target, ref);
  if (frame || scriptInput()) {
    // A pointer event cannot be delivered into another origin's frame from a window that is never drawn (the
    // frame's hit-test data is only built for a window that paints; measured: none of the events arrive), so
    // the frame clicks the element itself. The position and cover checks above still ran.
    const clicked = await evalForRef(
      target, ref,
      `(() => {${FIND_BY_REF_FN}
        const found = sbFindByRef(document, ${refArg(ref)}, 0, 0);
        if (!found) return false;
        const el = found.el;${scriptInput() ? SCRIPT_CLICK_BODY : 'el.click();'}
        return true;
      })();`,
    );
    if (!clicked) throw new Error(`click: ref ${ref} not found in the live page`);
    return;
  }
  const x = Math.round(rect.x);
  const y = Math.round(rect.y);
  // A hidden window delivers mouse input into a same-origin iframe only once it has focus; a visible target keeps the person's focus.
  const win = BrowserWindow.fromWebContents(target);
  if (win && !win.isVisible()) target.focus();
  target.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 });
  target.sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: 1 });
}

export async function fillRef(target: WebContents, ref: string, value: string): Promise<void> {
  const frame = frameForRef(target, ref);
  // WebContents.insertText crashes the renderer when the focused field is in another origin's frame (Electron
  // 45, reproduced), so there the frame types the text itself.
  const typeHere = frame || scriptInput()
    ? `
    const value = ${JSON.stringify(value)};${SCRIPT_FILL_BODY}`
    : `
    el.focus();
    if (typeof el.select === 'function') el.select();`;
  const script = `(() => {${FIND_BY_REF_FN}
    const found = sbFindByRef(document, ${refArg(ref)}, 0, 0);
    if (!found) return false;
    const el = found.el;${typeHere}
    return true;
  })();`;
  const focused = (await evalForRef(target, ref, script)) as boolean;
  if (!focused) throw new Error(`fill: ref ${ref} not found in the live page`);
  if (!frame && !scriptInput()) await target.insertText(value);
}

/**
 * Picks an option of a <select> by its value or, as a person would name it, by its visible text, and fires the same
 * input and change events a real choice does. The model reads the chosen option's TEXT from the digest, so a bare
 * `el.value = text` (which matches only an option's value attribute and otherwise clears the select) is not enough.
 * Reports the chosen option's text and, when the select sits in a form, the form's submit control (given a ref the way
 * the digest does), so a page that only reads the choice on submit can be told so.
 */
/** Page-controlled text is cut to a length before it can reach the model's prompt: anything that is not a string is empty. */
export function clipText(v: unknown, max: number): string {
  return typeof v === 'string' ? v.slice(0, max) : '';
}
const MAX_CHOSEN_CHARS = 200;
export const MAX_REPORT_ERROR_CHARS = 2000;
export const MAX_HEADING_CHARS = 120;

export async function selectRef(target: WebContents, ref: string, value: string): Promise<{ chosen: string; submitRef?: string; submitName?: string }> {
  const script = `(() => {${FIND_BY_REF_FN}
    const found = sbFindByRef(document, ${refArg(ref)}, 0, 0);
    if (!found) return null;
    const el = found.el;
    const want = ${JSON.stringify(value)};
    const norm = (t) => (t || '').trim().replace(/\\s+/g, ' ').toLowerCase();
    let chosen = want;
    if (el.tagName === 'SELECT') {
      const opts = Array.from(el.options);
      const w = norm(want);
      const hits = (test) => opts.filter(test);
      const pool = [hits((o) => o.value === want), hits((o) => norm(o.text) === w), hits((o) => norm(o.label) === w), hits((o) => w && norm(o.text).includes(w)), hits((o) => w && o.value.toLowerCase() === w)];
      const found2 = pool.find((p) => p.length >= 1);
      const opt = found2 && found2[0];
      if (!opt || (found2.length > 1 && found2 === pool[3])) {
        return JSON.stringify({ error: (opt ? 'several options contain ' : 'no option matches ') + JSON.stringify(want) + '; the options are: ' + opts.slice(0, 40).map((o) => JSON.stringify(o.text.trim().slice(0, 80)) + (o.value !== o.text.trim() ? ' (value ' + JSON.stringify(o.value.slice(0, 80)) + ')' : '')).join(', ') });
      }
      if (opt.disabled) return JSON.stringify({ error: 'the option ' + JSON.stringify(opt.text.trim().slice(0, 80)) + ' is disabled' });
      el.value = opt.value;
      opt.selected = true;
      chosen = opt.text.trim().slice(0, 200);
    } else {
      el.value = want;
    }
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    const out = { chosen };
    const form = el.form || el.closest('form');
    const submit = form && Array.from(form.querySelectorAll('button, input[type="submit"], input[type="image"]')).find((b) => {
      const t = (b.getAttribute('type') || (b.tagName === 'BUTTON' ? 'submit' : '')).toLowerCase();
      return (t === 'submit' || t === 'image') && !b.disabled && b.getBoundingClientRect().width > 0;
    });
    if (submit) {
      if (!submit.hasAttribute('data-sb-ref')) {
        window.__sbActRefSeq = (window.__sbActRefSeq || 0) + 1;
        submit.setAttribute('data-sb-ref', 'e' + window.__sbActRefSeq);
      }
      out.submitRef = submit.getAttribute('data-sb-ref');
      out.submitName = (submit.getAttribute('aria-label') || submit.textContent || submit.value || '').trim().replace(/\\s+/g, ' ').slice(0, 40);
    }
    return JSON.stringify(out);
  })();`;
  const json = (await evalForRef(target, ref, script)) as string | null;
  if (!json) throw new Error(`select: ref ${ref} not found in the live page`);
  const result = JSON.parse(json) as { chosen?: string; error?: string; submitRef?: string; submitName?: string };
  // What comes back is page-controlled (a page can replace JSON.stringify and the option texts are its own), so it is bounded here too.
  if (result.error) throw new Error(`select: ${clipText(result.error, MAX_REPORT_ERROR_CHARS)}`);
  return {
    chosen: clipText(result.chosen, MAX_CHOSEN_CHARS) || value.slice(0, MAX_CHOSEN_CHARS),
    ...(result.submitRef ? { submitRef: clipText(result.submitRef, 40), submitName: clipText(result.submitName, 40) } : {}),
  };
}

export async function scroll(target: WebContents, direction: string): Promise<void> {
  const up = /up/i.test(direction);
  const dy = up ? -600 : 600;
  const before = (await evalMain(target, 'window.scrollY')) as number;
  const after = (await evalMain(target, `window.scrollBy(0, ${dy}); window.scrollY;`)) as number;
  const moved = after - before;
  // A scroll that goes nowhere is the end of the page, which the model cannot tell from the text alone.
  if (!moved) throw new Error(`scroll ${up ? 'up' : 'down'}: the page did not move -- already at the ${up ? 'top' : 'bottom'}, so there is no more text that way`);
}
