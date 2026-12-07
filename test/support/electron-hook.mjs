// Module hooks that answer the bare specifier `electron` with a stand-in, so the add-on's own code loads under plain node.
// The package of that name is, outside Electron, only the path of the binary and offers no named exports.
const STAND_IN = 'tiamat-test:electron';
let names = [];

export function initialize(data) {
  names = data.names;
}

export function resolve(specifier, context, nextResolve) {
  return specifier === 'electron' ? { url: STAND_IN, shortCircuit: true } : nextResolve(specifier, context);
}

export function load(url, context, nextLoad) {
  if (url !== STAND_IN) return nextLoad(url, context);
  const lines = names.map((n) => (n === 'app' ? "export const app = { getPath: () => globalThis.__electronStandInUserData ?? '', getVersion: () => '0.0.0', isPackaged: true, on: () => {}, whenReady: () => Promise.resolve() };" : `export const ${n} = stand;`));
  const source = [
    "const stand = new Proxy(function () {}, { get: (_t, key) => (key === Symbol.toPrimitive ? () => '' : key === 'then' || typeof key === 'symbol' ? undefined : key === 'toString' || key === 'valueOf' ? () => '' : stand), apply: () => stand, construct: () => stand });",
    ...lines,
    'export default stand;',
  ].join('\n');
  return { format: 'module', source, shortCircuit: true };
}
