/**
 * Settings section: which Claude model the Assistant runs on, and how long it thinks per step. Only someone on their own
 * key, with credits, or with the alpha's choice open picks; other adventures run on the defaults, as the server enforces.
 */

import * as React from 'react';
import { useEffect, useState } from 'react';
import Box from '@mui/material/Box';
import { ACT_EFFORT_CHOICES, ACT_MODEL_CHOICES, DEFAULT_EFFORT } from '../act/models.js';
import { modelOptionLabel, priceLabel, runPrice } from '../act/run-price.js';
import { DearerModelConfirm, useDearerModelConfirm } from './DearerModelConfirm.js';
import { bridge } from './assistantBridge.js';
import { useAiKeyStatus } from './aiKey.js';
import { ConsentSection } from './ConsentSection.js';

const DEFAULT_ID = ACT_MODEL_CHOICES[0]!.id;
const DEFAULT_LABEL = ACT_MODEL_CHOICES[0]!.label;

const selectSx = { font: 'inherit', fontSize: 13, p: 0.75, borderRadius: 1, border: '1px solid', borderColor: 'divider', bgcolor: 'background.default', color: 'inherit' } as const;

export function ModelSection() {
  const [model, setModel] = useState(DEFAULT_ID);
  const [effort, setEffort] = useState<string>(DEFAULT_EFFORT);
  const [canChoose, setCanChoose] = useState<boolean | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const key = useAiKeyStatus();
  const ownKey = key ? key.hasKey || key.envKey : null;
  // Someone on their own key pays Anthropic's price; everyone else who may choose pays in credits.
  const onCredits = ownKey !== true;

  useEffect(() => {
    let cancelled = false;
    try {
      const m = bridge().model;
      m.get()
        .then((v) => {
          if (!cancelled && v) setModel(v);
        })
        .catch(() => {});
      m.getEffort?.()
        .then((v) => {
          if (!cancelled && v) setEffort(v);
        })
        .catch(() => {});
      // A bridge without the check predates bought tokens: only a key of the person's own unlocks the choice there.
      const check = m.canChoose ? m.canChoose() : Promise.resolve(ownKey === true);
      check
        .then((v) => {
          if (!cancelled) setCanChoose(v === true);
        })
        .catch(() => {
          if (!cancelled) setCanChoose(false);
        });
    } catch {
      // No desktop bridge: nothing stores the choice, and nothing runs on it.
      setCanChoose(false);
    }
    return () => {
      cancelled = true;
    };
    // Saving or clearing a key changes who may choose.
  }, [ownKey]);

  const save = (apply: (v: string) => void, before: string, next: string, send: ((v: string) => Promise<void>) | undefined) => {
    apply(next);
    setStatus(null);
    (send ? send(next) : Promise.reject(new Error('This version cannot save that setting.'))).catch((e: unknown) => {
      apply(before);
      setStatus(e instanceof Error ? e.message : String(e));
    });
  };

  const m = (() => {
    try {
      return bridge().model;
    } catch {
      return null;
    }
  })();
  const dearer = useDearerModelConfirm(onCredits, (next) => save(setModel, model, next, m?.set.bind(m)));
  const price = runPrice(model, onCredits);
  const modelNote = `${ACT_MODEL_CHOICES.find((c) => c.id === model)?.note ?? ''}${price ? ` One long run can cost up to ${priceLabel(price.most)}.` : ''}`;
  const effortNote = ACT_EFFORT_CHOICES.find((c) => c.id === effort)?.note;
  return (
    <Box data-model-section="">
      <Box sx={{ fontSize: 13, fontWeight: 'bold', mb: 0.5 }}>Assistant model</Box>
      {canChoose ? (
        <>
          <Box
            component="select"
            aria-label="Model"
            value={model}
            onChange={(e: React.ChangeEvent<HTMLSelectElement>) => dearer.pick(e.target.value)}
            sx={selectSx}
          >
            {ACT_MODEL_CHOICES.map((c) => (
              <option key={c.id} value={c.id}>
                {modelOptionLabel(c, onCredits)}
              </option>
            ))}
          </Box>
          {dearer.asking ? (
            <DearerModelConfirm asking={dearer.asking} current={model} onCredits={onCredits} confirm={dearer.confirm} cancel={dearer.cancel} />
          ) : (
            <Box sx={{ fontSize: 12, color: 'text.secondary', mt: 0.5 }}>{modelNote}</Box>
          )}
          <Box sx={{ fontSize: 13, fontWeight: 'bold', mt: 1, mb: 0.5 }}>Speed or smarts</Box>
          <Box
            component="select"
            aria-label="Speed or smarts"
            value={effort}
            onChange={(e: React.ChangeEvent<HTMLSelectElement>) => save(setEffort, effort, e.target.value, m?.setEffort?.bind(m))}
            sx={selectSx}
          >
            {ACT_EFFORT_CHOICES.map((c) => (
              <option key={c.id} value={c.id}>
                {c.label}
              </option>
            ))}
          </Box>
          <Box sx={{ fontSize: 12, color: 'text.secondary', mt: 0.5 }}>{effortNote}</Box>
        </>
      ) : (
        canChoose === false && (
          <Box data-model-locked="" sx={{ fontSize: 12, color: 'text.secondary' }}>
            Free adventures run on {DEFAULT_LABEL}, set for speed; a stuck one can be finished on Sonnet 5.5 with credits. Add your own
            Anthropic key to pick the model and how hard it thinks.
          </Box>
        )
      )}
      {status && (
        <Box data-model-message="" sx={{ fontSize: 12, mt: 0.5, color: 'warning.main' }}>
          {status}
        </Box>
      )}
      {/* The Assistant's other setting; drawn here so the copied shell's settings view needs no new seam. */}
      <ConsentSection />
    </Box>
  );
}
