/**
 * Environment switches meant for development and tools/act-bench: a stand-in for the API, a bench key, a model,
 * other limits and timeouts, script-only input, a screenshot without the ask. A packaged app never reads them: anyone
 * who can set a variable before the app starts could otherwise send the person's key and page text to another server,
 * raise what a run may spend, or skip the ask before a screenshot goes to the model.
 *
 * act/ never imports Electron, so the add-on says at startup whether it is packaged (main.ts and act-live-deps.ts,
 * from `app.isPackaged`, the same flag act-bench-switch.ts is handed). Until it is told, plain Node (tests, scripts)
 * counts as unpackaged and Electron counts as packaged, so a path that forgets to say fails closed.
 */

let packaged: boolean | null = null;

/** Records whether the running app is a packaged release; `null` goes back to the default above. */
export function setPackaged(value: boolean | null): void {
  packaged = value;
}

/** Whether environment switches are ignored: a packaged app, or Electron before the add-on said otherwise. */
export function isPackagedApp(): boolean {
  return packaged ?? process.versions.electron !== undefined;
}

/** The development variable `name`, or undefined in a packaged app whatever the environment holds. */
export function devEnv(name: string, env: NodeJS.ProcessEnv = process.env, isPackaged: boolean = isPackagedApp()): string | undefined {
  return isPackaged ? undefined : env[name];
}
