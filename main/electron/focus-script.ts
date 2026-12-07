/**
 * Page-side script that points at the element a label names, run in the person's phone panel.
 *
 * The match is the best VISIBLE element: exact text, exact aria-label/placeholder/alt/title, then text that contains
 * the label, then attributes that contain it; within a rank the smallest element wins, so a link beats the list that
 * holds it. Open shadow roots are searched; cross-origin frames are not. Returns whether anything was found. Given `ring`,
 * the outline goes on the control the match belongs to, since that is what a step presses (addons/assistant/main/electron/focus-control.ts), in
 * that colour until addons/assistant/main/electron/pause-ring.ts takes it off. Set important, so a page's :focus style cannot hide it.
 */
import { FOCUS_FNS } from './focus-control.js';

export const FOCUS_HIGHLIGHT_MS = 2_000;

export function focusScript(label: string, ring?: string): string {
  return `(function (label, ring) {
  ${FOCUS_FNS}
  var norm = function (s) { return String(s || '').replace(/\\s+/g, ' ').trim().toLowerCase(); };
  var want = norm(label);
  if (!want) return false;
  var attrs = ['aria-label', 'placeholder', 'alt', 'title'];
  var best = null;
  var bestKey = null;
  var all = sbGather();
  var limit = all.length;
  for (var i = 0; i < limit; i++) {
    var el = all[i];
    var tag = el.tagName;
    if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'NOSCRIPT' || tag === 'TEMPLATE') continue;
    var text = norm(el.innerText !== undefined ? el.innerText : el.textContent);
    // A container holding far more than the label is never the answer; it would only hide the exact match's rank.
    if (text.length > want.length * 3 + 120) text = '';
    var rank = 9;
    if (text && text === want) rank = 0;
    var attrExact = false, attrHas = false;
    for (var a = 0; a < attrs.length; a++) {
      var v = norm(el.getAttribute(attrs[a]));
      if (!v) continue;
      if (v === want) attrExact = true;
      else if (v.indexOf(want) >= 0 || want.indexOf(v) >= 0 && v.length > 3) attrHas = true;
    }
    if (rank > 0 && attrExact) rank = 1;
    if (rank > 1 && text && text.indexOf(want) >= 0) rank = 2;
    if (rank > 2 && attrHas) rank = 3;
    if (rank === 9 || !(shown(el) || sbLabelled(el))) continue;
    var rect = el.getBoundingClientRect();
    var key = [rank, rect.width * rect.height, i];
    if (!bestKey || key[0] < bestKey[0] || (key[0] === bestKey[0] && (key[1] < bestKey[1] || (key[1] === bestKey[1] && key[2] > bestKey[2])))) {
      best = el;
      bestKey = key;
    }
  }
  if (!best) return false;
  if (ring) best = sbControlOf(best);
  best.scrollIntoView({ block: 'center', inline: 'nearest' });
  var style = best.style;
  var before = ['outline', 'outline-offset'].map(function (n) { return [n, style.getPropertyValue(n), style.getPropertyPriority(n)]; });
  var restore = function () { before.forEach(function (b) { style.setProperty(b[0], b[1], b[2]); }); };
  if (window.__sbHeldRing) window.__sbHeldRing();
  style.setProperty('outline', '3px solid ' + (ring || '#ffb300'), 'important');
  style.setProperty('outline-offset', ring ? '3px' : '2px', 'important');
  if (ring) window.__sbHeldRing = restore; else setTimeout(restore, ${FOCUS_HIGHLIGHT_MS});
  return true;
})(${JSON.stringify(label)}, ${JSON.stringify(ring ?? '')})`;
}
