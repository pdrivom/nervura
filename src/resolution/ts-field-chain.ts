/**
 * Bounded, on-demand resolver for TypeScript calls through field chains
 * (`app.cursor.reset()`, `this.app.cursor.reset()`), called only from
 * `explore-callers` on TS/JS method queries. Linear-time scanning, zero sync work.
 */
import type CodeGraph from '../index';
import type { Node } from '../types';

export const MAX_CHAIN_DEPTH = 4;
export const MAX_FILE_CHARS = 256 * 1024;
export const MAX_LINE_CHARS = 2000;
export const MAX_SCAN_LINES = 400;
export const MAX_REFS_PER_QUERY = 100;
export const MAX_FILES_READ = 50;
const MAX_VISITED = 32;
const MAX_SUPERS = 8;

const TS_EXT_RE = /\.[cm]?tsx?$/;
const IDENT_RE = /^[A-Za-z_$][A-Za-z0-9_$]*$/;
const escRe = (name: string): string => name.replace(/\$/g, '\\$');
const MODIFIERS = new Set(['public', 'private', 'protected', 'readonly', 'override']);
const OPAQUE = new Set([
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

export const createFieldChainBudget = (): FieldChainBudget => ({
  refsRemaining: MAX_REFS_PER_QUERY, filesRead: new Set(), fileLines: new Map(),
});

type TypeRef =
  | { kind: 'named'; name: string; filePath: string }
  | { kind: 'inline'; node?: Node; lines: readonly string[]; filePath: string; startLine: number; endLine: number }
  | { kind: 'indexed'; base: TypeRef; key: string }
  | { kind: 'instanceMember'; className: string; filePath: string; member: string };

interface ResolvedType {
  node?: Node;
  filePath: string;
  lines: readonly string[];
  startLine: number;
  endLine: number;
}

/** Strip leading TS member/parameter modifiers in linear time (no regex backtracking). */
function stripModifiers(raw: string): string {
  let s = raw.trimStart();
  for (;;) {
    const sp = s.search(/\s/);
    if (sp < 0 || !MODIFIERS.has(s.slice(0, sp))) return s;
    s = s.slice(sp).trimStart();
  }
}

function matchingParen(s: string, open: number): number {
  let depth = 0;
  for (let i = open; i < s.length; i++) {
    if (s[i] === '(') depth++;
    else if (s[i] === ')' && --depth === 0) return i;
  }
  return -1;
}

function getBoundedLines(filePath: string, readLines: (p: string) => readonly string[] | null, budget: FieldChainBudget): readonly string[] | null {
  if (!TS_EXT_RE.test(filePath)) return null;
  if (budget.fileLines.has(filePath)) return budget.fileLines.get(filePath)!;
  if (budget.filesRead.size >= MAX_FILES_READ) return null;
  budget.filesRead.add(filePath);
  const lines = readLines(filePath);
  let chars = 0;
  const ok = !!lines && lines.every((l) => (chars += l.length + 1) <= MAX_FILE_CHARS);
  budget.fileLines.set(filePath, ok ? lines : null);
  return ok ? lines : null;
}

function stripComments(lines: readonly string[], start: number, end: number): string[] {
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
      if (inBlock) { if (ch === '*' && next === '/') { inBlock = false; j++; } continue; }
      if (inStr) { res += ch; if (ch === '\\' && j + 1 < raw.length) res += raw[++j]!; else if (ch === inStr) inStr = null; continue; }
      if (ch === '"' || ch === "'" || ch === '`') { inStr = ch; res += ch; continue; }
      if (ch === '/' && next === '/') break;
      if (ch === '/' && next === '*') { inBlock = true; j++; continue; }
      res += ch;
    }
    out.push(res);
  }
  return out;
}

function parseChain(lines: readonly string[], lineNo: number, written: string): { receiver: string[]; method: string } | null {
  const callLine = lines[lineNo - 1];
  if (!callLine || callLine.length > MAX_LINE_CHARS) return null;
  let expr = written.trim();
  if (expr.startsWith('...')) return null;
  if (expr.startsWith('.') || expr.startsWith('?.')) {
    const parts = [expr];
    for (let idx = lineNo - 2, added = 0; idx >= 0 && added < MAX_CHAIN_DEPTH; idx--) {
      const prev = lines[idx]!.trim();
      if (!prev) continue;
      if (prev.length > MAX_LINE_CHARS) return null;
      parts.unshift(prev);
      added++;
      if (!prev.startsWith('.') && !prev.startsWith('?.')) break;
    }
    expr = parts.join('');
  }
  const pos = callLine.indexOf(expr.length > 240 ? expr.slice(-240) : expr);
  if (pos > 0) {
    const before = callLine.slice(0, pos).trimEnd();
    if (before.endsWith('...') || before.endsWith(')') || before.endsWith(']')) return null;
  }
  const normalized = expr.replace(/\?\./g, '.').replace(/!/g, '');
  if (/[()[\]{}\s,;:'"`]/.test(normalized)) return null;
  const parts = normalized.split('.');
  if (parts.length < 3 || parts.length - 1 > MAX_CHAIN_DEPTH || !parts.every((p) => IDENT_RE.test(p))) return null;
  return { receiver: parts.slice(0, -1), method: parts[parts.length - 1]! };
}

function parseTypeExpr(raw: string, filePath: string): TypeRef | null {
  let s = raw.trim().replace(/;$/, '').trim();
  if (s.startsWith('(') && s.endsWith(')')) s = s.slice(1, -1).trim();
  if (!s || s.length > 240) return null;
  if (s.startsWith('{') && s.endsWith('}')) return { kind: 'inline', lines: [s.slice(1, -1)], filePath, startLine: 0, endLine: 1 };
  if (s.startsWith('new ')) {
    const m = /^([A-Za-z_$][A-Za-z0-9_$]*)(?:\s*<[^>]*>)?\s*\(/.exec(s.slice(4).trimStart());
    return m && !OPAQUE.has(m[1]!) ? { kind: 'named', name: m[1]!, filePath } : null;
  }
  const inst = /^InstanceType\s*<\s*typeof\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*>\s*\[\s*['"]([A-Za-z_$][A-Za-z0-9_$]*)['"]\s*\]$/.exec(s);
  if (inst) return { kind: 'instanceMember', className: inst[1]!, filePath, member: inst[2]! };
  const idx = /^([A-Za-z_$][A-Za-z0-9_$]*)\s*\[\s*['"]([A-Za-z_$][A-Za-z0-9_$]*)['"]\s*\]$/.exec(s);
  if (idx && !OPAQUE.has(idx[1]!)) return { kind: 'indexed', base: { kind: 'named', name: idx[1]!, filePath }, key: idx[2]! };
  if (s.includes('|')) {
    const branches = s.split('|').map((b) => b.trim()).filter((b) => b && b !== 'null' && b !== 'undefined');
    if (branches.length !== 1) return null;
    s = branches[0]!;
  }
  if (/[&[<>.\] ]/.test(s) || !IDENT_RE.test(s) || OPAQUE.has(s)) return null;
  return { kind: 'named', name: s, filePath };
}

function superNodes(cg: CodeGraph, node: Node | undefined): Node[] {
  if (!node) return [];
  return cg.getOutgoingEdges(node.id)
    .filter((e) => e.kind === 'extends')
    .map((e) => cg.getNode(e.target))
    .filter((n): n is Node => !!n && TYPE_KINDS.has(n.kind))
    .slice(0, MAX_SUPERS);
}

function resolveNamedTypeInFile(
  cg: CodeGraph, filePath: string, name: string, readLines: (p: string) => readonly string[] | null,
  budget: FieldChainBudget, depth = 0, visited = new Set<string>(),
): ResolvedType | null {
  const key = `${filePath}:${name}`;
  if (depth > MAX_CHAIN_DEPTH || visited.has(key) || visited.size >= MAX_VISITED) return null;
  visited.add(key);
  const lines = getBoundedLines(filePath, readLines, budget);
  if (!lines) return null;
  const localTypes = cg.getNodesInFile(filePath).filter((n) => TYPE_KINDS.has(n.kind) && n.name === name);
  if (localTypes.length === 1) {
    const node = localTypes[0]!;
    return { node, filePath, lines, startLine: node.startLine - 1, endLine: node.endLine };
  }
  if (localTypes.length > 1) return null;

  let sourceName = name;
  let specifier: string | null = null;
  for (let i = 0; i < Math.min(lines.length, 160) && !specifier; i++) {
    const line = lines[i]!;
    if (line.length > MAX_LINE_CHARS) continue;
    const m = /^\s*(?:import|export)\s+(?:type\s+)?\{([^}]{1,500})\}\s*from\s*['"]([^'"]+)['"]/.exec(line);
    if (!m) continue;
    for (const part of m[1]!.split(',')) {
      const [orig, alias] = part.replace(/^\s*type\s+/, '').trim().split(/\s+as\s+/).map((p) => p.trim());
      if ((alias || orig) === name && orig && IDENT_RE.test(orig)) { sourceName = orig; specifier = m[2]!; break; }
    }
  }
  if (!specifier) return null;
  const fileNode = cg.getNodesInFile(filePath).find((n) => n.kind === 'file');
  if (!fileNode) return null;
  const specBase = specifier.replace(/\.[cm]?[jt]sx?$/, '').replace(/^\.\//, '');
  const matched = [...new Set(
    cg.getOutgoingEdges(fileNode.id).filter((e) => e.kind === 'imports')
      .map((e) => cg.getNode(e.target)?.filePath).filter((fp): fp is string => !!fp && fp !== filePath),
  )].filter((fp) => {
    const base = fp.replace(/\.[cm]?[jt]sx?$/, '');
    return base === specBase || base.endsWith(`/${specBase}`) || base.endsWith(`/${specBase}/index`);
  });
  return matched.length === 1 ? resolveNamedTypeInFile(cg, matched[0]!, sourceName, readLines, budget, depth + 1, visited) : null;
}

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

function memberStatements(body: readonly string[]): string[] {
  const out: string[] = [];
  for (const line of body) {
    let text = line.trim();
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

function findMemberType(
  cg: CodeGraph, type: ResolvedType, member: string, readLines: (p: string) => readonly string[] | null,
  budget: FieldChainBudget, depth = 0, visited = new Set<string>(),
): TypeRef | null {
  const key = type.node ? `${type.node.id}:${member}` : `${type.filePath}:${type.startLine}:${member}`;
  if (depth > MAX_CHAIN_DEPTH || visited.has(key) || visited.size >= MAX_VISITED) return null;
  visited.add(key);
  const body = stripComments(type.lines, type.startLine, Math.min(type.endLine, type.startLine + MAX_SCAN_LINES));
  const mEsc = escRe(member);
  const getterRe = new RegExp(`^get\\s+${mEsc}\\s*\\(\\s*\\)\\s*:\\s*([^{;]+)`);
  const fieldRe = new RegExp(`^${mEsc}\\??\\s*(?::\\s*([^=;]+))?(?:=\\s*([^;]+))?`);
  for (const raw of memberStatements(body)) {
    if (raw.length > MAX_LINE_CHARS) return null;
    const stmt = stripModifiers(raw);
    if (stmt.startsWith('constructor(')) {
      const close = matchingParen(stmt, 11);
      if (close > 0) {
        for (const param of stmt.slice(12, close).split(',')) {
          const p = stripModifiers(param);
          if (p === param.trimStart()) continue;
          const pm = /^([A-Za-z_$][A-Za-z0-9_$]*)\??\s*:\s*([^=,)]+)/.exec(p);
          if (pm && pm[1] === member) return parseTypeExpr(pm[2]!, type.filePath);
        }
      }
    }
    const gm = getterRe.exec(stmt);
    if (gm) return parseTypeExpr(gm[1]!, type.filePath);
    const fm = fieldRe.exec(stmt);
    if (fm && (fm[1] || fm[2])) return (fm[1] && parseTypeExpr(fm[1], type.filePath)) || (fm[2] && parseTypeExpr(fm[2], type.filePath)) || null;
  }
  for (const sup of superNodes(cg, type.node)) {
    const supLines = getBoundedLines(sup.filePath, readLines, budget);
    if (!supLines) continue;
    const found = findMemberType(cg, { node: sup, filePath: sup.filePath, lines: supLines, startLine: sup.startLine - 1, endLine: sup.endLine }, member, readLines, budget, depth + 1, visited);
    if (found) return found;
  }
  return null;
}

function resolveTypeRef(
  cg: CodeGraph, ref: TypeRef, readLines: (p: string) => readonly string[] | null, budget: FieldChainBudget, depth = 0,
): ResolvedType | null {
  if (depth > MAX_CHAIN_DEPTH) return null;
  if (ref.kind === 'named') return resolveNamedTypeInFile(cg, ref.filePath, ref.name, readLines, budget, depth);
  if (ref.kind === 'inline') return { node: ref.node, filePath: ref.filePath, lines: ref.lines, startLine: ref.startLine, endLine: ref.endLine };
  if (ref.kind === 'indexed') {
    const base = resolveTypeRef(cg, ref.base, readLines, budget, depth + 1);
    const member = base && findMemberType(cg, base, ref.key, readLines, budget, depth + 1);
    return member ? resolveTypeRef(cg, member, readLines, budget, depth + 1) : null;
  }
  return resolveNamedTypeInFile(cg, ref.filePath, ref.className, readLines, budget, depth + 1);
}

function resolveRootType(
  cg: CodeGraph, filePath: string, lineNo: number, rootName: string, lines: readonly string[],
  readLines: (p: string) => readonly string[] | null, budget: FieldChainBudget, depth = 0,
): TypeRef | null {
  if (depth > 2) return null;
  const fileNodes = cg.getNodesInFile(filePath);
  const enclosingClass = fileNodes.filter((n) => n.kind === 'class' && n.startLine <= lineNo && n.endLine >= lineNo)
    .sort((a, b) => (a.endLine - a.startLine) - (b.endLine - b.startLine))[0];
  const enclosingFn = fileNodes.filter((n) => CALLABLE_KINDS.has(n.kind) && n.startLine <= lineNo && n.endLine >= lineNo)
    .sort((a, b) => (a.endLine - a.startLine) - (b.endLine - b.startLine))[0];

  if (rootName === 'this') {
    if (!enclosingClass || lineNo - (enclosingClass.startLine - 1) > MAX_SCAN_LINES) return null;
    const body = stripComments(lines, enclosingClass.startLine - 1, lineNo);
    const fnStart = enclosingFn ? enclosingFn.startLine - enclosingClass.startLine : -1;
    if (fnStart >= 0 && body[fnStart] && /\bstatic\b/.test(body[fnStart]!)) return null;
    if (enclosingFn && enclosingFn.kind === 'function' && enclosingFn.startLine > enclosingClass.startLine) return null;
    for (let i = Math.max(0, fnStart); i < body.length; i++) {
      const slice = i === fnStart ? (body[i]!.includes('{') ? body[i]!.slice(body[i]!.indexOf('{') + 1) : '') : body[i]!;
      if (/\bclass\s*\{/.test(slice) || /\bfunction\s*\(/.test(slice)) return null;
    }
    return { kind: 'inline', node: enclosingClass, lines, filePath, startLine: enclosingClass.startLine - 1, endLine: enclosingClass.endLine };
  }

  const scanStart = Math.max(0, enclosingFn ? enclosingFn.startLine - 1 : 0);
  if (lineNo - scanStart > MAX_SCAN_LINES) return null;
  const body = stripComments(lines, scanStart, lineNo);
  if (body.length === 0) return null;

  const rEsc = escRe(rootName);
  const shadowedTypes = new Set<string>();
  if (enclosingClass) for (const t of typeParamsOf(lines[enclosingClass.startLine - 1] ?? '')) shadowedTypes.add(t);
  if (enclosingFn) for (const t of typeParamsOf(lines[enclosingFn.startLine - 1] ?? '')) shadowedTypes.add(t);
  for (const s of body) {
    if (enclosingFn) {
      const lt = /\b(?:interface|type|class)\s+([A-Za-z_$][A-Za-z0-9_$]*)/.exec(s);
      if (lt) shadowedTypes.add(lt[1]!);
    }
    if (new RegExp(`\\b${rEsc}(?:\\.[A-Za-z_$][A-Za-z0-9_$]*)*\\s+instanceof\\b`).test(s)) return null;
  }

  let bound: TypeRef | null = null;
  let bodyPrefixSkip = 0;
  if (enclosingFn) {
    const header = body[0] ?? '';
    const open = header.indexOf('(');
    const close = open >= 0 ? matchingParen(header, open) : -1;
    if (open >= 0 && close > open) {
      const params = header.slice(open + 1, close);
      if (lineNo === enclosingFn.startLine && new RegExp(`=[^,]*\\b${rEsc}\\b`).test(params)) return null;
      const dm = new RegExp(`\\{[^}]*\\b${rEsc}\\b[^}]*\\}\\s*:\\s*\\{([^}]*)\\}`).exec(params);
      if (dm) {
        const fm = new RegExp(`\\b${rEsc}\\??\\s*:\\s*([^;,}]+)`).exec(dm[1]!);
        if (fm) bound = parseTypeExpr(fm[1]!, filePath);
      } else {
        for (const p of params.split(',')) {
          const pm = new RegExp(`^${rEsc}\\??\\s*:\\s*([^=,)]+)`).exec(stripModifiers(p));
          if (pm) bound = parseTypeExpr(pm[1]!, filePath);
        }
      }
      const brace = header.indexOf('{', close);
      if (brace >= 0) bodyPrefixSkip = brace + 1;
    }
  }

  const typedRe = new RegExp(`^(?:const|let|var)\\s+${rEsc}\\s*:\\s*([^=;]+)`);
  const initRe = new RegExp(`^(?:const|let|var)\\s+${rEsc}\\s*=\\s*([^;]+)`);
  const destrRe = new RegExp(`^(?:const|let|var)\\s*\\{[^}]*\\b${rEsc}\\b[^}]*\\}\\s*=\\s*([A-Za-z_$][A-Za-z0-9_$]*)`);
  const reassignRe = new RegExp(`^${rEsc}\\s*=[^=]`);
  for (let i = 0; i < body.length; i++) {
    const lineText = i === 0 && bodyPrefixSkip > 0 ? body[i]!.slice(bodyPrefixSkip) : body[i]!;
    for (const part of lineText.split(';')) {
      const s = part.trim().replace(/^\{+\s*/, '').trim();
      if (!s) continue;
      const typed = typedRe.exec(s);
      if (typed) { bound = parseTypeExpr(typed[1]!, filePath); continue; }
      const init = initRe.exec(s);
      if (init) {
        const rhs = init[1]!.trim();
        const fromNew = parseTypeExpr(rhs, filePath);
        if (fromNew) { bound = fromNew; continue; }
        const prop = /^([A-Za-z_$][A-Za-z0-9_$]*)\.([A-Za-z_$][A-Za-z0-9_$]*)$/.exec(rhs);
        if (prop && prop[1] !== rootName) {
          const baseRef = resolveRootType(cg, filePath, scanStart + i + 1, prop[1]!, lines, readLines, budget, depth + 1);
          const base = baseRef && resolveTypeRef(cg, baseRef, readLines, budget);
          bound = base ? findMemberType(cg, base, prop[2]!, readLines, budget) : null;
          continue;
        }
        bound = null;
        continue;
      }
      const destr = destrRe.exec(s);
      if (destr && destr[1] !== rootName) {
        const baseRef = resolveRootType(cg, filePath, scanStart + i + 1, destr[1]!, lines, readLines, budget, depth + 1);
        const base = baseRef && resolveTypeRef(cg, baseRef, readLines, budget);
        bound = base ? findMemberType(cg, base, rootName, readLines, budget) : null;
        continue;
      }
      if (reassignRe.test(s)) bound = null;
    }
  }
  return bound && bound.kind === 'named' && shadowedTypes.has(bound.name) ? null : bound;
}

function matchDefinition(cg: CodeGraph, owner: ResolvedType, definitions: readonly Node[], depth = 0, visited = new Set<string>()): Node | null {
  if (depth > MAX_CHAIN_DEPTH || !owner.node || visited.has(owner.node.id) || visited.size >= MAX_VISITED) return null;
  visited.add(owner.node.id);
  const direct = definitions.filter((d) =>
    d.filePath === owner.filePath && d.kind === 'method' && d.qualifiedName.split(/::|[.#/]/).at(-2) === owner.node!.name,
  );
  if (direct.length === 1) return direct[0]!;
  if (direct.length > 1) return null;
  const inherited = superNodes(cg, owner.node)
    .map((sup) => matchDefinition(cg, { node: sup, filePath: sup.filePath, lines: owner.lines, startLine: sup.startLine - 1, endLine: sup.endLine }, definitions, depth + 1, visited))
    .filter((n): n is Node => n !== null);
  return inherited.length === 1 ? inherited[0]! : null;
}

export function resolveTsFieldChainTarget(
  cg: CodeGraph, filePath: string, lineNo: number, written: string,
  definitions: readonly Node[], readLines: (p: string) => readonly string[] | null, budget: FieldChainBudget,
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
  const finalType = currentRef && resolveTypeRef(cg, currentRef, readLines, budget);
  if (!finalType) return null;
  const memberRef = findMemberType(cg, finalType, parsed.method, readLines, budget);
  if (memberRef?.kind === 'instanceMember') {
    const cls = resolveNamedTypeInFile(cg, memberRef.filePath, memberRef.className, readLines, budget);
    return cls ? matchDefinition(cg, cls, definitions) : null;
  }
  return matchDefinition(cg, finalType, definitions);
}
