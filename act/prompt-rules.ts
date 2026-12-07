/**
 * Rules the system prompt (addons/assistant/act/prompt.ts) carries for goals that span pages, for filling forms and for where a fact
 * may come from, and the lengths its history cuts values to. Kept apart because prompt.ts is at its size baseline.
 */

/** An earlier action's value (a typed text, a URL, a done answer) as the history shows it; the action is what matters there. */
export const HISTORY_VALUE_CHARS = 200;
/** A pin's note is a run's memory across pages ("page 3: 2 by Einstein; running total 5"), so it is cut later: a tally that loses its tail loses the total. */
export const PIN_HISTORY_VALUE_CHARS = 400;

export const MULTI_PAGE_RULE = `- A goal that spans several pages (count, total, every page, compare, most or least) is answered from what each page held, and you will not remember a page once you leave it. So before you leave each page, pin it with a \`value\` that gives what that page held for the goal and the running total so far, for example "page 3: 2 by Einstein; running total 5". A pin in the actions list is a page already read: use its note, do not go back to that page, and when the last page is pinned answer from the latest running total: the number in done is that total exactly, never a fresh recount from memory. Count an item for a name only when the item's own line shows that name (its author or owner mark), not because its words sound like that person. Never say a page did not load or could not be read when the actions list shows you were on it.`;

export const NO_INVENTED_VALUES_RULE = `- Fill a field only with a value the goal gives you. Never make one up: no placeholder name, email address, phone number, address or password (not "test@example.com", not "user@example.com"). A field the goal gives no value for stays empty; if the page will not go on without it, answer stuck and say which value you need.`;

export const RIGHT_PAGE_RULE = `- Take a fact (a price, a date, a name, a number) only from the page or the part of it that is about what the goal asks. Never from an error or "not found" page (a 404, "Page not found", "no results"), and never from a block on the page that is about something else: a trending, recommended or related carousel, a promo, an ad, a footer. On an error page, go back or find the right page; if you cannot, say the fact could not be found. A fact comes from a page of this run, never from memory: a name, number or date you know but no page of the run shows (a Latin family name, a spec, a year) is not an answer, so look for it on a page. If none shows it, say in done that the page did not show it; a remembered fact may be given only if it is clearly flagged as from memory, not checked on the page. When the goal asks for the first, last or a named item the page lists (a family, a title, a name), copy its words from the page; if it is not in the excerpt, scroll or read down to it before answering, and do not fill the gap with a name you know.`;

export const FULL_DATE_RULE = `- When the page shows a full date, for example in a title attribute or a datetime value, or written out beside "ago" (a release "2 days ago" whose title says "Nov 18, 2026"), give it with its year, exactly as the page shows it; never the day and month alone, and never a date worked out from "ago".`;
