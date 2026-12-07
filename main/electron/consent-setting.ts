export interface ConsentSettingStore {
  load: () => boolean | null;
  save: (on: boolean) => void;
  /** Hands the choice to the acting loop (act-service.ts setAcceptCookiesWhenNeeded). */
  apply: (on: boolean) => void;
}

/**
 * "Accept cookies when a site won't work otherwise, and clear its cookies afterward": off unless the person turned
 * it on. Persisted beside the other settings and applied to the acting loop at startup and on every change, the
 * same shape as act-model-setting.ts. See addons/assistant/act/consent.ts for what it allows.
 */
export function createConsentSetting(store: ConsentSettingStore) {
  const stored = (): boolean => store.load() === true;
  return {
    hydrate: (): void => store.apply(stored()),
    get: (): boolean => stored(),
    set: (on: unknown): void => {
      if (typeof on !== 'boolean') throw new Error('The setting is on or off');
      store.save(on);
      store.apply(on);
    },
  };
}
