/**
 * The AI key box in Settings: the person's own AI keys, one box for every company. The company lights up from the key's shape
 * as it is pasted, with no network call; Save checks the key with that company before the main process stores it.
 * The plaintext lives here only while it is in the box, and no saved key ever comes back.
 */

import * as React from 'react';
import { useEffect, useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Chip from '@mui/material/Chip';
import { AI_COMPANIES, companyInfo, detectCompany, type AiCompany } from '../act/ai-keys.js';
import { bridge } from './assistantBridge.js';
import { refreshAiKey } from './aiKey.js';
import type { SavedKey } from './keyBoxBridge.js';
import { LocalAiRow } from './LocalAiRow.js';
import { SavedKeysList } from './SavedKeysList.js';

/** The status line for `hasKey`; `null` means the answer is still loading. */
export function keyStatusMessage(hasKey: boolean | null): string {
  if (hasKey === null) return 'Checking…';
  return hasKey ? 'A key is saved on this device.' : 'No key saved yet.';
}

const nameOf = (c: AiCompany) => companyInfo(c).name;

function listNames(names: string[]): string {
  return names.length < 2 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} or ${names[names.length - 1]}`;
}

/** The line under the company row, saying what the key's shape told us. */
export function detectHint(input: string, picked: AiCompany | null): string {
  if (!input.trim()) return 'Paste a key and its company lights up.';
  const found = detectCompany(input);
  if (picked && !found.includes(picked)) return `Using ${nameOf(picked)}, as you picked.`;
  if (found.length === 1) return `${nameOf(found[0]!)} lit up as you pasted. Tap another company if we guessed wrong.`;
  if (found.length > 1) return `This kind of key could be from ${listNames(found.map(nameOf))}. Tap the right one.`;
  return "We couldn't tell whose key this is. Tap its company.";
}

async function loadSaved(): Promise<SavedKey[]> {
  try {
    return (await bridge().keys?.list()) ?? [];
  } catch {
    return [];
  }
}

/** The settings box where a person pastes an AI key, sees whose it is, and manages the keys saved on this device. */
export function KeyBox() {
  const [saved, setSaved] = useState<SavedKey[] | null>(null);
  const [input, setInput] = useState('');
  const [picked, setPicked] = useState<AiCompany | null>(null);
  const [message, setMessage] = useState<{ text: string; ok: boolean } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void loadSaved().then((list) => !cancelled && setSaved(list));
    return () => {
      cancelled = true;
    };
  }, []);

  const company = picked ?? detectCompany(input)[0] ?? null;
  const candidates = detectCompany(input);

  const reload = async () => {
    setSaved(await loadSaved());
    void refreshAiKey();
  };

  const act = async (fn: () => Promise<void>) => {
    setBusy(true);
    setMessage(null);
    try {
      await fn();
    } catch (e) {
      setMessage({ text: e instanceof Error ? e.message : String(e), ok: false });
    } finally {
      setBusy(false);
    }
  };

  const save = () =>
    act(async () => {
      const keys = bridge().keys;
      if (!keys) throw new Error('This version of the Browser cannot save keys.');
      const result = await keys.save(input.trim(), company ?? undefined);
      if (!result.saved) {
        setMessage({ text: result.message, ok: false });
        return;
      }
      setInput('');
      setPicked(null);
      await reload();
      setMessage({ text: `Key checked, it works. Saved for ${nameOf(result.company)}.`, ok: true });
    });

  const activate = (c: AiCompany) =>
    act(async () => {
      await bridge().keys?.activate(c);
      await reload();
      setMessage({ text: `The Assistant now runs on ${nameOf(c)}.`, ok: true });
    });

  const remove = (c: AiCompany) =>
    act(async () => {
      await bridge().keys?.remove(c);
      await reload();
      setMessage({ text: `${nameOf(c)} key removed.`, ok: true });
    });

  return (
    <Box data-byok-section="">
        <Box sx={{ fontSize: 13, fontWeight: 'bold', mb: 0.5 }}>Add your AI key</Box>
        <Box sx={{ fontSize: 12, color: 'text.secondary', mb: 1.5 }}>
          Optional. Paste a key from any company below and the Assistant runs on it. Billed by that company to you, not
          Tiamat. Keys are stored encrypted on this device only and sent nowhere but that company. While the Assistant
          works, text and screenshots of the pages it works on are sent to the company whose key it uses.
        </Box>
        {saved !== null && saved.length === 0 && (
          <Box data-byok-status="" sx={{ fontSize: 12, mb: 1 }}>
            {keyStatusMessage(false)}
          </Box>
        )}
        <Box
          component="input"
          type="password"
          autoComplete="off"
          spellCheck={false}
          placeholder="Paste your key"
          aria-label="AI key"
          value={input}
          onChange={(e: React.ChangeEvent<HTMLInputElement>) => {
            setInput(e.target.value);
            setPicked(null);
            setMessage(null);
          }}
          sx={{
            display: 'block',
            width: '100%',
            boxSizing: 'border-box',
            font: 'inherit',
            fontSize: 13,
            p: 1,
            borderRadius: 1,
            border: '1px solid',
            borderColor: company ? 'primary.main' : 'divider',
            bgcolor: 'background.default',
            color: 'inherit',
          }}
        />
        <Box data-key-companies="" role="group" aria-label="Company" sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.75, mt: 1.25 }}>
          {AI_COMPANIES.filter((c) => !c.local).map((c) => {
            const on = c.id === company;
            const maybe = !on && candidates.includes(c.id);
            return (
              <Chip
                key={c.id}
                size="small"
                label={c.name}
                aria-pressed={on}
                data-company={c.id}
                color={on ? 'primary' : 'default'}
                variant={on || maybe ? 'filled' : 'outlined'}
                onClick={() => setPicked(c.id)}
                sx={{ opacity: on || maybe || !input.trim() ? 1 : 0.55 }}
              />
            );
          })}
        </Box>
        <Box data-key-hint="" sx={{ fontSize: 12, color: 'text.secondary', mt: 1 }}>
          {detectHint(input, picked)}
        </Box>
        {message && (
          <Box data-byok-message="" sx={{ fontSize: 12, mt: 1, fontWeight: 600, color: message.ok ? 'success.main' : 'warning.main' }}>
            {message.text}
          </Box>
        )}
        <Box sx={{ display: 'flex', justifyContent: 'flex-end', mt: 1.5 }}>
          <Button size="small" variant="contained" disabled={busy || !input.trim() || !company} onClick={() => void save()}>
            {busy ? 'Checking…' : 'Save and check'}
          </Button>
        </Box>
        <LocalAiRow busy={busy} onUsed={async (text) => {
          await reload();
          setMessage({ text, ok: true });
        }} />
        {saved !== null && saved.length > 0 && <SavedKeysList saved={saved} busy={busy} onActivate={activate} onRemove={remove} />}
      </Box>
  );
}
