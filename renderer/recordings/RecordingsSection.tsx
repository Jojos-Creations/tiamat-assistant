/** Settings section: how long the Assistant keeps pictures of its runs, with "Do not record" the default, and clearing them. */
import * as React from 'react';
import { useCallback, useEffect, useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import type { PlaybackRunMeta } from '../assistantTypes.js';
import type { WithRecordings } from 'tiamat-renderer-host';
import { tryBridge } from '../assistantBridge.js';
import { RECORDINGS as T } from './recordingsStrings.js';
import { announceKeepDays } from './useRecordingKeepDays.js';

type Days = 0 | 1 | 7 | 30;
type Step = 'idle' | 'asking' | 'clearing' | 'cleared' | 'failed';

const CHOICES: readonly Days[] = [0, 1, 7, 30];
const DAY_MS = 24 * 60 * 60 * 1000;
/** Matches the store's age limit while recording is off, so the oldest picture's countdown is still true. */
const DEFAULT_KEEP_DAYS = 7;

const selectSx = { font: 'inherit', fontSize: 13, p: 0.75, borderRadius: 1, border: '1px solid', borderColor: 'divider', bgcolor: 'background.default', color: 'inherit' } as const;

function savedLine(runs: PlaybackRunMeta[], days: Days, now: number): string {
  const megabytes = Math.max(1, Math.round(runs.reduce((sum, r) => sum + r.bytes, 0) / (1024 * 1024)));
  const oldest = Math.min(...runs.map((r) => Date.parse(r.startedAt)));
  const inDays = Math.ceil((oldest + (days || DEFAULT_KEEP_DAYS) * DAY_MS - now) / DAY_MS);
  return `${T.saved(runs.length, megabytes)} ${T.oldest(inDays)}`;
}

export function RecordingsSection(): React.JSX.Element | null {
  const rec = tryBridge((b) => (b as typeof b & WithRecordings).recordings);
  const [days, setDays] = useState<Days | null>(null);
  const [keyStore, setKeyStore] = useState(true);
  const [runs, setRuns] = useState<PlaybackRunMeta[]>([]);
  const [step, setStep] = useState<Step>('idle');
  const [saveFailed, setSaveFailed] = useState(false);

  const refresh = useCallback(() => {
    tryBridge((b) => b.act.listRuns())
      ?.then((r) => setRuns(Array.isArray(r) ? r : []))
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (!rec) return;
    rec.getKeepDays().then((d) => setDays(CHOICES.includes(d) ? d : 0), () => setDays(0));
    rec.keyStoreAvailable().then(setKeyStore, () => {});
    refresh();
  }, [rec, refresh]);

  if (!rec || days === null) return null;

  const choose = (next: Days) => {
    const before = days;
    setDays(next);
    setSaveFailed(false);
    setStep('idle');
    rec.setKeepDays(next).then(() => {
      announceKeepDays(next);
      refresh();
    }, () => {
      setDays(before);
      setSaveFailed(true);
    });
  };
  const clear = () => {
    setStep('clearing');
    rec.clear().then(
      (ok) => {
        setStep(ok ? 'cleared' : 'failed');
        refresh();
      },
      () => setStep('failed'),
    );
  };

  const recording = days > 0 && keyStore;
  const asking = step === 'asking' || step === 'clearing';
  const lines = [
    !keyStore ? T.statusNoKeyStore : days === 0 ? T.statusOff(runs.length > 0) : null,
    runs.length ? savedLine(runs, days, Date.now()) : recording ? T.empty : null,
  ].filter((l): l is string => l !== null);

  return (
    <Box data-recordings-section="" sx={{ mt: 2 }}>
      <Box sx={{ fontSize: 13, fontWeight: 'bold', mb: 0.5 }}>{T.title}</Box>
      {asking ? (
        <>
          <Box sx={{ fontSize: 12, color: 'text.secondary', mb: 1 }}>{T.question(runs.length)}</Box>
          <Box sx={{ display: 'flex', gap: 1 }}>
            <Button size="small" variant="outlined" color="error" data-recordings-confirm="" disabled={step === 'clearing'} onClick={clear}>
              {T.confirm}
            </Button>
            <Button size="small" data-recordings-cancel="" disabled={step === 'clearing'} onClick={() => setStep('idle')}>
              {T.cancel}
            </Button>
          </Box>
        </>
      ) : (
        <>
          <Box sx={{ fontSize: 12, color: 'text.secondary', mb: 1 }}>{T.about}</Box>
          <Box component="label" sx={{ display: 'block', fontSize: 13, fontWeight: 'bold', mb: 0.5 }}>
            {T.keepLabel}
            <Box
              component="select"
              data-recordings-keep=""
              value={days}
              disabled={!keyStore}
              onChange={(e: React.ChangeEvent<HTMLSelectElement>) => choose(Number(e.target.value) as Days)}
              sx={{ ...selectSx, display: 'block', mt: 0.5, fontWeight: 'normal' }}
            >
              {CHOICES.map((d) => (
                <option key={d} value={d}>
                  {d === 0 ? T.off : T.days(d)}
                </option>
              ))}
            </Box>
          </Box>
          <Box sx={{ fontSize: 12, color: 'text.secondary', mb: 1 }}>{T.shorterNote}</Box>
          {lines.length > 0 && (
            <Box data-recordings-lines="" sx={{ fontSize: 12, color: 'text.secondary', mb: 1 }}>
              {lines.join(' ')}
            </Box>
          )}
          <Button size="small" variant="outlined" data-recordings-clear="" disabled={runs.length === 0} onClick={() => setStep('asking')}>
            {T.clear}
          </Button>
        </>
      )}
      <Box role="status" data-recordings-status="" sx={{ fontSize: 12, color: step === 'failed' || saveFailed ? 'error.main' : 'text.secondary', mt: 0.5 }}>
        {step === 'cleared' ? T.cleared : step === 'failed' ? T.failed : saveFailed ? T.saveFailed : ''}
      </Box>
    </Box>
  );
}
