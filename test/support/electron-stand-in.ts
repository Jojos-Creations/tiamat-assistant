/**
 * Lets a test import the add-on's own modules, which name `electron` for its main-process classes, under plain node.
 * Call `standInForElectron()` before the first dynamic import of such a module: a static import is hoisted above it.
 * Every name the sources import from `electron` is a value that can be called, constructed and read, and does nothing, except `app`, which
 * answers its path and version questions.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { register } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repo = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? sources(path.join(dir, e.name)) : /\.tsx?$/.test(e.name) ? [path.join(dir, e.name)] : []));
}

/** The value names `main.ts` and the folders it reaches import from `electron`; type-only names are left out. */
export function electronNamesUsed(): string[] {
  const names = new Set<string>();
  for (const file of [path.join(repo, 'main.ts'), ...sources(path.join(repo, 'main')), ...sources(path.join(repo, 'act'))]) {
    for (const m of readFileSync(file, 'utf8').matchAll(/^import\s+(?!type\b)([^;]*?)\s+from\s+['"]electron['"]/gm)) {
      const clause = m[1]!;
      for (const part of (/\{([^}]*)\}/.exec(clause)?.[1] ?? '').split(',')) {
        const name = part.trim();
        if (name && !name.startsWith('type ')) names.add(name.split(/\s+as\s+/)[0]!.trim());
      }
    }
  }
  return [...names];
}

export function standInForElectron(): string[] {
  const names = electronNamesUsed();
  register(pathToFileURL(path.join(repo, 'test', 'support', 'electron-hook.mjs')).href, { data: { names } });
  return names;
}

/** The folder the stand-in's `app.getPath()` answers with, for the code that reads `app.getPath('userData')`. */
export function setStandInUserData(dir: string): void {
  (globalThis as { __electronStandInUserData?: string }).__electronStandInUserData = dir;
}
