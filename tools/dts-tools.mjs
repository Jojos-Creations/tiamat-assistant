/**
 * Turns the declaration files `tsc` writes for a Browser module closure into ambient modules, and cuts a closure down to
 * what a set of names reaches. It reads the regular layout `tsc` prints (every top-level statement starts in column 0,
 * everything inside one is indented), so it is not a TypeScript parser: the output is checked by typechecking it.
 */
import path from 'node:path';

const STATEMENT_START = /^(export|declare|import|interface|type|const|function|class|enum|namespace|abstract|let|var)\b/;
const IDENT = /[A-Za-z_$][\w$]*/g;

/** The ambient module name for a file path (`electron/addons/lent.d.ts`) under `prefix`. */
export const ambientName = (prefix, file) => `${prefix}/${file.replace(/\.(d\.ts|js|jsx|ts|tsx)$/, '')}`;

/** The ambient module a relative `specifier` written in `fromFile` stands for. */
export function resolveSpecifier(prefix, fromFile, specifier) {
  return ambientName(prefix, path.posix.normalize(path.posix.join(path.posix.dirname(fromFile), specifier)));
}

const rewriteSpecifiers = (prefix, file, text) =>
  text.replace(/(\bfrom\s*|\bimport\(\s*)(['"])(\.{1,2}\/[^'"]+)\2/g, (_m, lead, quote, spec) => `${lead}${quote}${resolveSpecifier(prefix, file, spec)}${quote}`);

/** The text of a declaration file inside an ambient module: `declare` is not allowed in an already ambient context. */
const ambientBody = (text) =>
  text
    .replace(/\/\/# sourceMappingURL=.*\n?/g, '')
    .replace(/^(export\s+)?declare\s+/gm, '$1')
    .trimEnd();

/** A whole declaration file as one ambient module. */
export function ambientModule(prefix, file, text) {
  return `declare module '${ambientName(prefix, file)}' {\n${ambientBody(rewriteSpecifiers(prefix, file, text))}\n}\n`;
}

/** Comments and string contents removed, so a word inside one is not read as a reference. */
function code(text, keepStrings = false) {
  const bare = text.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\/\/[^\n]*/g, ' ');
  return keepStrings ? bare : bare.replace(/'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"|`(?:[^`\\]|\\.)*`/g, '""');
}

/** The identifiers `text` reads as names: not a member name (`a:` or `a?:`) and not after a dot. */
function referencedNames(text) {
  const clean = code(text);
  const names = new Set();
  for (const m of clean.matchAll(IDENT)) {
    const before = clean[m.index - 1];
    const after = clean[m.index + m[0].length];
    if (before === '.') continue;
    if (after === ':' || (after === '?' && clean[m.index + m[0].length + 1] === ':')) continue;
    names.add(m[0]);
  }
  return names;
}

/** Splits a declaration file into statements, each with the comment above it. */
function splitStatements(text) {
  const out = [];
  let current = null;
  let comment = [];
  let inBlockComment = false;
  const flush = () => {
    if (current) out.push(current);
    current = null;
  };
  for (const line of text.split('\n')) {
    if (inBlockComment) {
      comment.push(line);
      if (line.includes('*/')) inBlockComment = false;
      continue;
    }
    if (/^\s*\/\*/.test(line) && !/^\s/.test(line)) {
      flush();
      comment = [line];
      inBlockComment = !line.includes('*/');
      continue;
    }
    if (/^\/\//.test(line)) continue;
    if (STATEMENT_START.test(line)) {
      flush();
      current = { text: [...comment, line].join('\n') };
      comment = [];
    } else if (current) {
      current.text += `\n${line}`;
    }
  }
  flush();
  return out.map((s) => ({ ...s, ...describe(s.text) }));
}

/** What a statement declares, imports or re-exports, read from its first lines. */
function describe(text) {
  const body = text.replace(/^(\s*\/\*[\s\S]*?\*\/\s*)+/, '');
  const head = body.replace(/^(export\s+)?declare\s+/, (m, e) => e ?? '');
  let m;
  if ((m = /^import\s+(type\s+)?([\s\S]*?)\s+from\s+['"]([^'"]+)['"]/.exec(head))) return { kind: 'import', bindings: importBindings(m[2]), spec: m[3] };
  if ((m = /^export\s+(type\s+)?\*\s+as\s+([\w$]+)\s+from\s+['"]([^'"]+)['"]/.exec(head))) return { kind: 'reexport', items: [{ exported: m[2], imported: '*' }], spec: m[3] };
  if ((m = /^export\s+(type\s+)?\*\s+from\s+['"]([^'"]+)['"]/.exec(head))) return { kind: 'star', spec: m[2] };
  if ((m = /^export\s+(type\s+)?\{([\s\S]*?)\}\s*from\s+['"]([^'"]+)['"]/.exec(head))) return { kind: 'reexport', items: exportItems(m[2]), spec: m[3] };
  if ((m = /^export\s+(type\s+)?\{([\s\S]*?)\}/.exec(head))) return { kind: 'localExport', items: exportItems(m[2]) };
  if ((m = /^export\s+default\s+([\w$]+)\s*;/.exec(head))) return { kind: 'default', local: m[1] };
  if ((m = /^export\s+default\s+(?:abstract\s+)?(?:function|class)\s+([\w$]+)/.exec(head))) return { kind: 'decl', name: m[1], exportedAs: ['default', m[1]] };
  if ((m = /^(export\s+)?(?:abstract\s+)?(?:interface|type|class|enum|const\s+enum|namespace|function|const|let|var)\s+([\w$]+)/.exec(head))) return { kind: 'decl', name: m[2], exportedAs: m[1] ? [m[2]] : [] };
  return { kind: 'other' };
}

function importBindings(clause) {
  const bindings = [];
  const star = /\*\s+as\s+([\w$]+)/.exec(clause);
  if (star) bindings.push({ local: star[1], imported: '*' });
  const named = /\{([\s\S]*?)\}/.exec(clause);
  if (named) for (const item of exportItems(named[1])) bindings.push({ local: item.exported, imported: item.imported });
  const def = /^\s*([\w$]+)\s*(?:,|$)/.exec(clause.replace(/\{[\s\S]*\}/, '').replace(/\*\s+as\s+[\w$]+/, ''));
  if (def?.[1] && def[1] !== 'type') bindings.push({ local: def[1], imported: 'default' });
  return bindings;
}

function exportItems(list) {
  return list
    .split(',')
    .map((s) => s.trim().replace(/^type\s+/, ''))
    .filter(Boolean)
    .map((s) => {
      const [imported, exported] = s.split(/\s+as\s+/);
      return { imported: imported.trim(), exported: (exported ?? imported).trim() };
    });
}

/** `{file -> {statements, byName, imports}}` for the declaration files `files` (path -> text). */
export function indexDeclarations(files) {
  const index = new Map();
  for (const [file, text] of files) {
    const statements = splitStatements(text);
    const decls = new Map();
    const imports = new Map();
    for (const s of statements) {
      if (s.kind === 'decl') {
        decls.set(s.name, [...(decls.get(s.name) ?? []), s]);
        if (s.exportedAs.includes('default')) decls.set('default', [s]);
      }
      if (s.kind === 'import') for (const b of s.bindings) imports.set(b.local, { spec: s.spec, imported: b.imported });
    }
    index.set(file, { statements, decls, imports });
  }
  return index;
}

const isRelative = (spec) => spec.startsWith('.');
const resolveFile = (fromFile, spec, index) => {
  const base = path.posix.normalize(path.posix.join(path.posix.dirname(fromFile), spec.replace(/\.js$/, '')));
  return [`${base}.d.ts`, `${base}/index.d.ts`].find((f) => index.has(f));
};

/**
 * What `roots` (`{file, name}`) reaches: per file, the statements kept and the re-exports followed. A name that a file
 * re-exports is followed to the file that declares it; a word in a statement that is not a declaration of the file is
 * looked up among its imports.
 */
export function reach(index, roots) {
  const keep = new Map();
  const wanted = [];
  const seen = new Set();
  const slot = (file) => {
    if (!keep.has(file)) keep.set(file, { statements: new Set(), reexports: new Map(), stars: new Set() });
    return keep.get(file);
  };
  const want = (file, name) => {
    const key = `${file}\0${name}`;
    if (!seen.has(key)) {
      seen.add(key);
      wanted.push({ file, name });
    }
  };
  const wantImported = (file, local) => {
    const entry = index.get(file);
    const { spec, imported } = entry.imports.get(local);
    if (!isRelative(spec)) return;
    const target = resolveFile(file, spec, index);
    if (!target) return;
    if (imported === '*') for (const name of index.get(target).decls.keys()) want(target, name);
    else want(target, imported);
  };
  const keepStatement = (file, s) => {
    const set = slot(file).statements;
    if (set.has(s)) return;
    set.add(s);
    const entry = index.get(file);
    for (const word of referencedNames(s.text)) {
      if (entry.decls.has(word)) want(file, word);
      else if (entry.imports.has(word)) wantImported(file, word);
    }
    for (const m of code(s.text, true).matchAll(/import\(\s*['"](\.[^'"]+)['"]\s*\)\s*\.\s*([\w$]+)/g)) {
      const target = resolveFile(file, m[1], index);
      if (target) want(target, m[2]);
    }
  };
  for (const r of roots) want(r.file, r.name);
  while (wanted.length) {
    const { file, name } = wanted.pop();
    const entry = index.get(file);
    if (!entry) continue;
    if (entry.decls.has(name)) {
      for (const s of entry.decls.get(name)) keepStatement(file, s);
      continue;
    }
    let found = false;
    for (const s of entry.statements) {
      if (s.kind === 'reexport') {
        const item = s.items.find((i) => i.exported === name);
        const target = item && isRelative(s.spec) ? resolveFile(file, s.spec, index) : undefined;
        if (!target) continue;
        slot(file).reexports.set(name, { imported: item.imported, spec: s.spec });
        if (item.imported === '*') for (const n of index.get(target).decls.keys()) want(target, n);
        else want(target, item.imported);
        found = true;
      } else if (s.kind === 'localExport') {
        const item = s.items.find((i) => i.exported === name);
        if (!item) continue;
        if (entry.decls.has(item.imported)) want(file, item.imported);
        else if (entry.imports.has(item.imported)) {
          const { spec, imported } = entry.imports.get(item.imported);
          const target = isRelative(spec) ? resolveFile(file, spec, index) : undefined;
          if (target) {
            slot(file).reexports.set(name, { imported, spec });
            want(target, imported);
          }
        }
        found = true;
      } else if (s.kind === 'default' && name === 'default') {
        want(file, s.local);
        slot(file).defaults = s.local;
        found = true;
      }
    }
    if (found) continue;
    for (const s of entry.statements) {
      if (s.kind !== 'star' || !isRelative(s.spec)) continue;
      const target = resolveFile(file, s.spec, index);
      if (target && (index.get(target).decls.has(name) || hasExport(index, target, name))) {
        slot(file).stars.add(s.spec);
        want(target, name);
      }
    }
  }
  return keep;
}

/** Whether `file` exports `name` by re-export, local export list or export star rather than a declaration of its own. */
function hasExport(index, file, name, depth = 0) {
  if (depth > 8) return false;
  const entry = index.get(file);
  return entry.statements.some((s) => {
    if (s.kind === 'reexport' || s.kind === 'localExport') return s.items.some((i) => i.exported === name);
    if (s.kind === 'default') return name === 'default';
    if (s.kind === 'star' && isRelative(s.spec)) {
      const target = resolveFile(file, s.spec, index);
      return !!target && (index.get(target).decls.has(name) || hasExport(index, target, name, depth + 1));
    }
    return false;
  });
}

const importLine = (prefix, file, b, spec) => {
  const from = isRelative(spec) ? resolveSpecifier(prefix, file, spec) : spec;
  if (b.imported === '*') return `import * as ${b.local} from '${from}';`;
  return `import { ${b.imported === b.local ? b.local : `${b.imported} as ${b.local}`} } from '${from}';`;
};

/**
 * The ambient module for one file holding only what `slot` (from `reach`) kept, with the imports those statements use.
 */
export function prunedModule(prefix, file, entry, slot) {
  const used = new Set();
  for (const s of slot.statements) for (const w of referencedNames(s.text)) used.add(w);
  const lines = [];
  for (const s of entry.statements) {
    if (s.kind === 'import') {
      for (const b of s.bindings) if (used.has(b.local)) lines.push(importLine(prefix, file, b, s.spec));
    } else if (slot.statements.has(s)) {
      lines.push(rewriteSpecifiers(prefix, file, s.text));
    }
  }
  for (const [exported, { imported, spec }] of slot.reexports) {
    const from = resolveSpecifier(prefix, file, spec);
    lines.push(imported === '*' ? `export * as ${exported} from '${from}';` : `export { ${imported === exported ? exported : `${imported} as ${exported}`} } from '${from}';`);
  }
  for (const spec of slot.stars) lines.push(`export * from '${resolveSpecifier(prefix, file, spec)}';`);
  if (slot.defaults) lines.push(`export default ${slot.defaults};`);
  const body = ambientBody(lines.join('\n'));
  return `declare module '${ambientName(prefix, file)}' {\n${body}\n${/^export\b/m.test(body) ? '' : 'export {};\n'}}\n`;
}
