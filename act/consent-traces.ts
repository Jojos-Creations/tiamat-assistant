/** Stored consent a click may have written (cookies and localStorage), read after a press that was let through. */

/** One stored value a consent manager keeps: a cookie or a localStorage entry. */
export interface ConsentTrace {
  name: string;
  value: string;
}

/** Whether stored consent values say yes to anything beyond the strictly necessary. */
export function tracesSayYes(traces: ConsentTrace[]): boolean {
  return traces.some(({ name, value }) => {
    const v = (() => { try { return decodeURIComponent(value); } catch { return value; } })().toLowerCase();
    if (/^cookieconsent_status$/i.test(name)) return v === 'allow' || v === 'dismiss';
    if (/^optanonconsent$/i.test(name)) return /c000[2-4]:1/i.test(v);
    if (/^iabtcf_purposeconsents$/i.test(name)) return /1/.test(v.slice(1));
    return /^(accept|accepted|consent|cookie_?consent|cookies?_?accepted|cookie_?notice_?accepted)$/i.test(name) && /^(1|yes|true|all|accepted|allow)$/.test(v);
  });
}

/** The traces that appeared or changed between two reads, so a yes the page already held is not blamed on the click. */
export function newTraces(before: ConsentTrace[], after: ConsentTrace[]): ConsentTrace[] {
  const was = new Map(before.map((t) => [t.name, t.value]));
  return after.filter((t) => was.get(t.name) !== t.value);
}
