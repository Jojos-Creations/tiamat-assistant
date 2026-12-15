# Retired tests

These are the Assistant's tests that need the Browser (groups A to D and F of `docs/test-coverage.md`). Group A, the 378
page-reading tests that open real Electron windows, runs in CI on a push to `main` and on a pull request that changes
`act/`, `main/electron/` or `tools/act-bench/` (see "Running group A"); group B is run by hand before each signed release
(`docs/test-coverage.md` says how); the rest are kept so that running them stays a small step, and run nowhere. `npm test` runs none of them: its runner reads only
`test/*.test.ts`, and this folder is left out of the typecheck and out of the repository guards in
`test/self-contained.test.ts`, because its files import the Browser's modules and name its paths on purpose.

Every file but one is byte-identical to tiamat-browser commit `210764e7`, the last Browser commit that held them. The
one is `test/fixtures/act-script-input/probe.mjs`, which has one more statement: it tells the add-on that the probe is
not a packaged app (`act/dev-env.ts`), as the add-on's register does, because a packaged app ignores
`ACT_SCRIPT_INPUT` and the probe loads the modules without register. Their paths
below this folder are their paths in that commit's repository root (`test/retired/test/x.test.ts` was `test/x.test.ts`),
so overlaying this folder on a Browser checkout restores them where their relative imports expect them.

Check that nothing else was altered, from a Browser checkout that has that commit (it prints that one file as differing):

```sh
cd test/retired && find . -type f ! -name README.md | sed 's|^\./||' | while read -r f; do
  git -C <browser-checkout> show "210764e7:$f" | cmp - "$f" || echo "differs: $f"
done
```

## Running group A

`.github/workflows/retired.yml` runs on a push to `main`, and on a pull request from this repository that changes
`act/`, `main/electron/` or `tools/act-bench/`, and calls `tools/headless.sh node tools/run-retired.mjs --browser
<checkout>`. Run that yourself to check any other change before merging;
it needs `npm ci` here (with the Electron binary), a Browser checkout at the commit in `tools/browser-pin.txt` with
`npm ci --ignore-scripts` run in it, and `xvfb-run` for a display.

The tests are not edited (but for that one probe). They import `../addons/assistant/...`, and the probes load
`dist-electron/addons/assistant/...`, so the runner builds a stage in a temporary folder with that layout: the pinned
Browser's tracked files, this repository's under `addons/assistant/`, `tools/act-bench/`, this folder's `test/` and
`tools/`, and one `node_modules` linking this repository's packages first and the Browser's after. The Browser's
`tsconfig.electron.json` gets the add-on's files added to its `include`, and the Browser's `electron-probe.ts` builds
that into a folder per file and runs each probe under Electron. `test/support/lent-library.mjs` here is the Browser's
file at `210764e7`, which the stage lays over its current one: the probes call its `lendBuilt` to lend the add-on what
the Browser lends it, and the current file has no such function. The injection bench is started by a test that names no
Browser build, so the runner builds the Browser alone into the stage and passes it as `TIAMAT_HOST_BUILD`, and passes `ACT_BENCH_ADDON_DIR` so
the bench finds the add-on below `addons/assistant/` in the test's build.

The run compares what the count reporter says it saw with `tools/retired-baseline.json` and fails on zero tests, on any
other count, on a missing display and on a Browser checkout that is not at the pin. Change the baseline with
`--update-baseline` in the commit that adds or removes a group A test. Naming test files on the command line runs only
those and skips the baseline check, so only a full run is protected against a lost or emptied test.

The pin is a commit of the Browser whose `electron/` and `src/` build with this repository's add-on and whose
`test/support/electron-probe.ts` and `tsconfig.electron.json` the tests can use. Move it in a commit of its own, and run
the tests against the new commit first. The Browser is private, so the workflow reads it with the `BROWSER_READ_TOKEN`
secret, a token with read access to its contents.

## What is here

| group | files | tests | what it needs to run |
| --- | --- | --- | --- |
| A. page scripts under Electron | 15 `test/act-*.test.ts` and `consent-banners.test.ts` | 378 | run in CI on a push to `main`: the Electron binary and a display; the Browser's `test/support/electron-probe.ts`, `tsconfig.electron.json`, `electron/` and `src/`; the probe scripts and pages in `test/fixtures/` (here) |
| B. the built desktop app | 9 `test/*-integration.test.ts` | 33 | the Browser's production build, `test/support/exclusive-desktop-build.ts`, `ads-chosen.ts`, the Electron binary; the four `test/support/*-probe.mjs` (here) |
| C. the Browser's window | `agent-workspace`, `spread-pins`, `task-end-cue` | 39 | the Browser's `client/` (`AppColumn`, web-panel pages, notice store) in jsdom |
| D. the Browser's account | `allowance-tiamat-app` | 10 | the Browser's `createTiamatAccount`, workspace store, `registerAccountLink` and `test/support/fake-account-server.ts` |
| F. `web-panel` | `web-panel.test.ts`, the whole original of 87 tests | 47 of the 81 that mount the front page | the Browser's whole front page in jsdom; the Browser keeps 37 tests of the file, 34 as written and 3 rewritten to name no add-on |

The tests import the add-on at its old place, `../addons/assistant/...`. That path is now this repository's root, so
each such import has to be rewritten (`../addons/assistant/act/x.js` is `act/x.js` here) or the add-on checked out at
`addons/assistant/` in the Browser checkout.

## Fixtures and probes

- `test/fixtures/`: 13 folders, 246 files, the pages and probe scripts that group A serves
  and spawns (`act-assistant-window`, `act-bench-misreads`, `act-consent-reader`, `act-control-name`,
  `act-cover-regression`, `act-gaps-3`, `act-iframe-digest`, `act-press-read`, `act-script-input`,
  `act-settle-read-reveal`, `act-stressfix-a`, `act-visible-text`, `consent-banners`).
- `test/support/`: `actuation-window-probe.mjs`, `nav-hooks-probe.mjs`, `phone-driver-probe.mjs`,
  `run-session-probe.mjs`, which group B starts under Electron, and `lent-library.mjs`, which group A's probes load.
- `tools/clickable-check.mjs`: runs under Electron against a compiled tree; it is not a test.

`tools/act-bench/` (pages, cases, scorer) is not copied: it is already at the root of this repository, and
`act-bench-injection.test.ts` imports `../tools/act-bench/injection/cases.mjs` from there.

## Not copied

The five tests of group G that were cut out of Browser files the Browser kept (`new-page-place`, `recording-setting`
RS5, `addon-service`, `page-panel-chrome-integration`, `page-bar-integration`): read them from the Browser commit with
`git show 210764e7:test/<file>.test.ts`.
