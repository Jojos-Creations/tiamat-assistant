/** The English text of the exact-site guard: periods and commas only. */

export const GUARD = {
  heading: 'Keep the Assistant on exact sites',
  intro: 'Keep the Assistant on this exact site. It asks before it moves to another part of the site, for the sites below.',
  listLabel: 'Guarded sites',
  each: (domain: string): string => `Each host of ${domain} asks first.`,
  empty: 'No guarded sites. The Assistant may move between parts of any site so a task can finish.',
  remove: 'Remove',
  addPlaceholder: 'Add a site, for example github.com',
  add: 'Add',
  footnote: 'Sites not on this list can be moved between so a task can finish. This list stays on this computer.',
  full: (max: number): string => `The list holds ${max} sites already.`,
  notASite: 'That is not a site the Assistant can guard. Try a name like github.com.',
  switchLabel: 'Ask before moving to other parts of this site',
  switchKeep: (domain: string): string => `Keep the Assistant on this exact site. It asks before it moves to another part of ${domain}.`,
  switchHere: 'The Assistant starts on this site.',
  switchOff: (domain: string): string => `Turned off, the Assistant may move between parts of ${domain} so a task can finish. You can change this in Settings, under the Assistant.`,
  from: 'From',
  to: 'To',
} as const;
