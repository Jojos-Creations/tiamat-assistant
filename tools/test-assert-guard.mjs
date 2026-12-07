// Preloaded into each test file's own process, and imported by test/support/jsdom-globals.ts so a file run on its own
// has it too. node:assert words a failed comparison by printing both operands 1000 levels deep with getters on and
// custom inspectors off, so a jsdom node drags in its whole document and window: gigabytes for one failed assertion.
// When an operand is or holds a DOM node, compare here and fail with one line per operand instead.
import assert, { AssertionError } from 'node:assert';
import { syncBuiltinESMExports } from 'node:module';
import { inspect, isDeepStrictEqual } from 'node:util';

const INSTALLED = Symbol.for('tiamat.test-assert-guard');
const HOLD_DEPTH = 4;
const TEXT_MAX = 60;

// Nothing here may run an operand's code: node's own equal never reads a property, and a getter or a revoked proxy
// must not turn a comparison that holds into a throw. So only prototypes and own data properties are read.
const own = (v, key) => Object.getOwnPropertyDescriptor(v, key)?.value;

// jsdom tags its interface prototypes; a plain object shaped like a node (a DevTools DOM.Node) is not one.
function domKind(v) {
  for (let proto = Object.getPrototypeOf(v); proto; proto = Object.getPrototypeOf(proto)) {
    const tag = own(proto, Symbol.toStringTag);
    if (tag === 'Node' || tag === 'Window') return tag;
  }
  return null;
}

function holds(v, depth) {
  if (v === null || typeof v !== 'object') return false;
  if (domKind(v)) return true;
  if (depth === 0) return false;
  if (Array.isArray(v)) {
    for (let i = 0; i < v.length; i++) if (holds(own(v, String(i)), depth - 1)) return true;
    return false;
  }
  const proto = Object.getPrototypeOf(v);
  if (proto === Set.prototype) {
    for (const item of Set.prototype.values.call(v)) if (holds(item, depth - 1)) return true;
    return false;
  }
  if (proto === Map.prototype) {
    for (const [key, item] of Map.prototype.entries.call(v)) if (holds(key, depth - 1) || holds(item, depth - 1)) return true;
    return false;
  }
  if (proto !== Object.prototype && proto !== null) return false;
  for (const key of Object.keys(v)) if (holds(own(v, key), depth - 1)) return true;
  return false;
}

/** True when the value is a DOM node or window, or an array, Set, Map or plain object holding one in a data property. */
export function holdsDomNode(v, depth = HOLD_DEPTH) {
  try {
    return holds(v, depth);
  } catch {
    return false;
  }
}

const clip = (s) => (s.length > TEXT_MAX ? `${s.slice(0, TEXT_MAX)}...` : s);

function describeNode(node) {
  if (domKind(node) === 'Window') return '[window]';
  if (node.nodeType !== 1) return `[${node.nodeName}${node.nodeType === 3 ? ` ${JSON.stringify(clip(node.data ?? ''))}` : ''}]`;
  const attrs = [...node.attributes].map((a) => ` ${a.name}=${JSON.stringify(clip(a.value))}`).join('');
  const text = clip((node.textContent ?? '').trim().replace(/\s+/g, ' '));
  return `<${node.localName}${clip(attrs)}>${text ? ` ${JSON.stringify(text)}` : ''}`;
}

function describeHeld(v, depth) {
  if (!holds(v, depth)) return clip(inspect(v, { depth: 2, breakLength: Infinity }));
  if (domKind(v)) return describeNode(v);
  const list = (items) => `${items.slice(0, 10).map((item) => describeHeld(item, depth - 1)).join(', ')}${items.length > 10 ? ', ...' : ''}`;
  if (Array.isArray(v)) return `[${list(v.map((_, i) => own(v, String(i))))}]`;
  const proto = Object.getPrototypeOf(v);
  if (proto === Set.prototype) return `Set(${v.size}) { ${list([...Set.prototype.values.call(v)])} }`;
  if (proto === Map.prototype) return `Map(${v.size}) { ${list([...Map.prototype.entries.call(v)])} }`;
  return `{ ${Object.keys(v).slice(0, 10).map((key) => `${key}: ${describeHeld(own(v, key), depth - 1)}`).join(', ')} }`;
}

/** One short line for a value that holds a DOM node; a node is named by its tag, attributes and the start of its text. */
export function describe(v) {
  try {
    return describeHeld(v, HOLD_DEPTH);
  } catch {
    return '[a value holding a DOM node]';
  }
}

const WORDING = {
  equal: 'to be loosely equal',
  notEqual: 'to be loosely unequal',
  strictEqual: 'to be strictly equal',
  notStrictEqual: 'to be strictly unequal',
  deepStrictEqual: 'to be strictly deep-equal',
  notDeepStrictEqual: 'not to be strictly deep-equal',
};

const HOLDS = {
  equal: (a, b) => a == b || (a !== a && b !== b),
  notEqual: (a, b) => !(a == b || (a !== a && b !== b)),
  strictEqual: (a, b) => Object.is(a, b),
  notStrictEqual: (a, b) => !Object.is(a, b),
  deepStrictEqual: (a, b) => isDeepStrictEqual(a, b),
  notDeepStrictEqual: (a, b) => !isDeepStrictEqual(a, b),
};

function guarded(original, operator) {
  const wrapper = function (actual, expected, message) {
    if (arguments.length < 2 || !(holdsDomNode(actual) || holdsDomNode(expected))) return Reflect.apply(original, this, arguments);
    if (HOLDS[operator](actual, expected)) return;
    if (message instanceof Error) throw message;
    const shown = { actual: describe(actual), expected: describe(expected) };
    throw new AssertionError({
      message: `${message === undefined ? `Expected values ${WORDING[operator]}` : message}\n  actual:   ${shown.actual}\n  expected: ${shown.expected}`,
      ...shown,
      operator,
      stackStartFn: wrapper,
    });
  };
  return wrapper;
}

// The loose assert.deepEqual and assert.notDeepEqual have no comparison this file can borrow; they stay as they are.
// Every test here imports node:assert/strict, where those names are the strict ones below.
const LEGACY = { equal: 'equal', notEqual: 'notEqual', strictEqual: 'strictEqual', notStrictEqual: 'notStrictEqual', deepStrictEqual: 'deepStrictEqual', notDeepStrictEqual: 'notDeepStrictEqual' };
const STRICT = { ...LEGACY, equal: 'strictEqual', notEqual: 'notStrictEqual', deepEqual: 'deepStrictEqual', notDeepEqual: 'notDeepStrictEqual' };

if (!assert[INSTALLED]) {
  for (const [target, names] of [[assert, LEGACY], [assert.strict, STRICT]]) {
    for (const [name, operator] of Object.entries(names)) target[name] = guarded(target[name], operator);
  }
  Object.defineProperty(assert, INSTALLED, { value: true });
  syncBuiltinESMExports();
}
