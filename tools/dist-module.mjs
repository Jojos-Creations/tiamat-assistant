// Finds a compiled module under dist-electron/ by file name, wherever the build put it, so a tool that loads the
// acting loop's modules keeps working when their source folder changes. This repository's modules compile there with
// `npx tsc -p tsconfig.json --noEmit false --outDir dist-electron/addons/assistant`.
import { existsSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

/** The folders of dist-electron that hold compiled modules: the Browser's own, and one folder per add-on. */
export const DIST_ROOTS = ['electron', 'addons'];

function walk(dir) {
  const out = [];
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules') continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(full));
    else out.push(full);
  }
  return out;
}

/**
 * The one file named `name` (such as `actuate.js`) under `distDir`'s Browser and add-on folders. Throws when there is
 * none, so a tool never runs against nothing, and when there are several, so it never picks one by luck.
 */
export function findDistModule(distDir, name) {
  const found = DIST_ROOTS.flatMap((root) => walk(join(distDir, root))).filter((f) => f.endsWith(`/${name}`) || f.endsWith(`\\${name}`));
  if (found.length === 0) throw new Error(`${name} is not under ${distDir}; build it first (compile the add-on: npx tsc -p tsconfig.json --noEmit false --outDir dist-electron/addons/assistant)`);
  if (found.length > 1) throw new Error(`${name} is ambiguous under ${distDir}: ${found.map((f) => relative(distDir, f)).join(', ')}`);
  return found[0];
}

const defaultDist = fileURLToPath(new URL('../dist-electron', import.meta.url));

/** Imports the compiled module named `name` from `distDir` (this repository's dist-electron by default). */
export const importDist = async (name, distDir = defaultDist) => import(pathToFileURL(findDistModule(distDir, name)).href);

/** For a tool run under Electron, where an uncaught import error leaves the process hanging: says why and exits non-zero. */
export function exitWith(err) {
  console.error(`cannot load the compiled modules: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
}
