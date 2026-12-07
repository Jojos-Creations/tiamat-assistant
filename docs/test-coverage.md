# Tests that are not run here

Everything under `test/` except `test/retired/` runs here with no Browser checkout, no Electron binary and no display:
CI installs none of them. The Assistant's other tests needed a Browser to run. The Browser's change that moves the
Assistant out of it deletes the ones that tested the Assistant, together with their fixtures. Of the 551 tests the
Browser's own folder held that were not carried here, 507 are retired (groups A to D and 47 of group F) and 44 test the
Browser itself, which keeps or restores them (group E and the other 34 of group F).

A retired test is not run in any repository. It exists in the Browser's git history at tiamat-browser commit `210764e7`,
and as a byte-identical copy with its fixtures and probe scripts in `test/retired/` (see its README for what each group
needs to run). Whether to run the Electron ones in this repository's CI, on `main` only or on every pull request, or to
drop them, is not decided. Until it is, a change here that only a retired test would catch has to be checked by
restoring that test into a Browser checkout before it ships.

| group | files | tests | what it needs | now |
| --- | --- | --- | --- | --- |
| A. page scripts under Electron | 16 | 378 | the Electron binary, and the Browser's `tsconfig.electron.json` to compile the add-on's modules beside its own | retired |
| B. the built desktop app | 9 | 33 | the production-built Browser desktop app, started under Electron and driven through its window | retired |
| C. the Browser's window | 3 | 39 | the Browser's own front page, workspace and notices, mounted in jsdom | retired |
| D. the Browser's account | 1 | 10 | the Browser's Tiamat account, workspace store and fake account server | retired |
| E. one test of a Browser module | 8 | 10 | a Browser module the test checks itself (below) | restored in the Browser |
| F. `web-panel.test.ts` | 1 | 81 | the Browser's front page and web panels (below) | 47 retired, 34 kept by the Browser |
| G. cut out of kept Browser files | 5 | 5 | the Browser's recording file, add-on removal, workspace and built app (below) | the Assistant's half retired |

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
`act-settle-read-reveal`, `act-stressfix-a`, `act-visible-text`, `consent-banners`: 246 files) and their probe scripts are
in `test/retired/test/fixtures/`. `tools/clickable-check.mjs`, which runs under Electron against a compiled tree and is
not a test, is in `test/retired/tools/`.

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
would only test the stand-in. The Browser tests each of them in its own files (`permission-refusals`,
`gesture-handlers-sender`, `ads-lite-off`, `dev-entries`, `tiamat-link-ask`, `other-pages-beside`, `task-notice`), under
rewritten titles; its `docs/removed-tests.md` says which.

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

The file had 87 tests. Six come over as `test/assistant-words.test.ts` (`describeWall`, `describeStep`, `stepCount`,
`fieldHint`, `formatReceiptAction`, `describeRunOutcome` twice, `keyStatusMessage`, `describeActStatus` and
`lastRunIssue`). The other 81 mount the Browser's whole front page (`mountPage`: workspace, History, web panels, the
Settings popup) in jsdom, so none of them runs without the Browser's `client/` code.

By title, 47 of the 81 are the Assistant's half: its run reaching `act.start`, the wall notice, the sign-in pop-ups,
free adventures, the failure report and outcome, the API-key and model sections of Settings, the Assistant panel, its
footer and `holdFocus`, the run switches, pins and the digest, and the Assistant's cover over the workspace. Those 47 are
retired; the file as it was, with all 87, is `test/retired/test/web-panel.test.ts`. The other 34 are the Browser's own
page: its pages, history, find row, page bar, zoom pill, reader view, downloads, search engine and menu commands, and
the Browser keeps them. The Browser's file now holds 37 tests: those 34, and 3 that it rewrote so they name no add-on
(the page that did not load, menu commands under an add-on cover, the Safe Browsing key field); the originals of those 3
are among the 47.

## G. Assistant tests that were cut out of files the Browser kept

These tests sat in Browser test files that the Browser keeps. The first table is what runs here now; the second is
what does not, with the exact reason.

Carried, each running here with the Browser's parts replaced by the stand-ins in `test/hostFixture.ts`,
`test/support/lent-context.ts` and `test/support/rendererHost.ts`:

| Browser file, test | now in |
| --- | --- |
| `alpha-terms`, act:start refuses before the terms are accepted, and hides passwords and cards until the money warning is read | `act-start-terms` (a guard with the two answers `TermsGuard` promises, in place of the Browser's `termsGuard(store)`) |
| `app-navigation`, the sites taken off a task are plain strings, a few of them, from the window's options only | `named-sites` |
| `app-navigation`, the chips show the same sites the run names: the start site first, then the goal's, none twice | `named-sites` |
| `driven-pages`, with the Assistant's check registered, a page is driven exactly while the run works in it | `driven-page` (registers the add-on and uses the check it gave the Browser, in place of the Browser's registry) |
| `fetch-timeouts`, the allowance server's Paddle calls have a time limit | `allowance-paddle-timeout` |
| `license`, server/ keeps its own proprietary license, which says the MPL does not cover it | `licenses` (which also holds the MPL text and the license id of this repository's own root) |
| `new-page-place`, Option+A with no page to work on opens a new page right of Home | `assistant-shortcut`: the Assistant's half only (below) |
| `recording-setting`, RS5 a run records nothing with no setting file, and records once the file turns it on | `recording-wiring`: the Assistant's half only (below) |
| `recording-setting`, RS6 the live run deps take their persistTurn from that wiring and read no other recording switch | `recording-wiring` |
| `release-settings`, the app reads baked settings when the environment names no server | `allowance-settings` (the baked settings written out, in place of the Browser's `releaseSettings`) |
| `release-settings`, the environment overrides baked settings | `allowance-settings` |
| `addon-service`, removing the Assistant empties the saved runs and recordings, every AI key, the sign-in and the guarded sites, and tries all even when one fails | `assistant-removal`: the Assistant's half only (below) |
| `byok-channels`, neither the main process nor the preload offers an unchecked way to save or clear a key | `byok-channels`: the Assistant's half, which holds its main-process handlers and its renderer api to the `byok:status` channel alone; the Browser keeps the preload half |
| `terms-gate-integration`, TG1 Accept unlocks only after all four ticks | `assistant-terms-point`: the Assistant's point in the terms list (`termsPoints`: its own id, not the red money point, its words); the gate and its run under Electron are the Browser's |

The original that read the Browser's startup, `assistant-startup`, is carried whole as `assistant-startup`: it registers the
add-on from source under node, with a stand-in for the `electron` module (`test/support/electron-stand-in.ts`), where the
original read the built app under Electron.

Three of those keep only the Assistant's half; the Browser's half is not run here:

- `assistant-shortcut`: the Browser's placement of the new page right of Home (`openNewPage`, `AppColumn`) is not run. What
  is: with no page that shows a site, asking for the Assistant asks for a new page and shows it to the person, and with
  one it opens the Assistant panel right of that page and asks for no new page.
- `recording-wiring`: the Browser's setting file (`RECORDING_FILE`, `writeKeepDays`, `lib.recording.enabled` reading it) is
  not run. What is: a run reads `lib.recording.enabled()` on every turn, so turning the choice on or off applies to the next
  step with no restart.
- `assistant-removal`: the Browser's `clearAddonData`, which runs every hook and collects what failed (`ClearError`), is not
  run, and nor is its message naming the store that could not be cleared. What is: the four hooks the Assistant registers,
  their order, that each clears its own store, and that the key hook points the acting loop at what the keyring holds even
  when a key could not be removed.

Not carried (the Assistant's half is retired; the original is `git show 210764e7:test/<file>.test.ts` in the Browser's history):

| Browser file, test | why it is not run here |
| --- | --- |
| `new-page-place`, Option+A with no page to work on opens a new page right of Home | asserts where the Browser's workspace puts the page: it mounts the Browser's `AppColumn`, `openNewPage` and the chord's matching in jsdom |
| `recording-setting`, RS5 a run records nothing with no setting file, and records once the file turns it on | writes the Browser's setting file (`RECORDING_FILE`, `writeKeepDays` from `electron/recording-setting.ts`) and reads the switch through the Browser's `lib.recording.enabled` |
| `addon-service`, removing the Assistant empties ... and tries all even when one fails | runs the Browser's `clearAddonData` and `ClearError` (`electron/addons/removal-hooks.ts`) over the Assistant's hooks, and reads its message |
| `page-panel-chrome-integration`, at the short step the pills inside the frame cover neither the page nor the Assistant panel | starts the production-built Browser desktop app under Electron and measures the Assistant panel's pills in its window by real input |
| `page-bar-integration`, a page that loaded shows its tools at once, and they work by real presses and keys (its "Give me a task" step, which opens the Assistant panel with the keyboard in its field) | the same built desktop app under Electron, as one scene with the Browser's page bar; the step is not separable from it |

## Replaced, not carried

`addon-self-contained.test.ts` (6 tests) was the Browser's check that the Assistant folder reached nothing outside
itself. `test/self-contained.test.ts` does that for this repository.

## Not a Browser test: the page scripts

The Browser's `page-viewer-scripts` test compared its committed JSON with the page scripts. The Browser's export tool now
reads them from a checkout of this repository, and its release step runs `--check` against it (README, "Page scripts the
Browser's phone tests load"). `test/page-scripts.test.ts` holds what that tool reads from here.

## Reconciling the count

The Browser's own test folder held 80 files and 1020 tests of the Assistant: 463 tests in 50 files are
carried (457 from 49 files, plus the 6 of `assistant-words.test.ts`), 551 are not carried, and 6 are replaced. The 551
are the groups A to F: 378 + 33 + 39 + 10 + 10 + 81. Of them 507 are retired (A to D, and 47 of F: 378 + 33 + 39 + 10 +
47) and 44 are the Browser's own (E's 10 and the other 34 of F).

`tools/test-baseline.json` is the 762 tests of the files already here, plus those 463, plus the 2 tests added to
`test/self-contained.test.ts`, which is 1227 tests in 138 files. Then 21 tests in 11 new files: `assistant-startup` 2,
`act-start-terms` 1, `named-sites` 2, `allowance-paddle-timeout` 1, `licenses` 3, `allowance-settings` 2,
`assistant-removal` 2, `driven-page` 1, `recording-wiring` 2, `assistant-shortcut` 2 and `page-scripts` 3, which is 1248
tests in 149 files. Then 6 tests: `byok-channels` 2 and `assistant-terms-point` 1 in two new files, `act-service-blocklist`
2 more and `self-contained` 1 more, so 1254 tests in 151 files.
