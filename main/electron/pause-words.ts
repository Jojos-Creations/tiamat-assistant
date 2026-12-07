/**
 * Page-side reading of every word a control carries, for the pause before paying (addons/assistant/act/pay-step.ts). The digest keeps
 * one name per control; a control can be a pay step by any of its other labels, so the pause reads them all. Runs after
 * CONTROL_NAME_FNS in the same page script, so accessibleName and the label helpers are in scope.
 */
export const PAUSE_WORDS_FN = `
  function pauseWords(el) {
    const out = [];
    const add = (t) => {
      const s = String(t || '').replace(/\\s+/g, ' ').trim().slice(0, 120);
      if (s && !out.includes(s) && out.length < 12) out.push(s);
    };
    add(accessibleName(el));
    add(sbVisibleText(el));
    add(sbVisibleText(el, true));
    // A picture is read whether or not it is drawn: an icon hidden behind the words is still what the page labels it.
    for (const pic of [...(el.tagName === 'IMG' ? [el] : []), ...el.querySelectorAll('img[alt], [role="img"][aria-label], svg title')]) {
      add(pic.getAttribute('alt') || pic.getAttribute('aria-label') || pic.textContent);
    }
    if ('value' in el) add(el.value);
    if (el.tagName === 'INPUT' && el.type === 'image') add(el.getAttribute('alt'));
    add(el.getAttribute('aria-label'));
    add(el.getAttribute('title'));
    for (const d of el.querySelectorAll('[title]')) add(d.getAttribute('title'));
    const root = el.getRootNode();
    for (const id of (el.getAttribute('aria-labelledby') || '').split(/\\s+/).filter(Boolean)) {
      const n = root && root.getElementById ? root.getElementById(id) : el.ownerDocument.getElementById(id);
      if (n && n !== el) add(sbVisibleText(n, true));
    }
    add(sbLabelledBy(el));
    if (el.labels) for (const l of el.labels) add(l.textContent);
    return out;
  }`;
