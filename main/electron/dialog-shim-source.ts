/** The page-side replacement for alert, confirm and prompt (see dialog-shim.ts for how it is used). */

export const SHIM = `(() => {
  if (window.__sbDialogs) return;
  const st = (window.__sbDialogs = { armed: null, last: null });
  const norm = (v) => String(v == null ? '' : v).replace(/\\s+/g, ' ').trim().slice(0, 300);
  const make = (type) => function (message, fallback) {
    const said = norm(message);
    const a = /* armed for one box, by its words; none armed matches none */ st.armed && typeof st.armed.message === 'string' && st.armed.message === said ? st.armed : null;
    if (a) {
      st.armed = null;
      if (type === 'alert') return undefined;
      if (type === 'confirm') return a.accept;
      return a.accept ? (typeof a.text === 'string' ? a.text : String(fallback == null ? '' : fallback)) : null;
    }
    st.last = { type, message: said, fallback: norm(fallback).slice(0, 100) };
    return type === 'alert' ? undefined : type === 'confirm' ? false : null;
  };
  for (const t of ['alert', 'confirm', 'prompt']) window[t] = make(t);
})();`;
