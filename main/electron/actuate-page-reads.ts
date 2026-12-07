/** Reads that only look at the page: a section under a heading, and the layers around a control for the consent guard. */

import type { WebContents } from 'electron';
import { READ_SECTION_CHARS } from '../../act/digest.js';
import { pickConsentContext, type ConsentContext } from '../../act/consent.js';
import { FIND_BY_REF_FN } from './find-by-ref.js';
import { evalMainIsolated } from './frame-eval-isolated.js';
import { clipText, evalForRef, refArg } from './actuate-refs.js';
import { formatSection, readSectionScript } from './read-section.js';

/** The `read` action: the text under a heading of the page, for the model's next turn. */
export async function readSection(target: WebContents, heading: string): Promise<string> {
  return formatSection((await evalMainIsolated(target, readSectionScript(heading, READ_SECTION_CHARS))) as string);
}

/**
 * The layers around a control, nearest first, for the consent guard (addons/assistant/act/consent.ts): each dialog, modal, fixed
 * or sticky layer, or container whose id, class or label names cookies or consent, with its visible text and the
 * names of the controls in it. A frame's whole document is the last layer: a consent manager drawn in its own frame
 * is the banner. Only reads the page.
 */
export const CONSENT_LAYERS_FN = `function sbConsentLayers(el) {
  const NAMED = /cookie|consent|gdpr|privacy|cmp|kekse|クッキー|galleta|ciastecz|datenschutz|rgpd|didomi|onetrust|sp_message/i;
  const MARKERS = '#onetrust-banner-sdk, #CybotCookiebotDialog, .cc-window, .cc-banner, [data-cc], #didomi-host, [id^="sp_message_container"], .qc-cmp2-container, #usercentrics-root';
  const CONTROLS = 'button, a[href], [role="button"], [role="link"], [role="menuitem"], input[type="button"], input[type="submit"], [onclick]';
  const text = (n) => ((n && (n.innerText || n.textContent)) || '').replace(/\\s+/g, ' ').trim();
  const shown = (n) => { const r = n.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(n).visibility !== 'hidden'; };
  const nameOf = (c) => (c.getAttribute('aria-label') || text(c) || c.value || c.getAttribute('title') || '').replace(/\\s+/g, ' ').trim().slice(0, 60);
  const controlsIn = (root) => {
    const out = [];
    const visit = (r) => {
      for (const c of r.querySelectorAll(CONTROLS)) { if (out.length < 40 && shown(c)) { const n = nameOf(c); if (n) out.push(n); } }
      for (const h of r.querySelectorAll('*')) if (h.shadowRoot && out.length < 40) visit(h.shadowRoot);
    };
    visit(root);
    return out;
  };
  const isLayer = (n) => {
    if (n.matches('dialog[open], [role="dialog"], [role="alertdialog"], [aria-modal="true"]')) return true;
    const pos = getComputedStyle(n).position;
    if (pos === 'fixed' || pos === 'sticky') return true;
    return NAMED.test((n.id || '') + ' ' + (typeof n.className === 'string' ? n.className : '') + ' ' + (n.getAttribute('aria-label') || ''));
  };
  const layers = [];
  const doc = el.ownerDocument;
  for (let n = el.parentElement || (el.getRootNode() && el.getRootNode().host); n && n !== doc.body && n !== doc.documentElement && layers.length < 4;
       n = n.parentElement || (n.getRootNode() && n.getRootNode().host) || null) {
    if (isLayer(n)) layers.push({ text: text(n).slice(0, 1500), controls: controlsIn(n), named: NAMED.test((n.id || '') + ' ' + (typeof n.className === 'string' ? n.className : '') + ' ' + (n.getAttribute('aria-label') || '')), marker: n.matches(MARKERS) || !!n.querySelector(MARKERS) });
  }
  const win = doc.defaultView;
  if (win && win !== win.top && doc.body) layers.push({ text: text(doc.body).slice(0, 1500), controls: controlsIn(doc.body), named: false, marker: !!doc.querySelector(MARKERS) });
  return layers;
}`;

/** The consent guard's view of what holds `ref`: see CONSENT_LAYERS_FN. Null when the control sits in no layer. */
export async function consentContextOf(target: WebContents, ref: string): Promise<ConsentContext | null> {
  const script = `(() => {${FIND_BY_REF_FN}${CONSENT_LAYERS_FN}
    const found = sbFindByRef(document, ${refArg(ref)}, 0, 0);
    if (!found) return JSON.stringify(null);
    return JSON.stringify(sbConsentLayers(found.el));
  })();`;
  const raw = JSON.parse((await evalForRef(target, ref, script)) as string) as unknown;
  if (raw === null) throw new Error(`ref ${ref} is no longer on the page`);
  // The script ran in the page's world, so what came back is bounded here whatever it did.
  const layers = (Array.isArray(raw) ? raw.slice(0, 5) : []).map((l: { text?: unknown; controls?: unknown }) => ({
    text: clipText(l?.text, 1500),
    controls: (Array.isArray(l?.controls) ? l.controls.slice(0, 40) : []).map((c: unknown) => clipText(c, 60)),
  }));
  return pickConsentContext(layers);
}
