# tiamat-assistant

The Assistant add-on for [Tiamat Browser](https://github.com/Jojos-Creations/tiamat-browser), MPL-2.0 like the Browser's client.

It ships as a signed package, `assistant-<version>.tiaddon`, that the Browser installs from Settings, Add-ons. Its own privacy notice and terms are at trytiamat.com/assistant. What the add-on may rely on from the Browser is in [HOST_API.md](HOST_API.md); nothing else of the Browser's is a contract.

## State of this repository

This is the first commit: the add-on's build and manifest, lifted from `addons/assistant/` in the Browser repository. The Assistant's own sources (the acting loop, allowance session, key store and renderer) are still in the Browser repository and move here in a later change, after which the Browser deletes them.

Until then `main.ts` and `build.ts` import from the Browser's `electron/` folder (the two lines HOST_API.md lists), so the build runs only from a Browser checkout, where this folder is `addons/assistant/`.

## Signing

The add-on key is separate from the Browser release key and stays offline. `build.ts` prints the `minisign` command that signs the package; the Browser verifies it against the key built into it.
