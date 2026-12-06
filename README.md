# tiamat-assistant

The Assistant add-on for Tiamat Browser, under MPL-2.0 like the Browser's client. It is optional: without it the Browser
has no AI of any kind.

It ships as a signed package, `assistant-<version>.tiaddon`, that the Browser installs from Settings, Add-ons. Its own privacy notice and terms are at trytiamat.com/assistant. What the add-on may rely on from the Browser is in [HOST_API.md](HOST_API.md); nothing else of the Browser's is a contract.

## State of this repository

This repository holds only the add-on's build, manifest and host notes so far. The Assistant's own sources (the acting
loop, allowance session, key store and renderer) still live in the Browser's repository, which is private, and move here
in a later change.

Until then `main.ts` and `build.ts` import from the Browser's `electron/` folder (the two lines HOST_API.md lists), so
this repository does not build on its own.

## Signing

The add-on key is separate from the Browser release key and stays offline. `build.ts` prints the `minisign` command that signs the package; the Browser verifies it against the key built into it.
