/**
 * Builds the Assistant add-on: one esbuild bundle of its main-process side (dependencies inside, Electron and Node
 * outside because the Browser provides them) and one of its window code, packed into an unsigned `.tiaddon` by the
 * packer vendored in host/. Usage: tsx build.ts [outDir]   (default dist); signing is the offline step it prints.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build, type Plugin } from 'esbuild';
import type { AddonManifest } from './host-types.js';
import { MAIN_BUNDLE } from './host/main-bundle.js';
import { packAddon, signedComment } from './host/package.js';
import { buildAssistantRenderer, RENDERER_BUNDLE } from './build-renderer.js';

const here = path.dirname(fileURLToPath(import.meta.url));

/** The manifest fields the package carries, read from `manifest.json`; the packer adds the file checksums. */
export const ASSISTANT_META = JSON.parse(readFileSync(path.join(here, 'manifest.json'), 'utf8')) as Omit<AddonManifest, 'files'>;

/** Bundled CommonJS dependencies call `require` for Node modules; an ES module has none, so it is made from the bundle's own URL. */
const REQUIRE_SHIM = "import { createRequire as __createRequire } from 'node:module';\nconst require = __createRequire(import.meta.url);";

/**
 * Packages the Browser itself needs (it reads pages with them), so it keeps the one copy: the add-on takes them from the
 * host's `require` instead of carrying a second one, which would also have to find jsdom's worker file next to it.
 */
export const HOST_MODULES = ['jsdom', '@mozilla/readability'] as const;

const hostModules: Plugin = {
  name: 'host-modules',
  setup(b) {
    b.onResolve({ filter: new RegExp(`^(${HOST_MODULES.join('|').replace(/[/@]/g, '\\$&')})(/.*)?$`) }, (a) => ({ path: a.path, namespace: 'host-module' }));
    b.onLoad({ filter: /.*/, namespace: 'host-module' }, (a) => ({ contents: `module.exports = globalThis.__tiamatHostRequire(${JSON.stringify(a.path)});`, loader: 'js' }));
  },
};

/** Bundles both halves into `outDir` and writes the unsigned package beside them; resolves with the package's bytes and file name. */
export async function buildAssistantAddon(opts: { outDir: string }): Promise<{ archive: Uint8Array; archiveName: string }> {
  mkdirSync(opts.outDir, { recursive: true });
  const bundle = path.join(opts.outDir, MAIN_BUNDLE);
  await build({
    entryPoints: [path.join(here, 'main.ts')],
    outfile: bundle,
    bundle: true, platform: 'node', format: 'esm',
    target: 'node24',
    external: ['electron'],
    plugins: [hostModules],
    banner: { js: REQUIRE_SHIM },
    legalComments: 'none', logLevel: 'warning',
  });
  const renderer = path.join(opts.outDir, RENDERER_BUNDLE);
  await buildAssistantRenderer({ outFile: renderer });
  const archive = packAddon({ [MAIN_BUNDLE]: new Uint8Array(readFileSync(bundle)), [RENDERER_BUNDLE]: new Uint8Array(readFileSync(renderer)) }, ASSISTANT_META);
  const archiveName = `${ASSISTANT_META.id}-${ASSISTANT_META.version}.tiaddon`;
  writeFileSync(path.join(opts.outDir, archiveName), archive);
  return { archive, archiveName };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const outDir = path.resolve(process.argv[2] ?? path.join(here, 'dist'));
  const { archiveName } = await buildAssistantAddon({ outDir });
  const out = path.join(outDir, archiveName);
  console.log(`Packed ${out}. Sign it offline with:`);
  console.log(`minisign -S -s ~/.minisign/tiamat-addon.key -t "${signedComment(ASSISTANT_META.id, ASSISTANT_META.version)}" -m ${out} -x ${out}.sig`);
}
