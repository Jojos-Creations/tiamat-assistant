/**
 * The "AI on this computer" row in the key box: Ollama or LM Studio, found running on this computer, usable with one
 * tap and no key. Looking only asks 127.0.0.1, so it runs each time Settings opens.
 */

import { useEffect, useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import type { FoundLocalAi, LocalAiServer } from '../act/local-ai.js';
import { bridge } from './assistantBridge.js';

/** The main process's `local-ai:*` channels (addons/assistant/main/ipc/local-ai-handlers.ts), on the same `keys` bridge; absent in older builds. */
interface LocalAiBridge {
  findLocal?(): Promise<FoundLocalAi[]>;
  useLocal?(server: LocalAiServer, model?: string): Promise<{ used: true; server: LocalAiServer; model: string } | { used: false; message: string }>;
}

const localBridge = (): LocalAiBridge | undefined => bridge().keys as LocalAiBridge | undefined;

/** The sentence beside one found app. */
export function localAiLine(found: FoundLocalAi): string {
  if (!found.picked) return `${found.name} is running, but has no chat model the Assistant can use yet.`;
  return `${found.name} is running, with ${found.picked}.`;
}

export function LocalAiRow({ busy, onUsed }: { busy: boolean; onUsed: (message: string) => Promise<void> }) {
  const [found, setFound] = useState<FoundLocalAi[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [working, setWorking] = useState(false);

  const look = async () => {
    try {
      setFound((await localBridge()?.findLocal?.()) ?? []);
    } catch {
      setFound([]);
    }
  };

  useEffect(() => {
    void look();
  }, []);

  if (!localBridge()?.findLocal) return null;

  const use = async (f: FoundLocalAi) => {
    setWorking(true);
    setError(null);
    try {
      const result = await localBridge()?.useLocal?.(f.server, f.picked ?? undefined);
      if (!result) throw new Error('This version of the Browser cannot use local AI.');
      if (!result.used) setError(result.message);
      else await onUsed(`The Assistant now runs on ${f.name} on this computer, with ${result.model}. Nothing it reads leaves this computer.`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setWorking(false);
    }
  };

  return (
    <Box data-local-ai="" sx={{ mt: 2, pt: 1.5, borderTop: '1px solid', borderColor: 'divider' }}>
      <Box sx={{ fontSize: 13, fontWeight: 'bold', mb: 0.5 }}>AI on this computer</Box>
      <Box sx={{ fontSize: 12, color: 'text.secondary', mb: 1 }}>
        Free, no key. If Ollama or LM Studio is running, the Assistant can use it, and the pages it reads stay on this
        computer. Small models are slower and make more mistakes than the big ones.
      </Box>
      {found === null && <Box sx={{ fontSize: 12 }}>Looking…</Box>}
      {found !== null && found.length === 0 && (
        <Box data-local-ai-none="" sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1, fontSize: 12 }}>
          <span>None found. Open Ollama or LM Studio, then look again.</span>
          <Button size="small" disabled={busy || working} onClick={() => void look()}>
            Look again
          </Button>
        </Box>
      )}
      {found?.map((f) => (
        <Box
          key={f.server}
          data-local-ai-found={f.server}
          sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1, fontSize: 13, py: 0.5 }}
        >
          <span>{localAiLine(f)}</span>
          <Button size="small" variant="outlined" disabled={busy || working || !f.picked} onClick={() => void use(f)}>
            Use it
          </Button>
        </Box>
      ))}
      {error && (
        <Box data-local-ai-error="" sx={{ fontSize: 12, mt: 1, fontWeight: 600, color: 'warning.main' }}>
          {error}
        </Box>
      )}
    </Box>
  );
}
