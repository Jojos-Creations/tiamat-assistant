import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import { companyInfo, type AiCompany } from '../act/ai-keys.js';
import type { SavedKey } from './keyBoxBridge.js';

const nameOf = (c: AiCompany) => companyInfo(c).name;

/** The saved keys under the key box: one active, the others a tap away, each removable. */
export function SavedKeysList({ saved, busy, onActivate, onRemove }: {
  saved: SavedKey[];
  busy: boolean;
  onActivate: (c: AiCompany) => void;
  onRemove: (c: AiCompany) => void;
}) {
  return (
    <Box data-saved-keys="" sx={{ mt: 2, pt: 1.5, borderTop: '1px solid', borderColor: 'divider' }}>
      <Box sx={{ fontSize: 13, fontWeight: 'bold', mb: 0.5 }}>Saved keys</Box>
      {saved.map((k) => (
        <Box
          key={k.company}
          data-saved-key={k.company}
          sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1, fontSize: 13, py: 0.5 }}
        >
          <span>
            {nameOf(k.company)}{' '}
            {companyInfo(k.company).local ? (
              <Box component="span" sx={{ color: 'text.secondary' }}>on this computer, {k.model}</Box>
            ) : (
              <Box component="span" sx={{ color: 'text.secondary', fontFamily: 'monospace' }}>••••{k.last4}</Box>
            )}
          </span>
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5, fontSize: 12, color: 'text.secondary' }}>
            {k.active ? (
              <Box component="span" data-key-active="" sx={{ px: 1 }}>
                Active
              </Box>
            ) : (
              <Button size="small" disabled={busy} onClick={() => onActivate(k.company)}>
                Use this one
              </Button>
            )}
            <Button size="small" color="inherit" disabled={busy} onClick={() => onRemove(k.company)}>
              Remove
            </Button>
          </Box>
        </Box>
      ))}
    </Box>
  );
}
