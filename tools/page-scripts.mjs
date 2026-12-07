#!/usr/bin/env node
// The page scripts the Browser's phone tests load: built from this repository's sources, on their own. The Browser's
// `export-page-scripts.mjs` reads the same files and exports from a checkout of this repository, and its `--check` fails
// when the JSON it committed no longer matches them, so the names and paths below are what that tool relies on.
//
//   node tools/page-scripts.mjs        prints the sha256 of the JSON text the sources produce
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

/** Name in the JSON -> [source, export]. */
export const PAGE_SCRIPTS = {
  DIGEST_SCRIPT: ['main/electron/digest-script.ts', 'DIGEST_SCRIPT'],
  FIND_BY_REF_FN: ['main/electron/find-by-ref.ts', 'FIND_BY_REF_FN'],
  SCRIPT_CLICK_BODY: ['main/electron/script-input.ts', 'SCRIPT_CLICK_BODY'],
  SCRIPT_FILL_BODY: ['main/electron/script-input.ts', 'SCRIPT_FILL_BODY'],
  SCRIPT_ENTER: ['main/electron/script-input.ts', 'SCRIPT_ENTER'],
};

/**
 * The JSON text the sources under `dir` produce, and the files the bundle read. Each source is bundled alone, so a
 * script that imported the Browser or Electron would fail here and not only in the Browser's check.
 */
export async function renderPageScripts(dir = root) {
  const buildDir = mkdtempSync(path.join(tmpdir(), 'page-scripts-'));
  try {
    const sources = [...new Set(Object.values(PAGE_SCRIPTS).map(([file]) => file))];
    const { metafile } = await build({
      metafile: true,
      entryPoints: sources.map((file) => path.join(dir, file)),
      outdir: buildDir,
      outbase: dir,
      bundle: true,
      format: 'esm',
      platform: 'node',
      external: ['electron'],
      outExtension: { '.js': '.mjs' },
      logLevel: 'silent',
    });
    const out = {};
    for (const [name, [file, exported]] of Object.entries(PAGE_SCRIPTS)) {
      const built = path.join(buildDir, file.replace(/\.ts$/, '.mjs'));
      if (!existsSync(built)) throw new Error(`the build did not produce ${file}`);
      const value = (await import(pathToFileURL(built).href))[exported];
      if (typeof value !== 'string' || value.length === 0) throw new Error(`${file} has no string export ${exported}`);
      out[name] = value;
    }
    const files = Object.keys(metafile.inputs).map((f) => path.relative(dir, path.resolve(f)).split(path.sep).join('/')).sort();
    return { text: JSON.stringify(out, null, 2) + '\n', files };
  } finally {
    rmSync(buildDir, { recursive: true, force: true });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { text, files } = await renderPageScripts();
  console.log(`page scripts: ${Object.keys(PAGE_SCRIPTS).length} built from ${files.length} files, sha256 ${createHash('sha256').update(text).digest('hex')}`);
}
