/**
 * Whether a symbol is test code — one answer for the surfaces that mark
 * implementors, callers or dead-code candidates as tests.
 *
 * Three readings, cheapest first: the file path (`isTestFile`), the qualified
 * name (a nested `Tests` class, a `tests` module the extractor names), and, for
 * Rust, the source itself: `#[cfg(test)] mod tests { … }` lives inside `src/`,
 * and the extractor neither mints a node for the module nor prefixes the names
 * declared in it, so a mock there is invisible to the first two readings. The
 * same holds for the module's out-of-line form, `src/store/tests.rs` behind a
 * `#[cfg(test)] mod tests;` in `src/store.rs`, which only the parent shows.
 */

import { readFileSync } from 'fs';
import type { Node } from '../types';
import { validatePathWithinRoot } from '../utils';
import { blankRustCode } from '../resolution/rust-scopes';
import { isTestFile } from '../search/query-utils';
import { isTestScope } from './dead-code';

/** `#[cfg(test)]`, or `test` as one condition of `#[cfg(all(…))]`. `not(test)` is neither. */
const CFG_TEST = /^#\[cfg\((?:test\)|all\((?:.*,\s*)?test\s*[,)])/;

/** A project file's source, or undefined when it can't be read. */
export type SourceReader = (filePath: string) => string | undefined;

/** Which lines of each Rust file read so far are test code. */
type RustFilesRead = Map<string, (line: number) => boolean>;

/** `node` is test code. `readSource` reads project files, for the Rust readings; without it they are skipped. */
export function isTestCode(node: Node, readSource?: SourceReader, read: RustFilesRead = new Map()): boolean {
  if (isTestFile(node.filePath)) return true;
  if (node.qualifiedName && isTestScope(node.qualifiedName)) return true;
  if (node.language !== 'rust' || !readSource) return false;
  let inTest = read.get(node.filePath);
  if (!inTest) {
    const source = readSource(node.filePath);
    inTest = inCfgTestFile(node.filePath.replace(/\\/g, '/'), readSource) ? () => true : source === undefined ? () => false : cfgTestLines(source);
    read.set(node.filePath, inTest);
  }
  return inTest(node.startLine);
}

/**
 * {@link isTestCode} for the nodes of one answer, over the project at
 * `projectRoot`. A Rust unit test is told by its file's source (an inline
 * `#[cfg(test)]` module, or the parent's `#[cfg(test)] mod tests;`), so each
 * file is read once, and only from inside the project. The CLI and the MCP
 * tools both read through this, so the two never disagree on what a test is.
 */
export function testCodeReading(projectRoot: string): (node: Node) => boolean {
  const sources = new Map<string, string | undefined>();
  const readSource: SourceReader = (filePath) => {
    if (!sources.has(filePath)) {
      let text: string | undefined;
      try {
        const abs = validatePathWithinRoot(projectRoot, filePath);
        text = abs === null ? undefined : readFileSync(abs, 'utf-8');
      } catch { /* unreadable → not known to be test code */ }
      sources.set(filePath, text);
    }
    return sources.get(filePath);
  };
  const verdicts = new Map<string, boolean>();
  const read: RustFilesRead = new Map();
  return (node) => {
    let v = verdicts.get(node.id);
    if (v === undefined) verdicts.set(node.id, (v = isTestCode(node, readSource, read)));
    return v;
  };
}

/**
 * `filePath` (project-relative) is a Rust module file its parent declares
 * under a test `cfg`: `src/store/tests.rs` or `src/store/tests/mod.rs` behind
 * `#[cfg(test)] mod tests;` in `src/store.rs`, `src/store/mod.rs` or a crate
 * root in `src/store/`. A module that such a file declares is test code too.
 * `#[path]` and modules declared inside inline blocks are not followed.
 */
export function inCfgTestFile(filePath: string, readSource: SourceReader, depth = 0): boolean {
  if (depth > 4 || !filePath.endsWith('.rs')) return false;
  const parts = filePath.split('/');
  const base = parts.pop()!;
  if (base === 'lib.rs' || base === 'main.rs') return false;
  const name = base === 'mod.rs' ? parts.pop() : base.slice(0, -3);
  // Only a name Rust can declare is a module (`odd(name.rs` never is), and
  // only such a name is ever written into the declaration's pattern.
  if (!name || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(name) || parts.length === 0) return false;
  const dir = parts.join('/');
  for (const owner of [`${dir}.rs`, `${dir}/mod.rs`, `${dir}/lib.rs`, `${dir}/main.rs`]) {
    const source = readSource(owner);
    if (source === undefined) continue;
    const declared = rustModDeclaration(source, name);
    if (declared === 'cfg-test') return true;
    if (declared === 'plain' && inCfgTestFile(owner, readSource, depth + 1)) return true;
  }
  return false;
}

/** How `source` declares the out-of-line module `name` at its top level: under a test `cfg`, plainly, or not at all. */
function rustModDeclaration(source: string, name: string): 'cfg-test' | 'plain' | undefined {
  // `name` is an identifier (inCfgTestFile); `mod r#type;` loads `type.rs`.
  const decl = new RegExp(`^(?:pub(?:\\([^)]*\\))?\\s+)?mod\\s+(?:r#)?${name}\\s*;`);
  let armed = false;
  let found: 'plain' | undefined;
  for (const raw of blankRustCode(source).split('\n')) {
    const text = raw.trimEnd();
    // Indented: inside a block, where a `mod x;` loads a file further down.
    if (/^\s/.test(text)) { armed = false; continue; }
    if (CFG_TEST.test(text)) { armed = true; continue; }
    if (text.startsWith('#[') || text === '') continue;
    if (decl.test(text)) {
      if (armed) return 'cfg-test';
      found = 'plain';
    }
    armed = false;
  }
  return found;
}

/**
 * `line` (1-based) is inside a module declared under a test `cfg`. The
 * module's extent is its brace block, counted with comments and the contents
 * of strings and characters blanked, which is as far as a module-level reading
 * needs to go.
 */
export function inCfgTestModule(source: string, line: number): boolean {
  return cfgTestLines(source)(line);
}

/** {@link inCfgTestModule} for any line of `source`, which is read once. */
function cfgTestLines(source: string): (line: number) => boolean {
  const lines = blankRustCode(source).split('\n');
  // One up where a module's body starts, one down after it ends.
  const steps = new Int32Array(lines.length + 1);
  const open: Array<{ line: number; depth: number }> = [];
  let armed = false;
  let depth = 0;
  lines.forEach((raw, i) => {
    const text = raw.trim();
    if (CFG_TEST.test(text)) armed = true;
    else if (armed && !text.startsWith('#[') && text !== '') {
      armed = false;
      if (/^(?:pub(?:\([^)]*\))?\s+)?mod\s+\w+\s*\{/.test(text)) open.push({ line: i, depth });
    }
    for (const brace of text.match(/[{}]/g) ?? []) depth += brace === '{' ? 1 : -1;
    for (let last = open.at(-1); last && depth <= last.depth; last = open.at(-1)) {
      steps[last.line + 1]!++;
      steps[i + 1]!--;
      open.pop();
      armed = false;
    }
  });
  for (let i = 1; i < steps.length; i++) steps[i]! += steps[i - 1]!;
  return (line) => (steps[line - 1] ?? 0) > 0;
}
