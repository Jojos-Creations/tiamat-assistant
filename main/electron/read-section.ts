/** The `read` action's script and its reply: no electron import, so a test can run both under plain node against a jsdom page. */
import { READ_SECTION_CHARS } from '../../act/digest.js';
import { READ_WALK, READ_WALK_CUT } from './read-section-walk.js';

/** Page-controlled text is cut to a length before it can reach the model's prompt: anything that is not a string is empty. */
const clipText = (v: unknown, max: number): string => (typeof v === 'string' ? v.slice(0, max) : '');
const MAX_REPORT_ERROR_CHARS = 2000;
const MAX_HEADING_CHARS = 120;

/**
 * The page's text under one heading, up to the next real heading of the same or a higher level, as a bounded window.
 * A heading that does not end a section: one the page hides, one in an aside, figure, nav, footer or an ad-like
 * container (a related-recipes block or an ad drawn mid-list), and a role=heading element with no aria-level (a styled
 * label, not an outline level). When the read does stop at a real heading it says which.
 */
export function readSectionScript(heading: string, maxChars: number): string {
  return `(() => {
    const want = ${JSON.stringify(heading)};
    const norm = (t) => (t || '').trim().replace(/\\s+/g, ' ').toLowerCase();
    const level = (h) => (/^H[1-6]$/.test(h.tagName) ? Number(h.tagName[1]) : Number(h.getAttribute('aria-level')) || 2);
    const heads = Array.from(document.querySelectorAll('h1, h2, h3, h4, h5, h6, [role="heading"]')).filter((h) => norm(h.textContent));
    const hidden = (h) => {
      for (let n = h; n && n.nodeType === 1; n = n.parentElement) {
        if (n.hasAttribute('hidden') || n.getAttribute('aria-hidden') === 'true') return true;
        const st = getComputedStyle(n);
        if (st.display === 'none' || st.visibility === 'hidden') return true;
      }
      return false;
    };
    const AD = /(^|[\\s_-])(ad|ads|adslot|advert|advertisement|sponsored|promo|taboola|outbrain)([\\s_-]|$)/i;
    const aside = (h) => {
      for (let n = h; n && n.nodeType === 1 && n !== document.body; n = n.parentElement) {
        if (/^(ASIDE|FIGURE|NAV|FOOTER)$/.test(n.tagName)) return true;
        if (/^(complementary|navigation|contentinfo)$/.test(n.getAttribute('role') || '')) return true;
        if (AD.test((n.id || '') + ' ' + (typeof n.className === 'string' ? n.className : '') + ' ' + (n.getAttribute('data-ad') !== null ? 'ad' : ''))) return true;
      }
      return false;
    };
    // A heading that ends a section: a real outline level (an h-tag, or role=heading with aria-level), shown, and part of the page's own text.
    const real = (h) => (/^H[1-6]$/.test(h.tagName) || h.hasAttribute('aria-level')) && !hidden(h) && !aside(h);
    const w = norm(want);
    const shown = heads.filter((h) => !hidden(h));
    const pool = shown.length ? shown : heads;
    const pick = pool.find((h) => norm(h.textContent) === w) || pool.find((h) => norm(h.textContent).startsWith(w)) || pool.find((h) => norm(h.textContent).includes(w));
    if (!pick) return JSON.stringify({ error: 'no heading matches ' + JSON.stringify(want), outline: shown.slice(0, 60).map((h) => norm(h.textContent).slice(0, 80)) });
    const lv = level(pick);
    const stop = heads.slice(heads.indexOf(pick) + 1).find((h) => level(h) <= lv && !pick.contains(h) && real(h));
    ${READ_WALK}const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    walker.currentNode = pick;
    const parts = [];
    let used = 0;
    let more = false;
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      if (stop && (n === stop || stop.contains(n) || (stop.compareDocumentPosition(n) & Node.DOCUMENT_POSITION_FOLLOWING))) break;
      const parent = n.parentElement;
      if (!parent || /^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE)$/.test(parent.tagName) || !walked.shown.has(n)) continue;
      const t = n.nodeValue.replace(/\\s+/g, ' ').trim();
      if (!t) continue;
      if (used + t.length > ${maxChars}) { more = true; break; }
      parts.push(t);
      used += t.length + 1;
    }
    const out = { heading: pick.textContent.trim().replace(/\\s+/g, ' ').slice(0, 120), text: parts.join(' '), more, cut: walked.cut };
    if (stop && !more) out.endsBefore = stop.textContent.trim().replace(/\\s+/g, ' ').slice(0, 80);
    // A recipe's steps, from the page's structured data, when the heading is the directions: the visible list can be
    // broken up by ads or loaded in pieces. Read here, offered as a second source in the reply, never in place of the text.
    if (/^(directions|instructions|method|preparation|steps)\\b/.test(norm(pick.textContent))) {
      const steps = [];
      const take = (v) => {
        if (steps.length >= 40 || v === null || v === undefined) return;
        if (typeof v === 'string') { const t = v.replace(/\\s+/g, ' ').trim(); if (t) steps.push(t.slice(0, 400)); return; }
        if (Array.isArray(v)) { for (const x of v) take(x); return; }
        if (typeof v === 'object') { if (v.itemListElement) take(v.itemListElement); else take(v.text || v.name); }
      };
      const find = (v) => {
        if (!v || typeof v !== 'object') return;
        if (Array.isArray(v)) { for (const x of v) find(x); return; }
        const type = [].concat(v['@type'] || []);
        if (type.includes('Recipe') && v.recipeInstructions) take(v.recipeInstructions);
        if (v['@graph']) find(v['@graph']);
      };
      for (const tag of document.querySelectorAll('script[type="application/ld+json"]')) {
        try { find(JSON.parse(tag.textContent || '')); } catch { /* not JSON: no steps */ }
        if (steps.length) break;
      }
      if (steps.length) out.steps = steps;
    }
    return JSON.stringify(out);
  })();`;
}

/** The model's reply for the script's JSON: the section's text and how it ended, or an error naming the headings that exist. */
export function formatSection(json: string): string {
  const r = JSON.parse(json) as { error?: unknown; outline?: unknown; heading?: unknown; text?: unknown; more?: unknown; cut?: unknown; endsBefore?: unknown; steps?: unknown };
  // The script runs in the page's world (a page can replace JSON.stringify), so the main process bounds what comes back
  // whatever the script did: the text to READ_SECTION_CHARS, the heading to 120, the outline to 60 entries of 80.
  if (r.error) {
    const outline = (Array.isArray(r.outline) ? r.outline.slice(0, 60) : []).map((h) => JSON.stringify(clipText(h, 80)));
    throw new Error(`read: ${clipText(r.error, MAX_REPORT_ERROR_CHARS)}; the headings on the page are: ${outline.join(' | ')}`);
  }
  const named = JSON.stringify(clipText(r.heading, MAX_HEADING_CHARS));
  const text = clipText(r.text, READ_SECTION_CHARS).trim();
  // Said when the read stopped at a real heading, so a section cut short by the page's own layout is never taken for the whole.
  const ends = (r.cut === true ? READ_WALK_CUT : '') + (!r.more && typeof r.endsBefore === 'string' && r.endsBefore ? ` [section ends before the next heading ${JSON.stringify(clipText(r.endsBefore, 80))}]` : '');
  // The page's structured recipe steps, only when they say more than the visible list did (the visible one was broken up).
  const steps = (Array.isArray(r.steps) ? r.steps.slice(0, 40) : []).map((t: unknown) => clipText(t, 400)).filter((t) => t);
  const listed = steps.map((t, i) => `${i + 1}. ${t}`).join(' ').slice(0, READ_SECTION_CHARS);
  const structured = listed.length > text.length ? ` [the page's structured recipe data lists these steps: ${listed}]` : '';
  if (!text) return `Section ${named}: no text under this heading before the next one.${ends}${structured}`;
  return `Section ${named} of the page: ${text}${r.more ? ' [...the section continues; scroll to it to read the rest]' : ''}${ends}${structured}`;
}
