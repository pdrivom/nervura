/**
 * Bounded, on-demand resolver for TypeScript calls through a chain of fields
 * (`app.cursor.reset()`, `this.app.cursor.reset()`). Runs only from
 * `explore-callers` when a query asks for callers of a TS/JS method, with strict
 * per-query and per-file budgets and linear-time line scanning (never touches
 * indexing or sync).
 */
import type CodeGraph from '../index';
import type { Node } from '../types';

export const MAX_CHAIN_DEPTH = 4;
export const MAX_FILE_CHARS = 256 * 1024;
export const MAX_LINE_CHARS = 2000;
export const MAX_SCAN_LINES = 400;
export const MAX_REFS_PER_QUERY = 100;
export const MAX_FILES_READ = 50;

const TS_EXT_RE = /\.[cm]?tsx?$/;
const IDENT_RE = /^[A-Za-z_$][A-Za-z0-9_$]*$/;
const escRe = (name: string): string => name.replace(/\$/g, '\\$');
const PRIMITIVE_OR_OPAQUE = new Set([
  'any', 'unknown', 'never', 'object', 'void', 'null', 'undefined',
  'string', 'number', 'boolean', 'symbol', 'bigint',
  'Array', 'ReadonlyArray', 'Map', 'WeakMap', 'Set', 'WeakSet', 'Promise', 'Record', 'Partial', 'Required', 'Pick', 'Omit',
]);
const TYPE_KINDS = new Set(['class', 'interface', 'type', 'type_alias']);
const CALLABLE_KINDS = new Set(['function', 'method', 'arrow_function']);

export interface FieldChainBudget {
  refsRemaining: number;
  filesRead: Set<string>;
  fileLines: Map<string, readonly string[] | null>;
}

export function createFieldChainBudget(): FieldChainBudget {
  return { refsRemaining: MAX_REFS_PER_QUERY, filesRead: new Set(), fileLines: new Map() };
}

type TypeRef =
  | { kind: 'named'; name: string; filePath: string }
  | { kind: 'inline'; node?: Node; lines: readonly string[]; filePath: string; startLine: number; endLine: number }
  | { kind: 'indexed'; base: TypeRef; key: string }
  | { kind: 'instanceMember'; className: string; filePath: string; member: string };

interface ResolvedType {
  node?: Node;
  name?: string;
  filePath: string;
  lines: readonly string[];
  startLine: number;
  endLine: number;
}

/** Read a file's lines subject to the per-query file count and size caps. */
function getBoundedLines(
  filePath: string,
  readLines: (filePath: string) => readonly string[] | null,
  budget: FieldChainBudget,
): readonly string[] | null {
  if (!TS_EXT_RE.test(filePath)) return null;
  if (budget.fileLines.has(filePath)) return budget.fileLines.get(filePath)!;
  if (budget.filesRead.size >= MAX_FILES_READ) return null;
  budget.filesRead.add(filePath);
  const lines = readLines(filePath);
  if (!lines) {
    budget.fileLines.set(filePath, null);
    return null;
  }
  let chars = 0;
  for (let i = 0; i < lines.length; i++) {
    const len = lines[i]!.length;
    chars += len + 1;
    if (chars > MAX_FILE_CHARS) {
      budget.fileLines.set(filePath, null);
      return null;
    }
  }
  budget.fileLines.set(filePath, lines);
  return lines;
}

/** Strip line and block comments while preserving code layout within bounded lines. */
function stripCommentsFromSlice(lines: readonly string[], start: number, end: number): string[] {
  const out: string[] = [];
  let inBlock = false;
  for (let i = Math.max(0, start); i < Math.min(lines.length, end); i++) {
    const raw = lines[i]!;
    if (raw.length > MAX_LINE_CHARS) return [];
    let res = '';
    let inStr: string | null = null;
    for (let j = 0; j < raw.length; j++) {
      const ch = raw[j]!;
      const next = raw[j + 1];
      if (inBlock) {
        if (ch === '*' && next === '/') { inBlock = false; j++; }
        continue;
      }
      if (inStr) {
        res += ch;
        if (ch === '\\' && j + 1 < raw.length) { res += raw[++j]!; continue; }
        if (ch === inStr) inStr = null;
        continue;
      }
      if (ch === '"' || ch === "'" || ch === '`') { inStr = ch; res += ch; continue; }
      if (ch === '/' && next === '/') break;
      if (ch === '/' && next === '*') { inBlock = true; j++; continue; }
      res += ch;
    }
    out.push(res);
  }
  return out;
}

/**
 * Parse a dotted chain (`app.cursor.reset`, `this.app?.cursor!.reset`, or
 * multi-line `.reset`) into receiver segments and method name. Returns null on
 * spread prefixes, calls/subscripts inside the receiver, or chains out of bounds.
 */
function parseChain(lines: readonly string[], lineNo: number, written: string): { receiver: string[]; method: string } | null {
  const callLine = lines[lineNo - 1];
  if (!callLine || callLine.length > MAX_LINE_CHARS) return null;
  let expr = written.trim();
  if (expr.startsWith('...')) return null;

  // Multi-line chain: prepend up to 4 preceding non-empty trimmed lines ending at the call.
  if (expr.startsWith('.') || expr.startsWith('?.')) {
    const parts = [expr];
    let idx = lineNo - 2;
    let added = 0;
    while (idx >= 0 && added < MAX_CHAIN_DEPTH) {
      const prev = lines[idx]!.trim();
      idx--;
      if (!prev) continue;
      if (prev.length > MAX_LINE_CHARS) return null;
      parts.unshift(prev);
      added++;
      if (!prev.startsWith('.') && !prev.startsWith('?.')) break;
    }
    expr = parts.join('');
  }

  // Guard against spread/call/subscript prefix on the source line (`...a.b.c()`, `a().b.c()`, `(a.b).c()`).
  const tail = expr.length > 240 ? expr.slice(-240) : expr;
  const pos = callLine.indexOf(tail);
  if (pos > 0) {
    const before = callLine.slice(0, pos).trimEnd();
    if (before.endsWith('...') || before.endsWith(')') || before.endsWith(']')) return null;
  }

  const normalized = expr.replace(/\?\./g, '.').replace(/!/g, '');
  if (/[()[\]{}\s,;:'"`]/.test(normalized)) return null;
  const parts = normalized.split('.');
  if (parts.length < 3 || parts.length - 1 > MAX_CHAIN_DEPTH) return null;
  for (const part of parts) {
    if (!IDENT_RE.test(part)) return null;
  }
  return { receiver: parts.slice(0, -1), method: parts[parts.length - 1]! };
}

/** Simplify a TypeScript type expression to a single non-nullish type reference, or null if ambiguous. */
function parseTypeExpr(raw: string, filePath: string): TypeRef | null {
  let s = raw.trim().replace(/;$/, '').trim();
  // Strip outer parens once if balanced.
  if (s.startsWith('(') && s.endsWith(')')) s = s.slice(1, -1).trim();
  if (!s || s.length > 240) return null;

  // Handle inline object type `{ app: App; id: string }`.
  if (s.startsWith('{') && s.endsWith('}')) {
    return { kind: 'inline', lines: [s.slice(1, -1)], filePath, startLine: 0, endLine: 1 };
  }

  // Handle `new ClassName(...)` initializer expressions.
  if (s.startsWith('new ')) {
    const rest = s.slice(4).trimStart();
    const m = /^([A-Za-z_$][A-Za-z0-9_$]*)(?:\s*<[^>]*>)?\s*\(/.exec(rest);
    if (!m || PRIMITIVE_OR_OPAQUE.has(m[1]!)) return null;
    return { kind: 'named', name: m[1]!, filePath };
  }

  // Handle `InstanceType<typeof Cursor>["reset"]`.
  const instMatch = /^InstanceType\s*<\s*typeof\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*>\s*\[\s*['"]([A-Za-z_$][A-Za-z0-9_$]*)['"]\s*\]$/.exec(s);
  if (instMatch) return { kind: 'instanceMember', className: instMatch[1]!, filePath, member: instMatch[2]! };

  // Handle indexed access `App["cursor"]`.
  const idxMatch = /^([A-Za-z_$][A-Za-z0-9_$]*)\s*\[\s*['"]([A-Za-z_$][A-Za-z0-9_$]*)['"]\s*\]$/.exec(s);
  if (idxMatch && !PRIMITIVE_OR_OPAQUE.has(idxMatch[1]!)) {
    return { kind: 'indexed', base: { kind: 'named', name: idxMatch[1]!, filePath }, key: idxMatch[2]! };
  }

  // Strip null/undefined union members; reject multi-class unions.
  if (s.includes('|')) {
    const branches = s.split('|').map((b) => b.trim()).filter((b) => b && b !== 'null' && b !== 'undefined');
    if (branches.length !== 1) return null;
    s = branches[0]!;
  }
  if (s.includes('&') || s.includes('[') || s.includes('<') || s.includes('>') || s.includes('.')) return null;
  if (!IDENT_RE.test(s) || PRIMITIVE_OR_OPAQUE.has(s)) return null;
  return { kind: 'named', name: s, filePath };
}

/** Find a plain imported/re-exported target file for `name` using the graph's `imports` edges. */
function resolveNamedTypeInFile(
  cg: CodeGraph,
  filePath: string,
  name: string,
  readLines: (filePath: string) => readonly string[] | null,
  budget: FieldChainBudget,
  depth = 0,
): ResolvedType | null {
  if (depth > MAX_CHAIN_DEPTH) return null;
  const lines = getBoundedLines(filePath, readLines, budget);
  if (!lines) return null;

  // Reject local type declared in a non-top-level block or namespace of this file.
  const localTypes = cg.getNodesInFile(filePath).filter((n) => TYPE_KINDS.has(n.kind) && n.name === name);
  if (localTypes.length === 1) {
    const node = localTypes[0]!;
    return { node, name: node.name, filePath, lines, startLine: node.startLine - 1, endLine: node.endLine };
  }
  if (localTypes.length > 1) return null;

  // Check explicit `import { X }` / `import type { X as Y }` / `export { X } from '...'` lines.
  let sourceName = name;
  let specifier: string | null = null;
  const headLimit = Math.min(lines.length, 160);
  for (let i = 0; i < headLimit; i++) {
    const line = lines[i]!;
    if (line.length > MAX_LINE_CHARS) continue;
    const m = /^\s*(?:import|export)\s+(?:type\s+)?\{([^}]{1,500})\}\s*from\s*['"]([^'"]+)['"]/.exec(line);
    if (!m) continue;
    for (const part of m[1]!.split(',')) {
      const cleaned = part.replace(/^\s*type\s+/, '').trim();
      const [orig, alias] = cleaned.split(/\s+as\s+/).map((p) => p.trim());
      if ((alias || orig) === name && orig && IDENT_RE.test(orig)) {
        sourceName = orig;
        specifier = m[2]!;
        break;
      }
    }
    if (specifier) break;
  }
  if (!specifier) return null;

  // Match specifier against graph `imports` edges from this file's file node.
  const fileNode = cg.getNodesInFile(filePath).find((n) => n.kind === 'file');
  if (!fileNode) return null;
  const importedFiles = [...new Set(
    cg.getOutgoingEdges(fileNode.id)
      .filter((e) => e.kind === 'imports')
      .map((e) => cg.getNode(e.target)?.filePath)
      .filter((fp): fp is string => !!fp && fp !== filePath),
  )];

  const specBase = specifier.replace(/\.[cm]?[jt]sx?$/, '').replace(/^\.\//, '');
  const matched = importedFiles.filter((tBaseRaw) => {
    const tBase = tBaseRaw.replace(/\.[cm]?[jt]sx?$/, '');
    return tBase === specBase || tBase.endsWith(`/${specBase}`) || tBase.endsWith(`/${specBase}/index`);
  });
  if (matched.length !== 1) return null;
  return resolveNamedTypeInFile(cg, matched[0]!, sourceName, readLines, budget, depth + 1);
}

/** Collect type parameters visible in `header` (e.g. `<App extends ...>`). */
function typeParamsOf(line: string): Set<string> {
  const out = new Set<string>();
  const lt = line.indexOf('<');
  const gt = line.indexOf('>', lt + 1);
  if (lt < 0 || gt < 0 || gt - lt > 200) return out;
  for (const part of line.slice(lt + 1, gt).split(',')) {
    const name = /^\s*([A-Za-z_$][A-Za-z0-9_$]*)/.exec(part)?.[1];
    if (name && IDENT_RE.test(name)) out.add(name);
  }
  return out;
}

/** Return the index of the `)` matching `(` at `open`, or -1. */
function matchingParen(s: string, open: number): number {
  let depth = 0;
  for (let i = open; i < s.length; i++) {
    if (s[i] === '(') depth++;
    else if (s[i] === ')') { if (--depth === 0) return i; }
  }
  return -1;
}

/** Split class/interface/type body lines into individual member declarations (handles single-line `{ a: A; b: B }`). */
function memberStatements(body: readonly string[]): string[] {
  const out: string[] = [];
  for (const line of body) {
    let text = line.trim();
    // For single-line `class/interface/type Name { ... }`, unwrap the outer `{ ... }`.
    if (/^(?:export\s+)?(?:abstract\s+)?(?:class|interface|type)\b/.test(text)) {
      const open = text.indexOf('{');
      const close = text.lastIndexOf('}');
      if (open >= 0 && close > open) text = text.slice(open + 1, close);
    }
    for (const part of text.split(';')) {
      const trimmed = part.trim();
      if (trimmed) out.push(trimmed);
    }
  }
  return out;
}

/** Look up a field or getter's declared type on a resolved class/interface/type node. */
function findMemberType(
  cg: CodeGraph,
  type: ResolvedType,
  member: string,
  readLines: (filePath: string) => readonly string[] | null,
  budget: FieldChainBudget,
  depth = 0,
): TypeRef | null {
  if (depth > MAX_CHAIN_DEPTH) return null;
  const body = stripCommentsFromSlice(type.lines, type.startLine, type.endLine);
  if (body.length === 0) return null;

  const mEsc = escRe(member);
  for (const trimmed of memberStatements(body)) {
    if (trimmed.length > MAX_LINE_CHARS) return null;
    // Constructor parameter property: `constructor(public passed: Cursor)`.
    if (trimmed.startsWith('constructor(')) {
      const close = matchingParen(trimmed, 11);
      if (close > 0) {
        for (const param of trimmed.slice(12, close).split(',')) {
          const pm = /^(?:public|private|protected|readonly|\s)+([A-Za-z_$][A-Za-z0-9_$]*)\??\s*:\s*([^=,)]+)/.exec(param.trim());
          if (pm && pm[1] === member) return parseTypeExpr(pm[2]!, type.filePath);
        }
      }
    }
    // Getter: `get got(): Cursor { ... }`.
    const gm = new RegExp(`^(?:public|private|protected|\\s)*get\\s+${mEsc}\\s*\\(\\s*\\)\\s*:\\s*([^{;]+)`).exec(trimmed);
    if (gm) return parseTypeExpr(gm[1]!, type.filePath);
    // Field or property: `cursor = new Cursor()`, `typed: Cursor`, `maybe: Cursor | null = null`.
    const fm = new RegExp(`^(?:public|private|protected|readonly|override|\\s)*${mEsc}\\??\\s*(?::\\s*([^=;]+))?(?:=\\s*([^;]+))?`).exec(trimmed);
    if (fm && (fm[1] || fm[2])) {
      const fromAnn = fm[1] ? parseTypeExpr(fm[1], type.filePath) : null;
      if (fromAnn) return fromAnn;
      const fromInit = fm[2] ? parseTypeExpr(fm[2], type.filePath) : null;
      if (fromInit) return fromInit;
    }
  }

  // Walk `extends` supertypes up to MAX_CHAIN_DEPTH.
  if (type.node) {
    const supers = cg.getOutgoingEdges(type.node.id)
      .filter((e) => e.kind === 'extends')
      .map((e) => cg.getNode(e.target))
      .filter((n): n is Node => !!n && TYPE_KINDS.has(n.kind));
    for (const sup of supers) {
      const supLines = getBoundedLines(sup.filePath, readLines, budget);
      if (!supLines) continue;
      const found = findMemberType(cg, { node: sup, name: sup.name, filePath: sup.filePath, lines: supLines, startLine: sup.startLine - 1, endLine: sup.endLine }, member, readLines, budget, depth + 1);
      if (found) return found;
    }
  }
  return null;
}

/** Resolve a `TypeRef` into a concrete `ResolvedType` (following indexed access & imports). */
function resolveTypeRef(
  cg: CodeGraph,
  ref: TypeRef,
  readLines: (filePath: string) => readonly string[] | null,
  budget: FieldChainBudget,
  depth = 0,
): ResolvedType | null {
  if (depth > MAX_CHAIN_DEPTH) return null;
  if (ref.kind === 'named') return resolveNamedTypeInFile(cg, ref.filePath, ref.name, readLines, budget, depth);
  if (ref.kind === 'inline') return { node: ref.node, name: ref.node?.name, filePath: ref.filePath, lines: ref.lines, startLine: ref.startLine, endLine: ref.endLine };
  if (ref.kind === 'indexed') {
    const base = resolveTypeRef(cg, ref.base, readLines, budget, depth + 1);
    if (!base) return null;
    const member = findMemberType(cg, base, ref.key, readLines, budget, depth + 1);
    return member ? resolveTypeRef(cg, member, readLines, budget, depth + 1) : null;
  }
  return resolveNamedTypeInFile(cg, ref.filePath, ref.className, readLines, budget, depth + 1);
}

/** Resolve the root identifier (`app` or `this`) inside the enclosing function/class lines. */
function resolveRootType(
  cg: CodeGraph,
  filePath: string,
  lineNo: number,
  rootName: string,
  lines: readonly string[],
  readLines: (filePath: string) => readonly string[] | null,
  budget: FieldChainBudget,
): TypeRef | null {
  const fileNodes = cg.getNodesInFile(filePath);
  const enclosingClass = fileNodes
    .filter((n) => n.kind === 'class' && n.startLine <= lineNo && n.endLine >= lineNo)
    .sort((a, b) => (a.endLine - a.startLine) - (b.endLine - b.startLine))[0];
  const enclosingFn = fileNodes
    .filter((n) => CALLABLE_KINDS.has(n.kind) && n.startLine <= lineNo && n.endLine >= lineNo)
    .sort((a, b) => (a.endLine - a.startLine) - (b.endLine - b.startLine))[0];

  if (rootName === 'this') {
    if (!enclosingClass) return null;
    // Refuse `this` inside static fields, nested non-arrow functions, or unindexed anonymous class expressions.
    const body = stripCommentsFromSlice(lines, enclosingClass.startLine - 1, lineNo);
    const fnStart = enclosingFn ? enclosingFn.startLine - enclosingClass.startLine : -1;
    if (fnStart >= 0 && body[fnStart] && /\bstatic\b/.test(body[fnStart]!)) return null;
    if (enclosingFn && enclosingFn.kind === 'function' && enclosingFn.startLine > enclosingClass.startLine) return null;
    for (let i = Math.max(0, fnStart); i < body.length; i++) {
      const slice = i === fnStart ? (body[i]!.includes('{') ? body[i]!.slice(body[i]!.indexOf('{') + 1) : '') : body[i]!;
      if (/\bclass\s*\{/.test(slice) || /\bfunction\s*\(/.test(slice)) return null;
    }
    return { kind: 'inline', node: enclosingClass, lines, filePath, startLine: enclosingClass.startLine - 1, endLine: enclosingClass.endLine };
  }

  const scanStart = Math.max(0, (enclosingFn ? enclosingFn.startLine - 1 : 0));
  if (lineNo - scanStart > MAX_SCAN_LINES) return null;
  const body = stripCommentsFromSlice(lines, scanStart, lineNo);
  if (body.length === 0) return null;

  // Reject type-parameter shadowing (`<App extends ...>`) and local `interface`/`type` declarations.
  const rEsc = escRe(rootName);
  const shadowedTypes = new Set<string>();
  if (enclosingClass) for (const t of typeParamsOf(lines[enclosingClass.startLine - 1] ?? '')) shadowedTypes.add(t);
  if (enclosingFn) for (const t of typeParamsOf(lines[enclosingFn.startLine - 1] ?? '')) shadowedTypes.add(t);
  for (const s of body) {
    if (enclosingFn) {
      const localType = /\b(?:interface|type|class)\s+([A-Za-z_$][A-Za-z0-9_$]*)/.exec(s);
      if (localType) shadowedTypes.add(localType[1]!);
    }
    if (new RegExp(`\\b${rEsc}(?:\\.[A-Za-z_$][A-Za-z0-9_$]*)*\\s+instanceof\\b`).test(s)) return null;
  }

  // Check enclosing function parameter list.
  let bound: TypeRef | null = null;
  if (enclosingFn) {
    const header = body[0] ?? '';
    const open = header.indexOf('(');
    const close = open >= 0 ? matchingParen(header, open) : -1;
    if (open >= 0 && close > open) {
      const params = header.slice(open + 1, close);
      // Reject calls inside a parameter default expression referencing another param.
      if (lineNo === enclosingFn.startLine && new RegExp(`=[^,]*\\b${rEsc}\\b`).test(params)) return null;
      const dm = new RegExp(`\\{[^}]*\\b${rEsc}\\b[^}]*\\}\\s*:\\s*\\{([^}]*)\\}`).exec(params);
      if (dm) {
        const fm = new RegExp(`\\b${rEsc}\\??\\s*:\\s*([^;,}]+)`).exec(dm[1]!);
        if (fm) bound = parseTypeExpr(fm[1]!, filePath);
      } else {
        for (const p of params.split(',')) {
          const pm = new RegExp(`^\\s*(?:public|private|protected|readonly|\\s)*${rEsc}\\??\\s*:\\s*([^=,)]+)`).exec(p);
          if (pm) bound = parseTypeExpr(pm[1]!, filePath);
        }
      }
    }
  }

  // Scan local declarations & reassignments before `lineNo` (skipping the last line itself for the call).
  for (let i = 0; i < body.length; i++) {
    const s = body[i]!.trim();
    const typedLocal = new RegExp(`\\b(?:const|let|var)\\s+${rEsc}\\s*:\\s*([^=;]+)`).exec(s);
    if (typedLocal) { bound = parseTypeExpr(typedLocal[1]!, filePath); continue; }
    const initLocal = new RegExp(`\\b(?:const|let|var)\\s+${rEsc}\\s*=\\s*([^;]+)`).exec(s);
    if (initLocal) {
      const rhs = initLocal[1]!.trim();
      const fromNew = parseTypeExpr(rhs, filePath);
      if (fromNew) { bound = fromNew; continue; }
      const propMatch = /^([A-Za-z_$][A-Za-z0-9_$]*)\.([A-Za-z_$][A-Za-z0-9_$]*)$/.exec(rhs);
      if (propMatch && propMatch[1] !== rootName) {
        const baseRef = resolveRootType(cg, filePath, scanStart + i + 1, propMatch[1]!, lines, readLines, budget);
        const base = baseRef ? resolveTypeRef(cg, baseRef, readLines, budget) : null;
        bound = base ? findMemberType(cg, base, propMatch[2]!, readLines, budget) : null;
        continue;
      }
      bound = null;
      continue;
    }
    const destrLocal = new RegExp(`\\b(?:const|let|var)\\s*\\{[^}]*\\b${rEsc}\\b[^}]*\\}\\s*=\\s*([A-Za-z_$][A-Za-z0-9_$]*)`).exec(s);
    if (destrLocal && destrLocal[1] !== rootName) {
      const baseRef = resolveRootType(cg, filePath, scanStart + i + 1, destrLocal[1]!, lines, readLines, budget);
      const base = baseRef ? resolveTypeRef(cg, baseRef, readLines, budget) : null;
      bound = base ? findMemberType(cg, base, rootName, readLines, budget) : null;
      continue;
    }
    // Reassignment invalidates the prior type.
    if (i > 0 && new RegExp(`(?:^|[;{}\\s])${rEsc}\\s*=[^=]`).test(s)) bound = null;
  }

  if (bound && bound.kind === 'named' && shadowedTypes.has(bound.name)) return null;
  return bound;
}

/** Match a resolved final owner type (and its `extends` ancestors) to a unique node in `definitions`. */
function matchDefinition(
  cg: CodeGraph,
  owner: ResolvedType,
  definitions: readonly Node[],
  depth = 0,
): Node | null {
  if (depth > MAX_CHAIN_DEPTH || !owner.node) return null;
  const direct = definitions.filter((d) =>
    d.filePath === owner.filePath
    && d.kind === 'method'
    && d.qualifiedName.split(/::|[.#/]/).at(-2) === owner.node!.name,
  );
  if (direct.length === 1) return direct[0]!;
  if (direct.length > 1) return null;
  const supers = cg.getOutgoingEdges(owner.node.id)
    .filter((e) => e.kind === 'extends')
    .map((e) => cg.getNode(e.target))
    .filter((n): n is Node => !!n && TYPE_KINDS.has(n.kind));
  const inheritedMatches = supers
    .map((sup) => matchDefinition(cg, { node: sup, name: sup.name, filePath: sup.filePath, lines: owner.lines, startLine: sup.startLine - 1, endLine: sup.endLine }, definitions, depth + 1))
    .filter((n): n is Node => n !== null);
  return inheritedMatches.length === 1 ? inheritedMatches[0]! : null;
}

/**
 * Resolve a single unlinked TS/JS field-chain call site to a unique matching
 * definition in `definitions`, or null when uncertain or over budget.
 */
export function resolveTsFieldChainTarget(
  cg: CodeGraph,
  filePath: string,
  lineNo: number,
  written: string,
  definitions: readonly Node[],
  readLines: (filePath: string) => readonly string[] | null,
  budget: FieldChainBudget,
): Node | null {
  if (budget.refsRemaining <= 0) return null;
  budget.refsRemaining--;
  const lines = getBoundedLines(filePath, readLines, budget);
  if (!lines) return null;
  const parsed = parseChain(lines, lineNo, written);
  if (!parsed || parsed.method !== definitions[0]?.name) return null;

  let currentRef = resolveRootType(cg, filePath, lineNo, parsed.receiver[0]!, lines, readLines, budget);
  for (let i = 1; i < parsed.receiver.length && currentRef; i++) {
    const current = resolveTypeRef(cg, currentRef, readLines, budget);
    if (!current) return null;
    currentRef = findMemberType(cg, current, parsed.receiver[i]!, readLines, budget);
  }
  if (!currentRef) return null;
  const finalType = resolveTypeRef(cg, currentRef, readLines, budget);
  if (!finalType) return null;

  // Handle `interface Api { reset: InstanceType<typeof Cursor>["reset"] }`.
  const memberRef = findMemberType(cg, finalType, parsed.method, readLines, budget);
  if (memberRef?.kind === 'instanceMember') {
    const cls = resolveNamedTypeInFile(cg, memberRef.filePath, memberRef.className, readLines, budget);
    return cls ? matchDefinition(cg, cls, definitions) : null;
  }
  return matchDefinition(cg, finalType, definitions);
}
