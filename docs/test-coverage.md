# Tests that need the Browser

Everything under `test/` runs here with no Browser checkout, no Electron binary and no display: CI installs none of
them. These are the Assistant's tests that cannot, each left with the Browser that has what they need. A test listed
here is not weakened to fit: it is not run in this repository at all, so a change here that only these tests would catch
has to be checked from a Browser checkout before it ships.

| group | files | tests | what it needs |
| --- | --- | --- | --- |
| A. page scripts under Electron | 16 | 378 | the Electron binary, and the Browser's `tsconfig.electron.json` to compile the add-on's modules beside its own |
| B. the built desktop app | 9 | 33 | the production-built Browser desktop app, started under Electron and driven through its window |
| C. the Browser's window | 3 | 39 | the Browser's own front page, workspace and notices, mounted in jsdom |
| D. the Browser's account | 1 | 10 | the Browser's Tiamat account, workspace store and fake account server |
| E. one test of a Browser module | 8 | 10 | a Browser module the test checks itself (below) |
| F. `web-panel.test.ts` | 1 | 81 | the Browser's front page and web panels (below) |

Counts are what `node:test` registers for the file, loops included.

## A. Page scripts under Electron

Each file loads a page into a real Electron window and reads or acts on it with the add-on's page scripts and digest,
through `test/support/electron-probe.ts` (which compiles the Browser's `tsconfig.electron.json`) and a probe script.
Carrying them needs the Electron binary in CI, a virtual display, and a compile of this repository's own `tsconfig.json`
in place of the Browser's.

| file | tests |
| --- | --- |
| act-assistant-window | 7 |
| act-bench-injection | 9 |
| act-bench-misreads | 76 |
| act-checkout-signal | 5 |
| act-consent-reader | 20 |
| act-control-name | 18 |
| act-cover-regression | 31 |
| act-gaps-3-electron | 50 |
| act-iframe-digest | 32 |
| act-press-read | 10 |
| act-script-input | 4 |
| act-settle-read-reveal | 18 |
| act-stressfix-a | 13 |
| act-visible-text-integration | 75 |
| act-visible-text-subset | 3 |
| consent-banners | 7 |

Their fixtures (`act-assistant-window`, `act-bench-misreads`, `act-consent-reader`, `act-control-name`,
`act-cover-regression`, `act-gaps-3`, `act-iframe-digest`, `act-press-read`, `act-script-input`,
`act-settle-read-reveal`, `act-stressfix-a`, `act-visible-text`, `consent-banners`) and the probe scripts stay with them.
`tools/clickable-check.mjs` stays too: it runs under Electron against a compiled tree and is not a test.

## B. The built desktop app

Each file builds the Browser's desktop app (`test/support/exclusive-desktop-build`), starts it under Electron with a
stand-in for the model, and drives the Assistant through the window with real clicks.

| file | tests |
| --- | --- |
| actuation-nav-hooks-integration | 6 |
| actuation-window-integration | 2 |
| assistant-panel-integration | 3 |
| home-switch-during-run-integration | 1 |
| pay-pause-integration | 3 |
| phone-driver-integration | 3 |
| run-session-integration | 9 |
| site-card-integration | 1 |
| site-guard-integration | 5 |

## C. The Browser's window

| file | tests | what it mounts |
| --- | --- | --- |
| agent-workspace | 24 | the Browser's `AppColumn` and web-panel pages, with the Assistant's cover over them |
| spread-pins | 4 | the same, for the pins the Assistant spreads over the row |
| task-end-cue | 11 | the same, with the Browser's notice store and space row |

## D. The Browser's account

| file | tests | what it needs |
| --- | --- | --- |
| allowance-tiamat-app | 10 | `createTiamatAccount`, `createWorkspaceStore`, `registerAccountLink` and the fake account server, run against the Assistant's allowance client |

## E. One test of a Browser module

The rest of each file is carried. Each test below checks a Browser module's own behaviour, so a stand-in for the module
would only test the stand-in.

| file | test | what it needs |
| --- | --- | --- |
| act-assistant-guards | a permission refused to a page that is not a panel is told to the run, and the answer itself is unchanged; a panel's own refusal is not told | the Browser's permission broker (`electron/refusal-note.ts`, `electron/permission-refusals.ts`) |
| act-handlers-sender | reload-gate:mark-user-nav moves the gesture clock only for a webview the caller hosts | the Browser's `registerGestureHandlers` and `ReloadGateStore` |
| act-widget-actions | a refused permission is a short remark for the model, naming what was denied and that nothing was shared | the Browser's `permissionRemark` |
| act-widget-actions | a refused permission's remark comes first in a step's result, so a long read cannot push it out of the note the model gets | the Browser's `withPermissionRemark` |
| allowance-lite | the app counts Lite as paying ads off, without shortening a no-ads plan | the Ads add-on's `withLite` |
| assistant-act-probe | the Browser finds the probe by its flag once the add-on offers it, and not before | the Browser's dev-entry registry (`electron/addons/dev-entries.ts`) |
| free-adventures-one-signin | the link ask names the held balance and sends Keep them as tiamat-keep | the Browser's `TiamatLinkAskDialog` |
| free-adventures-one-signin | Not mine is sent as tiamat-separate, and what came of it is shown | the Browser's `TiamatLinkAskDialog` |
| other-pages-tick | the other pages are the live web panels beside the run's own with a webview, in row order, and a tick follows a panel to its webview | the Browser's `otherPages` registry |
| recordings-section | RL3 the notice before the first task has the line only when recording is on | the Browser's `TaskNotice` |

Two carried tests keep only their Assistant half, and the Browser's half is not run here:

- `allowance-alpha-friends`, "the app reads the invite from the account answer, and its words name no limit": the
  assertions on the Browser's invite text (`INVITE_TEXT`, `inviteShareText`, `inviteMailto` from `SheetInvite`) are
  dropped; the invite parsing and the refusal words are kept.
- `free-adventures-one-signin`, "with nothing to ask, there is no ask" (now "the link ask words name only what the
  account holds"): the assertion that the Browser's dialog draws nothing is dropped; the two `linkAskWhat` assertions are
  kept.

The Assistant half of `openTiamatMenu` in `free-adventures-one-signin` runs against a stand-in in
`test/support/rendererHost.ts` that follows the declaration in `host/renderer-host.d.ts`.

## F. `web-panel.test.ts`

The file has 87 tests. Six come over as `test/assistant-words.test.ts` (`describeWall`, `describeStep`, `stepCount`,
`fieldHint`, `formatReceiptAction`, `describeRunOutcome` twice, `keyStatusMessage`, `describeActStatus` and
`lastRunIssue`). The other 81 mount the Browser's whole front page (`mountPage`: workspace, History, web panels, the
Settings popup) in jsdom, so none of them runs without the Browser's `client/` code.

By title, 47 of the 81 are the Assistant's half: its run reaching `act.start`, the wall notice, the sign-in pop-ups,
free adventures, the failure report and outcome, the API-key and model sections of Settings, the Assistant panel, its
footer and `holdFocus`, the run switches, pins and the digest, and the Assistant's cover over the workspace. The other 34
are the Browser's own page: its pages, history, find row, page bar, zoom pill, reader view, downloads, search engine
and menu commands.

## Replaced, not carried

`addon-self-contained.test.ts` (6 tests) was the Browser's check that the Assistant folder reached nothing outside
itself. `test/self-contained.test.ts` does that for this repository.

## Reconciling the count

The Browser's own test folder held 80 files and 1020 tests of the Assistant: 463 tests in 50 files are
carried (457 from 49 files, plus the 6 of `assistant-words.test.ts`), 551 stay with the Browser (groups A to F: 378 +
33 + 39 + 10 + 10 + 81), and 6 are replaced. `tools/test-baseline.json` is the 762 tests of the files already here, plus
those 463, plus the 2 tests added to `test/self-contained.test.ts`.
