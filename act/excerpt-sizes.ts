/** How much text each part of the page excerpt may hold, split out of digest.ts so the excerpt writer can share it. */

/**
 * About a screen of text, enough to read an answer off the page (500 cut answers off mid-infobox), plus a second
 * window of EXCERPT_GOAL_CHARS taken from wherever else the page mentions the goal's words: a long reference page
 * has the answer far from where the viewport is.
 */
export const EXCERPT_VIEW_CHARS = 4400;
export const EXCERPT_GOAL_CHARS = 700;
/**
 * Text that came onto the page since the last read (a menu, tab panel or answer the last click opened). It is often
 * not where the screen is in the page's text order: a footer menu drawn over the page, a panel portalled to the end.
 */
export const EXCERPT_NEW_CHARS = 600;
