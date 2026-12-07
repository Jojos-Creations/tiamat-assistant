/** The models the person can pick for the Assistant in Settings. The first is the default. */
export const ACT_MODEL_CHOICES: readonly { id: string; label: string; note: string }[] = [
  { id: 'claude-haiku-5-5', label: 'Haiku 5.5', note: 'Default. Fast and cheap; tries Sonnet 5.5 when it gets stuck.' },
  { id: 'claude-sonnet-5-5', label: 'Sonnet 5.5', note: 'Steadier on hard pages, slower and dearer.' },
  { id: 'claude-opus-5-5', label: 'Opus 5.5', note: 'The most capable, and the slowest and dearest.' },
];

export function isActModel(value: unknown): value is string {
  return typeof value === 'string' && ACT_MODEL_CHOICES.some((m) => m.id === value);
}

/** How long the model thinks per step, as the person sees it: faster or smarter. The first is the default. */
export const ACT_EFFORT_CHOICES: readonly { id: ActEffort; label: string; note: string }[] = [
  { id: 'low', label: 'Fastest', note: 'Default. Quick steps; fine for most pages.' },
  { id: 'medium', label: 'Balanced', note: 'Thinks a little longer on each step.' },
  { id: 'high', label: 'Smartest', note: 'Thinks hardest on each step; slower and uses more tokens.' },
];
export type ActEffort = 'low' | 'medium' | 'high';
export const DEFAULT_EFFORT: ActEffort = 'low';

export function isActEffort(value: unknown): value is ActEffort {
  return typeof value === 'string' && ACT_EFFORT_CHOICES.some((e) => e.id === value);
}

/**
 * The model and effort a run uses. Only someone on their own key, or with bought tokens on the allowance server, gets
 * their own; everyone else runs on the defaults, and the server enforces that for its own turns.
 */
export interface ActChoice {
  model: string;
  effort: ActEffort;
}
