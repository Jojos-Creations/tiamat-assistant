/** What the `read` action adds to its script so it reads only the text a person can see, and the note for a page too long to check. */

import { VISIBLE_TEXT_FN, WALK_MAX_MS, WALK_MAX_NODES } from './digest-visible-text.js';

/** Defines `walked`, the same walk the digest's excerpt is built from: its `shown` set holds the text nodes that were drawn. */
export const READ_WALK = `${VISIBLE_TEXT_FN}
    const walked = sbWalkVisible(document.documentElement, { nodes: ${WALK_MAX_NODES}, ms: ${WALK_MAX_MS} });
    `;

/** Said when the walk stopped before the end of the page, so the section is never taken for the whole of what was there. */
export const READ_WALK_CUT = ' [this page was too long to check in full, so the section may be cut short]';
