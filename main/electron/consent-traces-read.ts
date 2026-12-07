/** The stored-consent read behind the guard's post-click check (addons/assistant/main/electron/consent-target.ts). Reads only. */
import type { WebContents } from 'electron';
import type { ConsentTrace } from '../../act/consent-traces.js';
import { evalMainIsolated } from './frame-eval-isolated.js';
import { clipText } from './actuate-refs.js';

const TRACES_SCRIPT = `(() => {
  const KEY = /consent|cookie|optanon|iabtcf|accept/i;
  const out = [];
  for (const part of document.cookie.split(';')) { const i = part.indexOf('='); const n = part.slice(0, i).trim(); if (i > 0 && KEY.test(n)) out.push({ name: n, value: part.slice(i + 1).trim().slice(0, 300) }); }
  try { for (let i = 0; i < localStorage.length && out.length < 60; i++) { const n = localStorage.key(i); if (n && KEY.test(n)) out.push({ name: n, value: String(localStorage.getItem(n)).slice(0, 300) }); } } catch {}
  return JSON.stringify(out.slice(0, 60));
})();`;

/** The consent-shaped cookies and storage entries of the page now. */
export async function consentTracesOf(target: WebContents): Promise<ConsentTrace[]> {
  const raw = JSON.parse((await evalMainIsolated(target, TRACES_SCRIPT)) as string) as unknown;
  return (Array.isArray(raw) ? raw : []).slice(0, 60).map((t: { name?: unknown; value?: unknown }) => ({ name: clipText(t?.name, 80), value: clipText(t?.value, 300) }));
}

