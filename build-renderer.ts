/** The window half of the Assistant's package: one esbuild bundle of its renderer entry, sharing the Browser's React, MUI and phonux. */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build, type Plugin } from 'esbuild';

const here = path.dirname(fileURLToPath(import.meta.url));

/** The window bundle's file name in the package, the one the Browser's window imports from the add-on scheme. */
export const RENDERER_BUNDLE = 'renderer.js';

/** Where the Browser's window puts what it lends (client/src/tiamatbrowser/addonRenderer/lendHost.ts holds the same name, and a test holds them equal). */
export const RENDERER_HOST_GLOBAL = '__tiamatRendererHost';

/**
 * The window bundle shares the Browser's React, MUI and phonux, and takes the Browser's code from the renderer host API,
 * so each of those imports reads what the Browser lent at load instead of bundling a second copy.
 */
export const LENT_SPECIFIERS = /^(tiamat-renderer-host|react|react-dom|phonux|@mui\/.*|react\/jsx-runtime)$/;

const lentToWindow: Plugin = {
  name: 'lent-to-window',
  setup(b) {
    b.onResolve({ filter: LENT_SPECIFIERS }, (a) => ({ path: a.path, namespace: 'lent' }));
    b.onLoad({ filter: /.*/, namespace: 'lent' }, (a) => ({
      contents: a.path === 'tiamat-renderer-host' ? `module.exports = globalThis.${RENDERER_HOST_GLOBAL}.api;` : `module.exports = globalThis.${RENDERER_HOST_GLOBAL}.require(${JSON.stringify(a.path)});`,
      loader: 'js',
    }));
  },
};

/** Bundles the window half: the Assistant's renderer entry, its default export `{ id, register(host) }`. */
export async function buildAssistantRenderer(opts: { outFile: string }): Promise<void> {
  await build({
    entryPoints: [path.join(here, 'renderer', 'assistant', 'register.tsx')],
    outfile: opts.outFile,
    bundle: true,
    platform: 'browser',
    format: 'esm',
    target: 'es2022',
    jsx: 'automatic',
    plugins: [lentToWindow],
    legalComments: 'none',
    logLevel: 'warning',
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const outFile = path.resolve(process.argv[2] ?? path.join(here, 'dist', RENDERER_BUNDLE));
  await buildAssistantRenderer({ outFile });
  console.log(`Wrote ${outFile}`);
}
