import type { AiCompany } from '../act/ai-keys.js';

/** What the renderer is told about one saved key: never the key, only its last four characters. */
export interface SavedKey {
  company: AiCompany;
  last4: string;
  active: boolean;
  model: string;
}

/** The main process's `keys:*` channels (addons/assistant/main/ipc/ai-key-handlers.ts). */
export interface KeyBoxBridge {
  list(): Promise<SavedKey[]>;
  /** Checks the key with the company before saving; `company` overrides the guess from the key's shape. */
  save(key: string, company?: AiCompany): Promise<{ saved: true; company: AiCompany } | { saved: false; message: string }>;
  activate(company: AiCompany): Promise<void>;
  remove(company: AiCompany): Promise<void>;
}
