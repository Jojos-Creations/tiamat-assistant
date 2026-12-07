/** Page-side helpers that read the words a control is named by, which addons/assistant/main/electron/control-name.ts puts first or last in its order. */

export const LABEL_FNS = `
  // The one test for "shown", shared by the visible-text walk and the picture fallback. Computed display does not
  // inherit, so a caller that needs a hidden wrapper must check each ancestor itself.
  function sbShown(n) { const cs = getComputedStyle(n); return cs.display !== 'none' && cs.visibility !== 'hidden' && cs.visibility !== 'collapse'; }
  // The words a node shows, in document order: hidden elements and scripts are left out, and an open shadow root's words
  // are read as part of its host's, since textContent stops at the host. With \`named\`, nothing in the subtree is left out
  // as hidden: an element that aria-labelledby points at is read whether or not it is shown.
  function sbVisibleText(node, named) {
    const out = [];
    const walk = (n) => {
      if (out.length > 200) return;
      if (n.nodeType === 3) return void out.push(n.nodeValue);
      if (n.nodeType !== 1 && n.nodeType !== 11) return;
      if (n.nodeType === 1) {
        if (/^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE)$/i.test(n.tagName)) return;
        if (!named && !sbShown(n)) return;
        if (n.shadowRoot) walk(n.shadowRoot);
      }
      for (const child of n.childNodes) walk(child);
    };
    walk(node);
    return out.join(' ').replace(/\\s+/g, ' ').trim();
  }
  // The text of the elements aria-labelledby names, looked up in the control's own root so a shadow root's ids resolve.
  // A named element is read even when hidden; one that is the control itself reads as its own aria-label, else its words.
  function sbLabelledBy(el) {
    const ids = (el.getAttribute('aria-labelledby') || '').split(/\\s+/).filter(Boolean);
    if (!ids.length) return '';
    const root = el.getRootNode();
    const find = (id) => (root && root.getElementById ? root.getElementById(id) : el.ownerDocument.getElementById(id));
    return ids.map((id) => {
      const n = find(id);
      if (!n) return '';
      if (n === el) return (el.getAttribute('aria-label') || '').trim() || sbVisibleText(el);
      return sbVisibleText(n, true);
    }).filter(Boolean).join(' ').replace(/\\s+/g, ' ').trim().slice(0, 120);
  }`;
