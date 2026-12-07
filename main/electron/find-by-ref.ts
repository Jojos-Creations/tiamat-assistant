/** Page-side helper for resolving a ref to its element, shared by the acting loop and the look action. */

/**
 * Shared by every ref-resolution script below (elementRect/fillRef/
 * selectRef/submitRef). A ref minted by DIGEST_SCRIPT's own `collectNodes`
 * may live inside a same-origin iframe now, not just the top document, so
 * `document.querySelector` alone is no longer enough — this mirrors that
 * same same-origin-only recursion (`contentDocument` is null across a
 * cross-origin boundary, so this simply doesn't reach past it, same as
 * DIGEST_SCRIPT). Returns both the element and the accumulated offset of
 * its own frame chain, in top-viewport coordinates, since a rect measured
 * inside a nested iframe is otherwise relative to THAT iframe's viewport,
 * not the page's — wrong input for sendInputEvent's page-relative x/y.
 */
export const FIND_BY_REF_FN = `
    function sbFindByRef(root, ref, offsetX, offsetY) {
      const found = root.querySelector('[data-sb-ref="' + ref + '"]');
      if (found) return { el: found, offsetX: offsetX, offsetY: offsetY };
      // Shadow roots share their host page's viewport, so no offset is added.
      for (const host of root.querySelectorAll('*')) {
        if (!host.shadowRoot) continue;
        const inShadow = sbFindByRef(host.shadowRoot, ref, offsetX, offsetY);
        if (inShadow) return inShadow;
      }
      const frames = Array.from(root.querySelectorAll('iframe'));
      for (const frame of frames) {
        let innerDoc = null;
        try {
          innerDoc = frame.contentDocument;
        } catch {
          innerDoc = null;
        }
        if (!innerDoc) continue;
        const frameRect = frame.getBoundingClientRect();
        const result = sbFindByRef(innerDoc, ref, offsetX + frameRect.left, offsetY + frameRect.top);
        if (result) return result;
      }
      return null;
    }
`;
