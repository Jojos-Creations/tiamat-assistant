# What the Assistant add-on may rely on from the Browser

This is the whole surface between the add-on and the base Browser; the add-on's own repository codes against only this.

- **Package**: `assistant-<version>.tiaddon`, a zip with `manifest.json` and `main.mjs` (a renderer bundle comes with the renderer seams). Signed offline with minisign; the Browser verifies it at install and re-checks the file checksums at every start.
- **Entry**: `main.mjs` is an ES module whose default export is `{ id: 'assistant', register(ctx) }`, called once at startup.
- **`ctx`**: `host` (channels only the app window may call: `handle`, `on`), `ipcMain`, `getMainWindow()`, and the stores the Browser owns (`playbackStore`, `gestureTracker`, `terms`, `aiKeyring`, `applyActiveAiKey`). The type is `AssistantContext` in `electron/addons/assistant.ts` until the move.
- **Outside the bundle**: `electron` and Node's own modules, which the bundle imports. `jsdom`, `@mozilla/readability` and `unpdf` are the Browser's copies, reached through `globalThis.__tiamatHostRequire`; the build plugin in `build.ts` rewires them. Everything else is bundled in.
- **Staging**: until the code moves, `main.ts` imports `../../electron/addons/assistant.js` and `build.ts` imports the packer from `../../electron/addons/package.js`. Those two lines are the only imports back into the base; the move replaces them with the add-on's own sources and a copy of the packer.
