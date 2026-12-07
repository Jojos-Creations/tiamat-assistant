/**
 * Page-side helper for the digest script: a <time datetime> or <relative-time datetime> shows "2 days ago" or "Nov 18" while
 * the exact value sits in the attribute, which the page's text never carries. It returns [line, shown words, value] for
 * each; the host writes the value after the words, so the model can give the year, and checks the value's shape itself.
 */
/** Notes at most this many dates per page: a feed of timestamps must not crowd out the text. */
const MAX_DATETIMES = 12;

export const DATETIMES_FN = `function sbNoteDatetimes(lines) {
    let at = 0;
    const noted = [];
    const seen = new Set();
    const all = Array.from(document.querySelectorAll('time[datetime], relative-time[datetime], local-time[datetime]'));
    for (const el of all) {
      if (noted.length >= ${MAX_DATETIMES}) break;
      const value = (el.getAttribute('datetime') || '').trim();
      if (!/^\\d{4}-\\d{2}-\\d{2}[\\dT:.+\\- Z]*$/i.test(value) || value.length > 40) continue;
      const shown = ((el.textContent || '').replace(/\\s+/g, ' ').trim()) || ((el.shadowRoot && el.shadowRoot.textContent) || '').replace(/\\s+/g, ' ').trim();
      // Text that already carries the date it stands for (an ISO date, or the year) needs no note.
      if (shown.includes(value.slice(0, 4)) || seen.has(value + shown)) continue;
      seen.add(value + shown);
      let found = -1;
      for (let i = at; i < lines.length && found < 0; i += 1) if (shown ? lines[i].includes(shown) : false) found = i;
      if (found < 0) for (let i = 0; i < at && found < 0; i += 1) if (shown ? lines[i].includes(shown) : false) found = i;
      if (found < 0) continue;
      noted.push([found, shown, value]);
      at = found;
    }
    return noted;
  }`;
