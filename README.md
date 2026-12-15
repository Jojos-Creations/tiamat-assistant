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
| `tools/` | the test runner and its guards, the vendoring script, the page-script build, `act-bench/` (benches that need a built Browser, and the results `results/` keeps) |

## Commands

```sh
npm ci
npm run typecheck        # main process, window code and the server
npm test                 # every test, then the count against tools/test-baseline.json
npm run build -- [outDir]   # main.mjs, renderer.js and the unsigned assistant-<version>.tiaddon (default dist/)
npm run build:renderer   # the window bundle alone
```

`npm test` fails when the run reports a different number of tests or files than `tools/test-baseline.json`. When a change adds or removes tests, run `node tools/run-tests.mjs --update-baseline` and commit the new numbers with it.

## Page scripts the Browser's phone tests load

The Browser's phone app (`mobile/page-viewer`) is tested against five of this repository's page scripts: `DIGEST_SCRIPT`
(`main/electron/digest-script.ts`), `FIND_BY_REF_FN` (`find-by-ref.ts`) and `SCRIPT_CLICK_BODY`, `SCRIPT_FILL_BODY` and
`SCRIPT_ENTER` (`script-input.ts`). The Browser commits them as JSON, written by its own tool from a checkout of this
repository, and its release step runs that tool's `--check` against the commit it is about to ship:

```sh
# in the Browser's checkout, with this repository beside it (or named by --addon-dir / TIAMAT_ADDON_SOURCE_DIR)
node mobile/page-viewer/scripts/export-page-scripts.mjs --check --addon-dir ../tiamat-assistant
```

It fails when the JSON is stale; rerun it without `--check` and commit the JSON in the Browser. A change here to one of the
five scripts, or to a file they import, makes that check fail until the Browser has done so.

`node tools/page-scripts.mjs` builds the same scripts here and prints the sha256 of the JSON text: it is the `scripts`
hash in the Browser's `page-scripts.source.json`, and CI prints it on every run. `test/page-scripts.test.ts` holds the
names and paths the Browser's tool reads, and that the scripts build with nothing of the Browser beside them. Moving or
renaming one of the five is a change to the Browser's tool too.

## Signing

The add-on key is separate from the Browser release key, and nothing in this repository or its CI holds it. `npm run build` prints the `minisign` command that signs the package; it reads the key from `~/.minisign/` on the machine that ran the build, so the key is offline only if the build ran on another machine. Nothing ties the signed file to a commit CI passed; the packer is deterministic, so compare the package's sha256 with a clean build of the commit before signing. The Browser verifies the signature against the key built into it.

## How the Browser consumes it

The Browser installs the released, signed package through its add-on store. An unpackaged Browser also loads a built folder without signing, for quick local builds: name the folder in `TIAMAT_ADDON_DEV_DIRS` (the Browser's `docs/addons.md`). `npm run build -- <folder>` produces what it reads there.

## Host types

`host/` is regenerated from a Browser checkout, never edited: `npm run vendor:host -- <Browser checkout>`. HOST_API.md describes the procedure and the version gate (`minBrowserVersion` in `manifest.json`).
