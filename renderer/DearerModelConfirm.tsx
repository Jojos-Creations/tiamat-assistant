/**
 * The model picker's guard against a pack drained in an afternoon: the first switch to a model dearer than the default
 * says what a run and a pack come to, and saves nothing until the person confirms. Each model asks once.
 */

import * as React from 'react';
import { useEffect, useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import { ACT_MODEL_CHOICES } from '../act/models.js';
import { dearerModelWarning, isDearerModel } from '../act/run-price.js';
import { bridge } from './assistantBridge.js';
import { prefs } from 'tiamat-renderer-host';
import { usePref } from 'tiamat-renderer-host';
import { definePrefOnce } from './definePrefOnce.js';

/** The dearer models the person already confirmed once, so switching to them again asks nothing. */
export const confirmedDearerModels = definePrefOnce<string[]>({
  key: 'confirmedDearerModels',
  fallback: [],
  parse: (v) => (Array.isArray(v) && v.every((x) => typeof x === 'string') ? v : null),
});

/**
 * `pick` either saves the model at once (`save`) or holds it for the confirmation `asking` shows. Only credits ask: on
 * their own key the person pays Anthropic directly.
 */
export function useDearerModelConfirm(onCredits: boolean, save: (model: string) => void) {
  const [asking, setAsking] = useState<string | null>(null);
  const confirmed = usePref(confirmedDearerModels);
  const pick = (next: string) => {
    setAsking(null);
    if (onCredits && isDearerModel(next) && !confirmed.includes(next)) setAsking(next);
    else save(next);
  };
  const confirm = (next: string) => {
    prefs.set(confirmedDearerModels, [...confirmed, next]);
    setAsking(null);
    save(next);
  };
  return { asking, pick, confirm, cancel: () => setAsking(null) };
}

export interface DearerModelConfirmProps {
  asking: string;
  current: string;
  onCredits: boolean;
  confirm(model: string): void;
  cancel(): void;
}

export function DearerModelConfirm({ asking, current, onCredits, confirm, cancel }: DearerModelConfirmProps) {
  const [dailyLimit, setDailyLimit] = useState<number | undefined>(undefined);
  useEffect(() => {
    let cancelled = false;
    try {
      bridge()
        .allowance?.status()
        .then((s) => {
          if (!cancelled) setDailyLimit(s.dailyLimitCredits);
        })
        .catch(() => {});
    } catch {
      // No desktop bridge: the warning goes without the daily limit.
    }
    return () => {
      cancelled = true;
    };
  }, []);
  const label = (id: string) => ACT_MODEL_CHOICES.find((c) => c.id === id)?.label ?? id;
  return (
    <Box
      data-model-confirm=""
      role="alertdialog"
      aria-label={`Switch to ${label(asking)}?`}
      sx={{ fontSize: 12, mt: 0.75, p: 1, borderRadius: 1, border: '1px solid', borderColor: 'warning.main' }}
    >
      <Box>{dearerModelWarning(asking, onCredits, dailyLimit)}</Box>
      <Box sx={{ display: 'flex', justifyContent: 'flex-end', gap: 1, mt: 0.75 }}>
        <Button size="small" onClick={cancel}>
          Keep {label(current)}
        </Button>
        <Button size="small" variant="contained" onClick={() => confirm(asking)}>
          Use {label(asking)}
        </Button>
      </Box>
    </Box>
  );
}
