# tiamat-assistant

The Assistant add-on for Tiamat Browser, under MPL-2.0 like the Browser's client. It is optional: without it the Browser
has no AI of any kind.

This repository builds the signed package `assistant-<version>.tiaddon`, which the Browser installs from Settings, Add-ons. It holds the add-on's main-process code (the acting loop, allowance session, key store), its window code, and the allowance server the add-on talks to (`server/allowance`, a Cloudflare Worker). Its own privacy notice and terms are at trytiamat.com/assistant. What the add-on may rely on from the Browser is in [HOST_API.md](HOST_API.md); nothing else of the Browser's is a contract.

Everything builds, typechecks and tests here with no Browser checkout beside it.

## Layout

| path | what |
| --- | --- |
| `main.ts`, `main/` | the main-process entry (`register(ctx)`), its IPC handlers (`main/ipc/`) and the acting loop and allowance modules (`main/electron/`) |
| `act/` | the acting loop's pure code, which the window and the server also compile |
| `renderer/` | the window code; its entry is `renderer/assistant/register.tsx` |
| `server/allowance/` | the allowance Worker (billing, ledger, sign-in), deployed from here |
| `host/` | vendored from the Browser: the packer and declarations of what the Browser lends. Generated, never edited |
| `host-types.ts`, `host-lib.ts` | the add-on's list of Browser types it uses, and the lent helpers kept at register time |
| `test/` | the tests; `test/hostFixture.ts` stands in for what the Browser lends. The tests that need the Browser are listed in [docs/test-coverage.md](docs/test-coverage.md) |
| `tools/` | the test runner and its guards, the vendoring script, `act-bench/` (benches that need a built Browser) |

## Commands

```sh
npm ci
npm run typecheck        # main process, window code and the server
npm test                 # every test, then the count against tools/test-baseline.json
npm run build -- [outDir]   # main.mjs, renderer.js and the unsigned assistant-<version>.tiaddon (default dist/)
npm run build:renderer   # the window bundle alone
```

`npm test` fails when the run reports a different number of tests or files than `tools/test-baseline.json`. When a change adds or removes tests, run `node tools/run-tests.mjs --update-baseline` and commit the new numbers with it.

## Signing

The add-on key is separate from the Browser release key and stays offline. `npm run build` prints the `minisign` command that signs the package; the Browser verifies it against the key built into it. Nothing in this repository holds a key.

## How the Browser consumes it

The Browser installs the released, signed package through its add-on store. A Browser change that loads a built folder without signing, for quick local builds, is not in the Browser yet; `npm run build -- <folder>` produces what it would read.

## Host types

`host/` is regenerated from a Browser checkout, never edited: `npm run vendor:host -- <Browser checkout>`. HOST_API.md describes the procedure and the version gate (`minBrowserVersion` in `manifest.json`).
