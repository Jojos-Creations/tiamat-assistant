/**
 * What the Browser installs is the built package and its signature, so this builds the package with the vendored packer,
 * signs it with a key made here, and opens it with the vendored verifier the Browser's install runs: the signature, its
 * trusted comment, the manifest's checksums and the three files. The Browser's own store (install, the folder it keeps,
 * loading what was installed) is the Browser's to test.
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { unzipSync, zipSync } from 'fflate';
import { ASSISTANT_META, buildAssistantAddon } from '../build.js';
import { RENDERER_BUNDLE } from '../build-renderer.js';
import { MAIN_BUNDLE } from '../host/main-bundle.js';
import { openAddon, signedComment } from '../host/package.js';
import { SignatureError, verifyMinisign } from '../host/signature.js';
import { makeTestKey } from './support/minisign.js';

const key = makeTestKey();
const otherKey = makeTestKey('fedcba9876543210');
const comment = signedComment(ASSISTANT_META.id, ASSISTANT_META.version);
const sha256 = (data: Uint8Array): string => createHash('sha256').update(data).digest('hex');

let out: string;
let archive: Uint8Array;
let signature: string;
before(async () => {
  out = mkdtempSync(path.join(tmpdir(), 'signed-package-'));
  ({ archive } = await buildAssistantAddon({ outDir: out }));
  signature = key.signText(archive, comment);
});
after(() => rmSync(out, { recursive: true, force: true }));

const open = (over: Partial<Parameters<typeof openAddon>[0]> = {}) =>
  openAddon({ archive, signature, trustedKeys: [key.publicKeyText], expectId: ASSISTANT_META.id, browserVersion: ASSISTANT_META.minBrowserVersion, ...over });

test('the Assistant builds into a package that opens under a trusted signature, holding its manifest, main bundle and window bundle', () => {
  const { trustedComment } = verifyMinisign(archive, signature, [key.publicKeyText]);
  assert.equal(trustedComment, comment, 'the signature vouches for this add-on at this version');

  const opened = open();
  assert.equal(opened.manifest.id, ASSISTANT_META.id);
  assert.equal(opened.manifest.version, ASSISTANT_META.version);
  assert.equal(opened.manifest.minBrowserVersion, ASSISTANT_META.minBrowserVersion);
  assert.deepEqual(opened.manifest.hosts, ASSISTANT_META.hosts);
  assert.deepEqual(opened.manifest.legal, ASSISTANT_META.legal);

  const listed = [MAIN_BUNDLE, RENDERER_BUNDLE].sort();
  assert.deepEqual(Object.keys(opened.manifest.files).sort(), listed, 'the manifest lists the two bundles and nothing else');
  assert.deepEqual([...opened.files.keys()].sort(), listed);
  assert.deepEqual(Object.keys(unzipSync(archive)).sort(), ['manifest.json', ...listed].sort(), 'the archive holds the manifest and those two files');
  for (const name of listed) {
    const built = new Uint8Array(readFileSync(path.join(out, name)));
    assert.deepEqual(opened.files.get(name), built, `${name} in the package is the file that was built`);
    assert.equal(opened.manifest.files[name], sha256(built), `${name}'s checksum is its own`);
  }
});

test('the packed main bundle keeps Electron outside and every other dependency inside, and the window bundle is an add-on module', () => {
  const mainBundle = new TextDecoder().decode(open().files.get(MAIN_BUNDLE)!);
  assert.match(mainBundle, /from "electron"/, 'electron must stay outside the bundle');
  assert.ok(mainBundle.length > 200_000, 'the model and acting code are inside the bundle, not left to the base');
  const hostCopyOfJsdom = /xhr-sync-worker/;
  const leftImported = /\bfrom "(ai|@ai-sdk\/[a-z-]+|oauth4webapi|tldts)"/;
  assert.doesNotMatch(mainBundle, hostCopyOfJsdom, 'jsdom is the Browser\'s copy, taken through the host, not a second one inside the bundle');
  assert.doesNotMatch(mainBundle, leftImported, 'dependencies are bundled, not imported');
  assert.match('import a from "tldts";\nconst w = "xhr-sync-worker.js";', leftImported, 'positive control: the pattern for a left-over import matches one');
  assert.match('const w = "xhr-sync-worker.js";', hostCopyOfJsdom, 'positive control: the pattern for a second jsdom matches one');

  const renderer = new TextDecoder().decode(open().files.get(RENDERER_BUNDLE)!);
  assert.match(renderer, /export\s*\{[^}]*\bdefault\b[^}]*\}|export default/, 'the window bundle exports its add-on as default');
});

test('a package changed after it was signed is refused (mutation)', () => {
  assert.doesNotThrow(() => open(), 'control: the untouched package opens, so each refusal below is the change\'s');

  const flipped = new Uint8Array(archive);
  const middle = flipped.length >> 1;
  flipped[middle] = flipped[middle]! ^ 1;
  assert.throws(() => open({ archive: flipped }), (e: unknown) => e instanceof SignatureError && /does not match the package/.test(e.message), 'one byte of the archive');

  const truncated = archive.slice(0, archive.length - 1);
  assert.throws(() => open({ archive: truncated }), SignatureError, 'a byte short');

  assert.throws(() => open({ trustedKeys: [] }), (e: unknown) => e instanceof SignatureError && /not signed by a key this Browser trusts/.test(e.message), 'no trusted key');
  assert.throws(() => open({ trustedKeys: [otherKey.publicKeyText] }), SignatureError, 'a different key');
  assert.throws(() => open({ signature: otherKey.signText(archive, comment) }), SignatureError, 'signed by a key that is not trusted');
  assert.throws(() => open({ signature: signature.replace(comment, `${comment}1`) }), (e: unknown) => e instanceof SignatureError && /trusted comment was changed/.test(e.message), 'the trusted comment edited after signing');
  assert.throws(() => open({ signature: key.signText(archive, signedComment(ASSISTANT_META.id, '9.9.9')) }), (e: unknown) => e instanceof SignatureError && /different add-on or version/.test(e.message), 'a signature made for another version');
  assert.throws(() => open({ expectId: 'another' }), (e: unknown) => e instanceof SignatureError && /not another/.test(e.message), 'the package is for another add-on than the one being installed');
  assert.throws(() => open({ browserVersion: '0.0.1' }), (e: unknown) => e instanceof SignatureError && /needs Browser/.test(e.message), 'a Browser older than the manifest asks for');
});

test('a file swapped inside a package that is signed again is still refused, because the manifest holds each file\'s checksum', () => {
  const files = unzipSync(archive);
  const changed = { ...files, [MAIN_BUNDLE]: new TextEncoder().encode('export default { id: "assistant", register() {} };\n') };
  const forged = zipSync(Object.fromEntries(Object.entries(changed).map(([name, data]) => [name, [data, { mtime: new Date(1980, 0, 1).getTime() }]])));
  assert.throws(() => open({ archive: forged, signature: key.signText(forged, comment) }), (e: unknown) => e instanceof SignatureError && new RegExp(`${MAIN_BUNDLE} does not match its checksum`).test(e.message));
  const intact = zipSync(Object.fromEntries(Object.entries(files).map(([name, data]) => [name, [data, { mtime: new Date(1980, 0, 1).getTime() }]])));
  assert.doesNotThrow(() => open({ archive: intact, signature: key.signText(intact, comment) }), 'control: repacking the same files and signing again opens, so the refusal is the swapped file');
});
