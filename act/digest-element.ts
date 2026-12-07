/** The clamp on one control of the digest script's JSON (page-controlled), split out of digest.ts. */

import type { DigestElement } from './types.js'; import { roleWord } from './digest-role.js';

export const MAX_URL = 2048;
const MAX_REF = 32;
const MAX_ROLE = 40;
const MAX_NAME = 240;
const MAX_VALUE = 500;
const MAX_STATE = 60;
const MAX_SECTION = 80;
const MAX_REVEAL = 120;
const MAX_ROW = 160;
const STATE_WORDS = new Set(['checked', 'unchecked', 'mixed', 'selected', 'pressed', 'expanded', 'collapsed', 'current']);

export const cap = (value: unknown, max: number): string | null => (typeof value === 'string' ? value.slice(0, max) : null);

export function clampElement(raw: unknown): DigestElement | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const e = raw as Record<string, unknown>;
  const ref = cap(e.ref, MAX_REF);
  const role = cap(e.role, MAX_ROLE);
  // The digest script mints refs as e<n>; anything else is the page talking.
  if (!ref || !/^e\d+$/.test(ref) || role === null) return null;
  const out: DigestElement = {
    ref,
    role: roleWord(role),
    name: cap(e.name, MAX_NAME) ?? '',
    visible: e.visible === true,
    enabled: e.enabled === true,
  };
  const value = cap(e.value, MAX_VALUE);
  if (value !== null && value !== '') out.value = value;
  if (e.secret === true) out.secret = true;
  // The loop checks a clicked link's destination against the blocklists before the click.
  const href = cap(e.href, MAX_URL);
  if (href) out.href = href;
  // Only the words the digest script writes; anything else is the page talking.
  const state = cap(e.state, MAX_STATE)
    ?.split(' ')
    .filter((w) => STATE_WORDS.has(w))
    .join(' ');
  if (state) out.state = state;
  const section = cap(e.section, MAX_SECTION);
  if (section) out.section = section;
  const row = cap(e.row, MAX_ROW);
  if (row) out.row = row;
  if (e.unlabelled === true) out.unlabelled = true;
  if (e.picture === true) out.picture = true;
  if (typeof e.keep === 'number' && Number.isFinite(e.keep)) out.keep = Math.max(0, Math.min(1_000_000, Math.round(e.keep)));
  const reveal = cap(e.reveal, MAX_REVEAL);
  if (reveal && /^ref e\d+/.test(reveal)) out.reveal = reveal;
  return out;
}
