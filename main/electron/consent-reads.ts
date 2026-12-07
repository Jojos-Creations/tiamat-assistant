/**
 * The page reads behind the consent guard's second check (addons/assistant/main/electron/consent-target.ts): the pressed control with every
 * label it has and the layers around it, and the stored consent values a click may have written. Reads only. Kept
 * apart from consent-target.ts because these touch Electron at runtime and the judge must load without it.
 */
import type { WebContents } from 'electron';
import type { ConsentRead } from '../../act/consent-deny.js';
import { COVER_RANK_FN } from './cover-rank.js';
import { FIND_BY_REF_FN } from './find-by-ref.js';
import { clipText, evalForRef, refArg } from './actuate-refs.js';
import { CONSENT_LAYERS_FN } from './actuate-page-reads.js';

const TARGET_SCRIPT = (ref: string): string => `(() => {${FIND_BY_REF_FN}${CONSENT_LAYERS_FN}${COVER_RANK_FN}
  const found = sbFindByRef(document, ${refArg(ref)}, 0, 0);
  if (!found) return JSON.stringify(null);
  const el = found.el;
  const tag = el.tagName.toLowerCase();
  const role = (el.getAttribute('role') || '').toLowerCase();
  const text = (el.innerText || el.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 60);
  const labels = [el.getAttribute('aria-label'), el.getAttribute('title'), text, el.value].map((x) => (typeof x === 'string' ? x.replace(/\\s+/g, ' ').trim().slice(0, 60) : '')).filter(Boolean);
  const labelsOf = (n) => [n.getAttribute('aria-label'), n.getAttribute('title'), (n.innerText || n.textContent || ''), n.value].map((x) => (typeof x === 'string' ? x.replace(/\\s+/g, ' ').trim().slice(0, 60) : '')).filter(Boolean);
  const form = el.form || el.closest('form'); const isSubmit = (n) => (n.tagName === 'BUTTON' && (n.type || 'submit') === 'submit') || (n.tagName === 'INPUT' && /^(submit|image)$/i.test(n.type || ''));
  const btn = isSubmit(el) ? el : form && form.querySelector('button:not([type]), button[type=submit], input[type=submit], input[type=image]'); const submit = btn ? labelsOf(btn) : null;
  const href = el.getAttribute('href');
  const structural = (tag === 'input' && !/^(button|submit|image|reset)$/i.test(el.type || '')) || tag === 'select' || tag === 'textarea' || tag === 'summary'
    || /^(checkbox|switch|tab|radio|menuitemcheckbox|menuitemradio|option|combobox|slider|textbox|searchbox|treeitem)$/.test(role)
    || el.hasAttribute('aria-expanded') || el.hasAttribute('aria-pressed')
    || (tag === 'a' && !!href && !/^(#|javascript:)/i.test(href));
  return JSON.stringify({ labels, structural, wayOut: sbCloseRank(labels, true) > 0, submit, submitWayOut: !!submit && submit.length > 0 && sbCloseRank(submit, true) > 0, layers: sbConsentLayers(el) });
})();`;

/** Reads the pressed control and its layers. Throws when the ref is gone, so the press is refused rather than guessed. */
export async function consentReadOf(target: WebContents, ref: string): Promise<ConsentRead> {
  const raw = JSON.parse((await evalForRef(target, ref, TARGET_SCRIPT(ref))) as string) as Partial<ConsentRead> | null;
  if (raw === null) throw new Error(`ref ${ref} is no longer on the page`);
  // The script ran in the page's world, so what came back is bounded here whatever it did.
  const list = (v: unknown, max: number): unknown[] => (Array.isArray(v) ? v.slice(0, max) : []);
  return {
    labels: list(raw.labels, 6).map((l) => clipText(l, 60)).filter(Boolean),
    structural: raw.structural === true,
    wayOut: raw.wayOut === true,
    ...(Array.isArray(raw.submit) ? { submit: list(raw.submit, 6).map((l) => clipText(l, 60)).filter(Boolean) } : {}),
    submitWayOut: raw.submitWayOut === true,
    layers: list(raw.layers, 5).map((l) => {
      const x = (l ?? {}) as { text?: unknown; controls?: unknown; named?: unknown; marker?: unknown };
      return { text: clipText(x.text, 1500), controls: list(x.controls, 40).map((c) => clipText(c, 60)), named: x.named === true, marker: x.marker === true };
    }),
  };
}
