import { type ActEffort, isActEffort, isActModel } from '../../act/models.js';

export interface ActModelStore {
  load: () => string | null;
  save: (model: string) => void;
  /** Hands the model to the acting loop (addons/assistant/act/claude.ts setActModel). */
  apply: (model: string | null) => void;
}

/** The person's model choice: persisted beside the API key and applied to the acting loop at startup and on every change. */
export function createActModelSetting(store: ActModelStore) {
  const stored = (): string | null => {
    const model = store.load();
    return isActModel(model) ? model : null;
  };
  return {
    /** Applies the persisted choice; a missing or unknown one leaves the default in place. */
    hydrate: (): void => store.apply(stored()),
    get: (): string | null => stored(),
    set: (model: unknown): void => {
      if (!isActModel(model)) throw new Error('Unknown model');
      store.save(model);
      store.apply(model);
    },
  };
}

export interface ActEffortStore {
  load: () => string | null;
  save: (effort: ActEffort) => void;
  apply: (effort: ActEffort | null) => void;
}

/** The person's speed/smartness choice, kept and applied the same way as the model. */
export function createActEffortSetting(store: ActEffortStore) {
  const stored = (): ActEffort | null => {
    const effort = store.load();
    return isActEffort(effort) ? effort : null;
  };
  return {
    hydrate: (): void => store.apply(stored()),
    get: (): ActEffort | null => stored(),
    set: (effort: unknown): void => {
      if (!isActEffort(effort)) throw new Error('Unknown speed setting');
      store.save(effort);
      store.apply(effort);
    },
  };
}
