import * as React from 'react';
import Box from '@mui/material/Box';
import ButtonBase from '@mui/material/ButtonBase';
import PushPinIcon from '@mui/icons-material/PushPin';
import { definePanel, useHost, type JsonValue, type PanelSummary, type PanelViewProps, type ViewWorkspace } from 'phonux';
import { isWebUrl } from 'tiamat-renderer-host';
import { withPanelKind } from 'tiamat-renderer-host';
import { PanelShell } from 'tiamat-renderer-host';
import { useRunByUid, type ActRun, type RunPin } from './actRuns.js';
import { WEB_VIEW } from 'tiamat-renderer-host';

export const DIGEST_TEMPLATE_ID = 'digest';
export const DIGEST_TITLE = 'Pinned digest';

/** What a digest panel is opened with; pictures stay out, so a saved workspace stays small, and come from the run while it is in memory. */
export interface DigestParams {
  run: string;
  goal: string;
  /** The run's last word: its answer, or how it ended. */
  outcome?: string;
  pins: { url: string; title: string; note?: string; by: RunPin['by'] }[];
}

export function digestParamsOf(panel: PanelSummary): DigestParams {
  const p = panel.params;
  const empty: DigestParams = { run: '', goal: '', pins: [] };
  if (!p || typeof p !== 'object' || Array.isArray(p)) return empty;
  const { run, goal, outcome, pins } = p as Record<string, JsonValue>;
  const kept: DigestParams['pins'] = [];
  for (const pin of Array.isArray(pins) ? pins : []) {
    if (!pin || typeof pin !== 'object' || Array.isArray(pin)) continue;
    const { url, title, note, by } = pin as Record<string, JsonValue>;
    // A saved or imported workspace may carry any string; only a web page may open from a card.
    if (typeof url !== 'string' || !isWebUrl(url)) continue;
    kept.push({
      url,
      title: typeof title === 'string' ? title : '',
      by: by === 'you' ? 'you' : 'assistant',
      ...(typeof note === 'string' && note ? { note } : {}),
    });
  }
  return {
    run: typeof run === 'string' ? run : '',
    goal: typeof goal === 'string' ? goal : '',
    ...(typeof outcome === 'string' && outcome ? { outcome } : {}),
    pins: kept,
  };
}

function hostOf(url: string): string {
  try {
    return new URL(url).host || url;
  } catch {
    return url;
  }
}

/** The answer a finished run gave, if its last turn was a `done` with one. */
function answerOf(run: ActRun): string | undefined {
  const last = run.receipt.at(-1)?.action;
  return last?.type === 'done' && last.value ? last.value : undefined;
}

function PinCard({ pin, screenshot, onOpen }: { pin: DigestParams['pins'][number]; screenshot?: string; onOpen: () => void }) {
  return (
    <ButtonBase
      data-digest-pin=""
      data-digest-pin-by={pin.by}
      onClick={onOpen}
      aria-label={`Open ${pin.title || pin.url}`}
      sx={{ display: 'flex', flexDirection: 'column', alignItems: 'stretch', textAlign: 'left', border: 1, borderColor: 'divider', borderRadius: 2, overflow: 'hidden', '&:hover': { bgcolor: 'action.hover' } }}
    >
      {screenshot && (
        <Box component="img" src={screenshot} alt="" sx={{ width: '100%', aspectRatio: '16 / 10', objectFit: 'cover', objectPosition: 'top', display: 'block', bgcolor: 'action.hover' }} />
      )}
      <Box sx={{ p: 1, display: 'flex', flexDirection: 'column', gap: 0.25 }}>
        <Box sx={{ fontSize: 13, fontWeight: 600, wordBreak: 'break-word' }}>{pin.title || hostOf(pin.url)}</Box>
        <Box sx={{ fontSize: 10, color: 'text.disabled' }}>
          {hostOf(pin.url)}
          {pin.by === 'you' ? ' · pinned by you' : ''}
        </Box>
        {pin.note && (
          <Box data-digest-note="" sx={{ fontSize: 12, color: 'text.secondary', wordBreak: 'break-word' }}>
            {pin.note}
          </Box>
        )}
      </Box>
    </ButtonBase>
  );
}

/** One adventure's pinned pages, so the person reads what it found instead of replaying every step. A card opens its page beside the digest. */
function DigestView({ panel }: PanelViewProps) {
  const { panels } = useHost();
  const digest = digestParamsOf(panel);
  const run = useRunByUid(digest.run);
  const pictures = new Map((run?.pins ?? []).map((pin) => [pin.url, pin.screenshot]));
  const open = (url: string) => panels.create({ view: WEB_VIEW, params: { url }, anchor: { panel: panel.id, position: 'right' } });
  return (
    <PanelShell panel={panel} title={DIGEST_TITLE} plain>
      <Box data-digest-panel="" sx={{ flex: 1, minHeight: 0, overflowY: 'auto', p: 1.5, display: 'flex', flexDirection: 'column', gap: 1.5 }}>
        {digest.goal && (
          <Box data-digest-goal="" sx={{ fontSize: 12, bgcolor: 'action.hover', borderRadius: 2, px: 1.5, py: 0.75, wordBreak: 'break-word' }}>
            {digest.goal}
          </Box>
        )}
        {digest.outcome && (
          <Box data-digest-outcome="" sx={{ fontSize: 12, fontWeight: 600, wordBreak: 'break-word' }}>
            {digest.outcome}
          </Box>
        )}
        {digest.pins.length === 0 ? (
          <Box sx={{ m: 'auto', fontSize: 13, color: 'text.disabled' }}>Nothing was pinned.</Box>
        ) : (
          digest.pins.map((pin) => <PinCard key={pin.url} pin={pin} screenshot={pictures.get(pin.url)} onOpen={() => open(pin.url)} />)
        )}
      </Box>
    </PanelShell>
  );
}

export const digestTemplate = withPanelKind(
  definePanel({
    id: DIGEST_TEMPLATE_ID,
    view: DigestView,
    settings: {
      title: DIGEST_TITLE,
      multiple: true,
      hostCreatable: false,
    },
  }),
  { thumbnailIcon: <PushPinIcon /> },
);

function digestParams(run: ActRun): DigestParams {
  const answer = answerOf(run);
  return {
    run: run.uid,
    goal: run.goal,
    ...(answer ? { outcome: answer } : {}),
    pins: run.pins.map(({ url, title, note, by }) => ({ url, title, by, ...(note ? { note } : {}) })),
  };
}

// A panel id is at most 48 characters, so it is not built from the run's uid.
let opens = 0;
const digestIds = new Map<string, string>();
const autoOpened = new Set<string>();

/** Shows `run`'s digest beside panel `anchor`: the one already open for it, else a new one. */
export function openRunDigest(workspace: ViewWorkspace, run: ActRun, anchor: string): void {
  const existing = digestIds.get(run.uid);
  const handle = existing ? workspace.panels.get(existing) : undefined;
  if (handle && handle.getState().status !== 'closed') {
    handle.show('person');
    return;
  }
  const opened = workspace.panels.addPanel(digestTemplate, { id: `digest-${Date.now().toString(36)}-${++opens}`, params: digestParams(run) as unknown as JsonValue });
  digestIds.set(run.uid, opened.id);
  opened.place({ anchor: { panel: anchor, position: 'right' } });
  opened.show('person');
}

/** Opens `run`'s digest the first time it ends with pinned pages; a panel that remounts later does not open it again. */
export function openDigestWhenDone(workspace: ViewWorkspace, run: ActRun, anchor: string): void {
  if (run.phase === 'browsing' || run.pins.length === 0 || autoOpened.has(run.uid)) return;
  autoOpened.add(run.uid);
  openRunDigest(workspace, run, anchor);
}
