/** The address as the card shows it: no user name or password, the part from `?` on kept apart, and whether it is long. */
export function showAddress(url: string): { head: string; query: string; long: boolean } {
  let shown = url;
  try {
    const parsed = new URL(url);
    parsed.username = '';
    parsed.password = '';
    shown = parsed.href;
  } catch {
    // An address that does not parse is shown as it is; the card never links it.
  }
  const cut = shown.search(/[?#]/);
  return { head: cut < 0 ? shown : shown.slice(0, cut), query: cut < 0 ? '' : shown.slice(cut), long: shown.length > 150 };
}
