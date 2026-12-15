# Tests that are not run by `npm test`

Everything under `test/` except `test/retired/` runs here with no Browser checkout, no Electron binary and no display:
`ci` installs none of them. The Assistant's other tests needed a Browser to run. The Browser's change that moves the
Assistant out of it deletes the ones that tested the Assistant, together with their fixtures. Of the 551 tests the
Browser's own folder held that were not carried here, 507 are retired (groups A to D and 47 of group F) and 44 test the
Browser itself, which keeps or restores them (group E and the other 34 of group F).

A retired test exists in the Browser's git history at tiamat-browser commit `210764e7`, and as a byte-identical copy
with its fixtures and probe scripts in `test/retired/` (see its README for what each group needs to run, and for the
one probe that differs). Group A, the
378 page-reading tests that open real Electron windows (the 9 of `act-bench-injection`, which guard the injection
boundary, among them), runs in CI on a push to `main` and on a pull request that changes `act/`, `main/electron/` or
`tools/act-bench/` (`.github/workflows/retired.yml`, `tools/run-retired.mjs`; the stage it builds and the Browser pin are
in `test/retired/README.md`). A pull request that changes none of those, or comes from a fork, does not run it, so a
change there that only a group A test would catch reaches `main` first and turns that push red. To check one before
merging, run `tools/headless.sh node tools/run-retired.mjs --browser <Browser checkout at the pin>` locally. Groups B, C,
D and the 47 of F are not run in any repository: a change that only one of them would catch has to be checked by
restoring that test into a Browser checkout before it ships.

**Before each signed release, run group B.** Its 33 tests drive the built desktop app through its window, run nowhere
in CI, and are the only tests that exercise the Assistant end to end in the app a person installs (the pay pause, the
site cards, guarded sites, the panel). In a Browser checkout at the commit in `tools/browser-pin.txt`, with its
dependencies and the Electron binary installed, copy `test/retired/test/` over the checkout's `test/` and this
repository's tree to `addons/assistant/` (the files import the add-on from there), then run the nine
`test/*-integration.test.ts` files under a display with the flags of the Browser's `npm test` script, naming only them:
`TSX_TSCONFIG_PATH=client/tsconfig.json tools/headless.sh npx tsx --test --test-timeout=900000
test/<file>-integration.test.ts`. Each builds the desktop app itself, one file at a time under its build lock. All 33
must pass, and the count must be 33, before the release is signed.

Counts are what `node:test` registers for the file, loops included. `tools/retired-baseline.json` holds group A's
(378 tests in 16 files), and the run fails when it reports another count or none.

| group | files | tests | what it needs | now |
| --- | --- | --- | --- | --- |
| A. page scripts under Electron | 16 | 378 | the Electron binary, and the Browser's `tsconfig.electron.json` to compile the add-on's modules beside its own | run in CI on a push to `main`, and on a pull request that changes `act/`, `main/electron/` or `tools/act-bench/` |
| B. the built desktop app | 9 | 33 | the production-built Browser desktop app, started under Electron and driven through its window | retired from CI; run by hand before each signed release (above) |
| C. the Browser's window | 3 | 39 | the Browser's own front page, workspace and notices, mounted in jsdom | retired |
| D. the Browser's account | 1 | 10 | the Browser's Tiamat account, workspace store and fake account server | retired |
| E. one test of a Browser module | 8 | 10 | a Browser module the test checks itself (below) | restored in the Browser |
| F. `web-panel.test.ts` | 1 | 81 | the Browser's front page and web panels (below) | 47 retired, 34 kept by the Browser |
| G. cut out of kept Browser files | 5 | 5 | the Browser's recording file, add-on removal, workspace and built app (below) | the Assistant's half retired |
| H. cut out of five more kept Browser files | 5 | 7 | the Browser's package.json and lockfile, add-on store, Electron, `ApiKeySection` and window loader (below) | the Assistant's half carried as 5 files of 19 tests, the rest the Browser's |

## A. Page scripts under Electron

Each file loads a page into a real Electron window and reads or acts on it with the add-on's page scripts and digest,
through `test/support/electron-probe.ts` (which compiles the Browser's `tsconfig.electron.json`) and a probe script.
CI runs them in a stage laid out as the Browser held them: the pinned Browser (`tools/browser-pin.txt`), whose `electron/`
and `src/` the probes lend the add-on, with this repository at `addons/assistant/`, under a virtual display. The Browser's
`tsconfig.electron.json` compiles both, so the files stay byte-identical.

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
  run, and nor is its message naming the store that could not be cleared. What is: the five hooks the Assistant registers,
  their order, that each clears its own store and deletes its files outright (a keyring that cannot be decrypted and the
  allowance device key included), and that the key hook points the acting loop at what the keyring holds even when a key
  file could not be deleted.

Not carried (the Assistant's half is retired; the original is `git show 210764e7:test/<file>.test.ts` in the Browser's history):

| Browser file, test | why it is not run here |
| --- | --- |
| `new-page-place`, Option+A with no page to work on opens a new page right of Home | asserts where the Browser's workspace puts the page: it mounts the Browser's `AppColumn`, `openNewPage` and the chord's matching in jsdom |
| `recording-setting`, RS5 a run records nothing with no setting file, and records once the file turns it on | writes the Browser's setting file (`RECORDING_FILE`, `writeKeepDays` from `electron/recording-setting.ts`) and reads the switch through the Browser's `lib.recording.enabled` |
| `addon-service`, removing the Assistant empties ... and tries all even when one fails | runs the Browser's `clearAddonData` and `ClearError` (`electron/addons/removal-hooks.ts`) over the Assistant's hooks, and reads its message |
| `page-panel-chrome-integration`, at the short step the pills inside the frame cover neither the page nor the Assistant panel | starts the production-built Browser desktop app under Electron and measures the Assistant panel's pills in its window by real input |
| `page-bar-integration`, a page that loaded shows its tools at once, and they work by real presses and keys (its "Give me a task" step, which opens the Assistant panel with the keyboard in its field) | the same built desktop app under Electron, as one scene with the Browser's page bar; the step is not separable from it |

## H. Assistant assertions cut out of five more kept Browser files

These tests also sat in Browser files the Browser keeps (`addon-packaging`, `addon-load-installed`, `addon-host`,
`addons-window`, `addon-renderer-builtin`). Each is carried here where the Assistant's own code can be held to it; what is
left is the Browser's.

Carried, running here with no Browser and no Electron:

| Browser file, test | now in |
| --- | --- |
| `addon-packaging`, every package the add-on's code imports is declared in the add-on's package.json, or lent by the Browser, or a Node module (and its planted-import negative control) | `package-imports`: the main side, the window side and the Browser's types, against this repository's `package.json`; the window side's lent packages are `LENT_SPECIFIERS`, the main side's are `HOST_MODULES` and Electron |
| `addon-load-installed`, the Assistant builds into a signed package whose main bundle registers the same channels under Electron | `signed-package`: the package is built with the vendored packer, signed with a key made in the test, and opened with the vendored `openAddon` (signature, trusted comment, manifest, checksums, `main.mjs` and `renderer.js` byte for byte), and refused after a flipped byte, an edited trusted comment, an untrusted key, another version, another id, an old Browser and a swapped file; `register-channels` and `built-package` hold what it registers |
| `addon-host`, the Assistant add-on registers exactly its channels and forwards wall events | `register-channels`: the channels (each once, all in the add-on's own namespaces, none of the Browser's ad blocking), the driven-page check, startup task, account link, run partition, removal hooks and `--act`, the wall event on `act-wall` through the lent sender, and the lent content blocker loaded into the run session. Run from source with the electron stand-in and the lent library of `test/hostFixture.ts`, in place of the compiled tree under Electron with the Browser's own library |
| `addons-window`, with the Assistant loaded its screens show, and a saved key makes the AI available | `addon-gated-window`: availability for a saved, environment and free-adventures key, none of them, an add-on that is not loaded (the key status is then not asked), and a list or status that fails |
| `addons-window`, AssistantSettings draws nothing without the add-on, and something with it | `addon-gated-window`, with the same check for the free-adventures and key entry (`accountSettings`) |
| `addon-renderer-builtin`, the packed window bundle shares the Browser's React, MUI and phonux | `renderer-bundle`: no lent package among the packages esbuild says were bundled, no mark of React's code, the reads from `__tiamatRendererHost` named, a bundle made without lending as the negative control and `tldts` as the bundled control, and the bundle run against a lent host to register its seams |

The stand-in for the Browser's window module (`test/support/rendererHost.ts`) now follows the declaration of
`loadedAddons` and `IfAddon`: the list is the bridge's `addons.list()`, and `IfAddon` draws its children only while the
add-on is on it. A bridge with no `addons` lists the Assistant, so a test that installs a bridge for one component need not
list it. `built-package` also holds ten channels, the single driven-page check and the run partition of the built bundle.

Not carried, the Browser's half:

| Browser file, test | why it is not run here |
| --- | --- |
| `addon-packaging`, the root package.json depends on the add-on by folder, keeps its source out of the app, and the lockfile links it | reads the Browser's own `package.json`, `package-lock.json` and electron-builder `build.files` for a `file:addons/assistant` dependency; the Browser now holds the opposite (it names no add-on folder) in its rewritten test |
| `addon-packaging`, the wiring check reports each way the packages could silently drop out of the app (negative controls) | the same: it copies the Browser's root package.json and removes lines from it |
| `addon-packaging`, the packages that moved to the add-on (`ai`, `unpdf`, `oauth4webapi`, `zod`) are no longer dependencies of the Browser | asserts on the Browser's own `dependencies` |
| `addon-load-installed`, the installed package is stored, loaded and registered under Electron (`store.install`, `store.activeDir`, and the probe script `addon-installed-probe.mjs`) | needs the Browser's `createAddonStore`, its trusted keys and acceptance rules, and the Browser's compile (`buildElectron`) and Electron to run the probe with the Browser's own library; the Assistant's side of it, that the package opens and that the built bundle registers, is `signed-package` and `built-package` |
| `addons-window`, a bridge that predates add-ons shows everything as before | the fallback is the Browser's `loadedAddons` (`WITHOUT_ADDON_API`), which this repository's stand-in only imitates, so a test here would read the stand-in |
| `addons-window`, the key settings keep the account and Safe Browsing parts but drop the Assistant ones without the add-on | mounts the Browser's `ApiKeySection`; the Assistant's parts of it are the `accountSettings` entry carried above |
| `addon-renderer-builtin`, the packed window bundle registers the same seams as the built-in one | compares with the Browser's `BUILT_IN_RENDERERS`, which no longer holds an Assistant to compare with |
| `addon-renderer-builtin`, every package the bundle reads from the host is one the Browser lends; the host throws for one it does not | needs the Browser's `LENT_PACKAGES` and `lendRendererHost`; here the bundle's reads are held to the packages the Browser's window is documented to lend, in `renderer-bundle` |
| `addon-renderer-builtin`, the build and the window name the same global | the Browser's `RENDERER_HOST_GLOBAL` is not here; `renderer-bundle` holds the build's name to the literal `__tiamatRendererHost` that `HOST_API.md` names |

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

Then 19 tests in 5 new files from group H: `package-imports` 3, `signed-package` 4, `register-channels` 4,
`addon-gated-window` 5 and `renderer-bundle` 3, so 1273 tests in 156 files. They are additions to what the 1020 held:
the groups' own counts above are unchanged.
