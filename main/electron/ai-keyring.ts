/**
 * The person's own AI keys, one per company, in a single file sealed by the system's secure storage. Keys stay in the
 * main process: the renderer only ever hears the company, the last four characters and which one is active. No
 * Electron import, so a test can pass its own secure storage.
 */

import { existsSync, readFileSync, unlinkSync } from 'node:fs';
import { ANTHROPIC_MODEL, isAiCompany, lastFour, pickModel, type AiCompany } from '../../act/ai-keys.js';
import { hostLib } from '../../host-lib.js';
import type { SecureStorage } from '../../host-types.js';

/** Bump only with a reader for every older version kept beside it. */
export const KEYRING_VERSION = 1;

interface KeyringFile {
  version: number;
  active: AiCompany | null;
  keys: Partial<Record<AiCompany, string>>;
  /** The model picked from each company's own list when its key was checked. */
  models: Partial<Record<AiCompany, string>>;
}

/** What the renderer is told about one saved key. */
export interface SavedKeyView {
  company: AiCompany;
  last4: string;
  active: boolean;
  model: string;
}

/** The key the Assistant runs on, main process only. */
export interface ActiveKey {
  company: AiCompany;
  key: string;
  model: string;
}

/** The saved keys. Every write throws when the system has no secure storage, the file came from a newer build, or the file exists and could not be read. */
export interface AiKeyring {
  /** Every saved key as the renderer may see it, never the key itself. */
  list(): SavedKeyView[];
  /** The key the Assistant runs on, or null when none is saved. */
  active(): ActiveKey | null;
  /** Stores or replaces the company's key; the first key saved becomes active. */
  save(company: AiCompany, key: string, model?: string): void;
  /** Drops the company's key; if it was active, the first remaining key becomes active. */
  remove(company: AiCompany): void;
  /** Makes a saved key the active one; throws when the company has no key saved. */
  activate(company: AiCompany): void;
}

function empty(): KeyringFile {
  return { version: KEYRING_VERSION, active: null, keys: {}, models: {} };
}

function parse(text: string): KeyringFile | null {
  const raw = JSON.parse(text) as unknown;
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.version !== 'number' || !r.keys || typeof r.keys !== 'object') return null;
  const keys: Partial<Record<AiCompany, string>> = {};
  for (const [company, key] of Object.entries(r.keys as Record<string, unknown>)) {
    if (isAiCompany(company) && typeof key === 'string' && key) keys[company] = key;
  }
  const models: Partial<Record<AiCompany, string>> = {};
  if (r.models && typeof r.models === 'object') {
    for (const [company, model] of Object.entries(r.models as Record<string, unknown>)) {
      if (isAiCompany(company) && typeof model === 'string' && model) models[company] = model;
    }
  }
  const active = isAiCompany(r.active) && keys[r.active] ? r.active : null;
  return { version: r.version, active, keys, models };
}

/** The saved company that was saved first when the active one is gone, so removing a key never leaves none active. */
function firstSaved(file: KeyringFile): AiCompany | null {
  return (Object.keys(file.keys) as AiCompany[])[0] ?? null;
}

/**
 * `path` is the keyring; `legacyPath` is the single Anthropic key file earlier builds wrote, raw sealed bytes. The
 * legacy key moves into the keyring the first time the keyring is read, and the old file is then removed so a
 * removed key cannot come back from it.
 */
export function openAiKeyring(path: string, legacyPath: string, secure: SecureStorage, log: (msg: string) => void = () => {}): AiKeyring {
  let newerFormat = false;
  // Set by the last read: a file that exists but could not be opened must not be replaced by an empty ring plus one key.
  let unreadable = false;

  const write = (file: KeyringFile) => {
    if (!secure.available()) throw new Error('This computer has no secure storage, so keys cannot be saved here.');
    if (newerFormat) throw new Error('These keys were saved by a newer Tiamat Browser. Update it to change them.');
    if (unreadable) throw new Error('The saved keys could not be read, for example because the keychain is locked. They were left as they are; unlock it and try again.');
    hostLib().files.writeFileAtomic(path, secure.encrypt(JSON.stringify({ ...file, version: KEYRING_VERSION })).toString('base64'));
  };

  const read = (): KeyringFile => {
    unreadable = false;
    if (!secure.available()) return empty();
    if (existsSync(path)) {
      try {
        const parsed = parse(secure.decrypt(Buffer.from(readFileSync(path, 'utf8'), 'base64')));
        if (parsed) {
          newerFormat = parsed.version > KEYRING_VERSION;
          return parsed;
        }
      } catch {
        // Falls through to the unreadable case below.
      }
      unreadable = true;
      log('[ai-keys] keyring was unreadable; reading it as empty and refusing writes');
      return empty();
    }
    if (existsSync(legacyPath)) {
      try {
        const key = secure.decrypt(readFileSync(legacyPath)).trim();
        if (key) {
          const migrated: KeyringFile = { version: KEYRING_VERSION, active: 'anthropic', keys: { anthropic: key }, models: {} };
          write(migrated);
          unlinkSync(legacyPath);
          return migrated;
        }
      } catch {
        log('[ai-keys] the earlier saved key was unreadable; ignoring it');
      }
    }
    return empty();
  };

  const modelOf = (file: KeyringFile, company: AiCompany) => file.models[company] ?? pickModel(company, null) ?? ANTHROPIC_MODEL;

  return {
    list() {
      const file = read();
      return (Object.entries(file.keys) as Array<[AiCompany, string]>).map(([company, key]) => ({
        company,
        last4: lastFour(key),
        active: company === file.active,
        model: modelOf(file, company),
      }));
    },
    active() {
      const file = read();
      const company = file.active;
      const key = company ? file.keys[company] : undefined;
      return company && key ? { company, key, model: modelOf(file, company) } : null;
    },
    save(company, key, model) {
      const file = read();
      file.keys[company] = key.trim();
      if (model) file.models[company] = model;
      else delete file.models[company];
      // Default active is the first saved; a later key waits until the person picks it.
      file.active = file.active ?? company;
      write(file);
    },
    remove(company) {
      const file = read();
      delete file.keys[company];
      delete file.models[company];
      if (file.active === company) file.active = firstSaved(file);
      write(file);
    },
    activate(company) {
      const file = read();
      if (!file.keys[company]) throw new Error('That key is not saved.');
      file.active = company;
      write(file);
    },
  };
}
