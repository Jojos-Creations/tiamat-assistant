/** The address as the site card draws it. */
import { showAddress } from './site-step.js';

/**
 * The address split for the card: what comes before the site's registrable name, the name itself (the only part drawn
 * bold, so a long host cannot hide where the address really goes), and the rest of the head. A host that does not end
 * in `site` is bold whole.
 */
export function addressParts(url: string, site: string): { before: string; bold: string; after: string; query: string; long: boolean } {
  const { head, query, long } = showAddress(url);
  const from = head.indexOf('//') + 2;
  const slash = head.indexOf('/', from);
  const hostEnd = slash < 0 ? head.length : slash;
  const hostLen = head.slice(from, hostEnd).replace(/:\d+$/, '').length;
  const name = site.toLowerCase();
  const own = name.length > 0 && head.slice(from, from + hostLen).toLowerCase().endsWith(name);
  const start = own ? from + hostLen - name.length : from;
  const end = own ? start + name.length : from + hostLen;
  return { before: head.slice(0, start), bold: head.slice(start, end), after: head.slice(end), query, long };
}
