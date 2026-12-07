/** The English text of Settings' "Assistant recordings" section: periods and commas only. */

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

export const RECORDINGS = {
  title: 'Assistant recordings',
  about:
    'Each step the Assistant takes is saved on this computer as a picture of the page. The pictures are encrypted and never leave this computer. Private pages, such as bank, health and tax pages, and anything in money mode are not recorded.',
  keepLabel: 'Keep recordings for',
  off: 'Do not record',
  days: (n: number): string => plural(n, 'day', 'days'),
  shorterNote: 'A shorter time deletes the older recordings straight away.',
  empty: 'No recordings saved.',
  saved: (runs: number, megabytes: number): string => `${plural(runs, 'run', 'runs')} saved, ${megabytes} MB.`,
  oldest: (inDays: number): string => (inDays < 1 ? 'The oldest is deleted today.' : `The oldest is deleted in ${plural(inDays, 'day', 'days')}.`),
  statusOff: (kept: boolean): string => `Recording is off. No new pictures of runs are saved${kept ? ', but earlier recordings are kept until they expire. Delete them below to remove them now' : ''}.`,
  statusNoKeyStore: 'Recording is off, because this computer has no safe place to keep the key.',
  clear: 'Delete saved recordings',
  question: (runs: number): string => `Delete all ${runs} ${runs === 1 ? 'recording' : 'recordings'} now. This cannot be undone.`,
  confirm: 'Delete recordings',
  cancel: 'Cancel',
  cleared: 'Recordings deleted.',
  failed: 'Could not delete them. Try again.',
  goalLine: (days: number): string => `A picture of each step is also kept on this computer for ${plural(days, 'day', 'days')}, apart from private pages. Change this in Settings.`,
  saveFailed: 'Could not save that choice. Try again.',
} as const;
