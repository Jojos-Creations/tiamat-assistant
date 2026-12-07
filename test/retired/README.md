# Retired tests

These are the Assistant's tests that need the Browser (groups A to D and F of `docs/test-coverage.md`), kept so that
running them here stays a small step. They are **not run** by `npm test`: the runner reads only `test/*.test.ts`, and
this folder is left out of the typecheck and out of the repository guards in `test/self-contained.test.ts`, because its
files import the Browser's modules and name its paths on purpose.

Every file is byte-identical to tiamat-browser commit `210764e7`, the last Browser commit that held them. Their paths
below this folder are their paths in that commit's repository root (`test/retired/test/x.test.ts` was `test/x.test.ts`),
so overlaying this folder on a Browser checkout restores them where their relative imports expect them.

Check that nothing was altered, from a Browser checkout that has that commit:

```sh
cd test/retired && find . -type f ! -name README.md | sed 's|^\./||' | while read -r f; do
  git -C <browser-checkout> show "210764e7:$f" | cmp - "$f" || echo "differs: $f"
done
```

## What is here

| group | files | tests | what it needs to run |
| --- | --- | --- | --- |
| A. page scripts under Electron | 15 `test/act-*.test.ts` and `consent-banners.test.ts` | 378 | the Electron binary and a display; the Browser's `test/support/electron-probe.ts` and `tsconfig.electron.json`; the probe scripts and pages in `test/fixtures/` (here) |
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
  `run-session-probe.mjs`, which group B starts under Electron.
- `tools/clickable-check.mjs`: runs under Electron against a compiled tree; it is not a test.

`tools/act-bench/` (pages, cases, scorer) is not copied: it is already at the root of this repository, and
`act-bench-injection.test.ts` imports `../tools/act-bench/injection/cases.mjs` from there.

## Not copied

The five tests of group G that were cut out of Browser files the Browser kept (`new-page-place`, `recording-setting`
RS5, `addon-service`, `page-panel-chrome-integration`, `page-bar-integration`): read them from the Browser commit with
`git show 210764e7:test/<file>.test.ts`.
