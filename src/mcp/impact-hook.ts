/**
 * What `nervura grep-hook` says about the effect of a change: with the code an
 * agent opens, who relies on it and which tests are closest; after an edit,
 * which calls no longer fit what it changed.
 *
 * It holds names, paths, counts and line numbers, and never a line of a file.
 */
import * as fs from 'fs';
import * as path from 'path';
import { withEditRecord, type Before, type EditRecord } from '../edit-record';
import { extractFromSource } from '../extraction/tree-sitter';
import { detectLanguage, getParser, initGrammars, loadGrammarsForLanguages } from '../extraction/grammars';
import type CodeGraph from '../index';
import { closestTests } from '../graph/closest-tests';
import { fileDrift } from '../graph/file-drift';
import { callsIn, changed, hiddenCalls, inputsOf, judge, maskCode, type Inputs } from '../graph/inputs';
import { testCodeReading } from '../graph/test-code';
import type { Edge, Language, Node } from '../types';
import { escapeRegExp, escapesRoot, plainName, plainPath } from '../utils';
import { editsIn, textOf, type FileEdit } from './edit-before';
import { confidenceOf, isGuess } from './explore-callers';
import { CALLABLE_KINDS } from './explore-one-symbol';
import { groupBy, readSourceFile, shortName } from './explore-outline';
import { isConfigNode } from './explore-targets';
import { CERTAIN_AMONG_SEVERAL, clean, MAX_OUTPUT_CHARS } from './grep-hook';
import { realPath, sessionTail, type FileRead } from './note-hook';

const CALLS: Edge['kind'][] = ['calls', 'instantiates'];
/** The longest text after a read, the most functions in it, and the most tests named for one. */
const MAX_READ_CHARS = 400;
const MAX_FUNCTIONS = 3;
const MAX_TESTS = 3;
/** A line of code this short says little about where it stands. */
const MIN_TELLING_CHARS = 8;

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

/** `path` as the index writes it, or null for one outside the project. */
function inProject(root: string, file: string): string | null {
  // A deleted file still has its folder.
  const real = realPath(file) ?? path.join(realPath(path.dirname(file)) ?? path.dirname(file), path.basename(file));
  const relative = path.relative(realPath(root) ?? root, real);
  return relative === '' || escapesRoot(relative) ? null : relative.split(path.sep).join('/');
}

/** The functions of a file with a line in `rows` that nothing else in the file has. */
function shownIn(functions: readonly Node[], lines: readonly string[], rows: ReadonlySet<string>): Node[] {
  const first = new Map<string, number>();
  const last = new Map<string, number>();
  const printed: number[] = [];
  lines.forEach((line, i) => {
    const text = line.trim();
    if (text.length < MIN_TELLING_CHARS || !rows.has(text)) return;
    if (!first.has(text)) first.set(text, i + 1);
    last.set(text, i + 1);
    printed.push(i + 1);
  });
  return functions.filter((node) => printed.some((line) => {
    const text = lines[line - 1]!.trim();
    return line >= node.startLine && line <= node.endLine && first.get(text)! >= node.startLine && last.get(text)! <= node.endLine;
  }));
}

/** At this many functions of a name, more of them change nothing in a note. */
const MANY_NAMED = 50;
/** Asked for each function shown. The process answers one tool call, so none changes meanwhile. */
const named = new Map<string, Node[]>();
function callablesNamed(cg: CodeGraph, name: string): Node[] {
  let nodes = named.get(name);
  if (!nodes) named.set(name, nodes = cg.getCallablesNamed(name, MANY_NAMED));
  return nodes;
}

interface Reliance { node: Node; places: number; files: number; guess: boolean }

/** The functions of `nodes` that code of another file calls, the most called first. Tests are not counted. */
function reliedOn(cg: CodeGraph, root: string, nodes: readonly Node[]): Reliance[] {
  const isTest = testCodeReading(root);
  const edges = cg.getIncomingEdgesTo(nodes.map((node) => node.id), CALLS);
  const sources = cg.getNodesByIds([...new Set(edges.map((edge) => edge.source))]);
  const byTarget = groupBy(edges, (edge) => edge.target);
  return nodes.flatMap((node): Reliance[] => {
    const calls = (byTarget.get(node.id) ?? []).flatMap((edge) => {
      const source = sources.get(edge.source);
      return source && !isConfigNode(source) && !isTest(source) ? [{ edge, source }] : [];
    });
    if (calls.length === 0) return [];
    const shared = callablesNamed(cg, node.name).length > 1;
    const unsure = ({ edge }: { edge: Edge }) => isGuess(edge) || (shared && (confidenceOf(edge) ?? 1) < CERTAIN_AMONG_SEVERAL);
    // Guesses alone may all be calls of something else.
    if (!calls.some((call) => !unsure(call) && call.source.filePath !== node.filePath)) return [];
    return [{
      node,
      places: new Set(calls.map(({ edge, source }) => `${source.filePath}:${edge.line ?? source.startLine}`)).size,
      files: new Set(calls.map(({ source }) => source.filePath)).size,
      guess: calls.some(unsure),
    }];
  }).sort((a, b) => b.places - a.places || a.node.startLine - b.node.startLine);
}

/** The name of a function in a note, with its file when another one reads the same. */
function label(cg: CodeGraph, node: Node): string {
  const name = shortName(node);
  const all = callablesNamed(cg, node.name);
  return `\`${plainName(name)}\`${all.length === MANY_NAMED || all.filter((other) => shortName(other) === name).length > 1 ? ` (${plainPath(node.filePath)})` : ''}`;
}

/** `Tests: a.test.ts, b.test.ts (+4).` */
function testsOf(cg: CodeGraph, nodes: readonly Node[], name: (file: string) => string): string {
  const { files, more, open } = closestTests(cg, nodes, MAX_TESTS);
  if (files.length === 0) return 'Tests: none found.';
  return `Tests: ${files.map((file) => name(plainPath(file))).join(', ')}${more > 0 ? ` (+${more}${open ? ' or more' : ''})` : ''}.`;
}

/** Who relies on the functions a file read showed, without those this session was already told about. */
export function impactOfRead(cg: CodeGraph, root: string, input: Record<string, unknown>, read: FileRead): string | null {
  const rows = new Set(read.output.slice(0, MAX_OUTPUT_CHARS).split('\n').flatMap((row) => [row.trim(), row.replace(/^\s*\d+[\s:|→-]/, '').trim()]));
  const shown = [...new Set(read.files)].flatMap((file) => {
    const filePath = inProject(root, file);
    const source = filePath !== null && cg.getFile(filePath) ? readSourceFile(cg, root, filePath) : null;
    if (source?.state !== 'current') return [];
    return shownIn(cg.getNodesInFile(filePath!).filter((node) => CALLABLE_KINDS.has(node.kind) && !isConfigNode(node)), source.lines, rows);
  });
  const isTest = testCodeReading(root);
  const relied = reliedOn(cg, root, shown.filter((node) => !isTest(node)));
  if (relied.length === 0) return null;
  const told = sessionTail(input);
  const fresh = relied.map((one) => ({ ...one, said: `${label(cg, one.node)}: called from` })).filter(({ said }) => !told.includes(said));
  const lines = fresh.slice(0, MAX_FUNCTIONS).map(({ node, places, files, guess, said }) =>
    clean(`${said} ${guess ? '~' : ''}${plural(places, 'place')} in ${plural(files, 'file')}. ${testsOf(cg, [node], path.posix.basename)}`));
  for (let kept = lines.length; kept > 0; kept--) {
    const more = fresh.length - kept;
    const text = lines.length === 1 ? `Nervura: ${lines[0]}`
      : ['Nervura:', ...lines.slice(0, kept).map((line) => `- ${line}`), ...(more > 0 ? [`+${more} more ${more === 1 ? 'is' : 'are'} called from other files.`] : [])].join('\n');
    if (text.length <= MAX_READ_CHARS) return text;
  }
  return null;
}

/* ---------------------------------------------------------------- edits */

/** The longest text after an edit, and how many calls it names. */
const MAX_EDIT_CHARS = 1000;
const MAX_CALLS_NAMED = 5;
/** Files read for the calls of one function. */
const MAX_FILES_READ = 200;
/** A call is written at most this many lines below where its expression starts. */
const CHAIN_LINES = 10;
const CONSTRUCTORS = /^(?:constructor|__init__|__construct)$/;

interface Function { name: string; forms: Array<Inputs | null> }
interface Functions {
  found: Map<string, Function>;
  /** It does not parse, as in the middle of a change. */
  broken: boolean;
  /** Whether that can be told: a file of several languages has no parser of its own. */
  checked: boolean;
  text: string;
  code: string;
  language: Language;
}
interface Place { file: string; line: number; owner?: string }

const segments = (qualifiedName: string) => qualifiedName.split(/::|\./);
/** The name a call writes: a constructor is called by its class. */
const calledAs = (key: string, name: string) => (CONSTRUCTORS.test(name) ? segments(key).at(-2) ?? name : name);

/** Load what {@link functionsIn} needs to read these files. */
async function prepare(files: readonly string[]): Promise<void> {
  await initGrammars();
  await loadGrammarsForLanguages([...new Set(files.map((file) => detectLanguage(file)))]);
}

/** The functions of a file with this text. */
function functionsIn(filePath: string, text: string): Functions {
  const found = new Map<string, Function>();
  const language = detectLanguage(filePath, text);
  if (text === '') return { found, broken: false, checked: true, text, code: text, language };
  const code = maskCode(text, language);
  for (const node of extractFromSource(filePath, text, language).nodes) {
    if (!CALLABLE_KINDS.has(node.kind)) continue;
    const inputs = node.language === language ? inputsOf(code, language, { name: node.name, startLine: node.startLine, startColumn: node.startColumn, isMethod: node.kind === 'method' }) : null;
    const known = found.get(node.qualifiedName);
    if (known) known.forms.push(inputs);
    else found.set(node.qualifiedName, { name: node.name, forms: [inputs] });
  }
  const tree = getParser(language)?.parse(text);
  return { found, broken: tree?.rootNode.hasError ?? false, checked: !!tree, text, code, language };
}

/** The functions as the index still has them, when it holds an earlier text than the disk. */
function indexedFunctions(cg: CodeGraph, filePath: string): Map<string, Function> | null {
  if (!['changed', 'missing'].includes(fileDrift(cg, filePath))) return null;
  const found = new Map<string, Function>();
  for (const node of cg.getNodesInFile(filePath)) {
    if (!CALLABLE_KINDS.has(node.kind) || isConfigNode(node)) continue;
    const list = node.signature?.indexOf('(') ?? -1;
    const text = list < 0 ? null : maskCode(node.name + node.signature!.slice(list), node.language);
    const inputs = text && inputsOf(text, node.language, { name: node.name, startLine: 1, startColumn: 0, isMethod: node.kind === 'method' });
    const known = found.get(node.qualifiedName);
    if (known) known.forms.push(inputs || null);
    else found.set(node.qualifiedName, { name: node.name, forms: [inputs || null] });
  }
  return found;
}

const wholeName = (name: string) => `(?<![\\p{L}\\p{N}_$])${escapeRegExp(name)}(?![\\p{L}\\p{N}_$])`;
const holds = (text: string, name: string) => new RegExp(wholeName(name), 'u').test(text);
const definesType = (code: string, name: string) => new RegExp(`\\b(?:class|struct|interface|trait|object|enum|type|impl|module|extension|mixin|record|actor)\\s+${wholeName(name)}`, 'u').test(code);

/** Whether the file still gives the name to something: a constant, an export under it, an import that Python passes on. */
function stillBinds(code: string, language: Language, name: string): boolean {
  const word = wholeName(name);
  return new RegExp(`\\b(?:const|let|var|val|class|type|static|alias)\\s+${word}|(?:^|[\\s.;{,])${word}\\s*(?::[^=;,(){}\\n]{0,200})?=(?![=>])|\\bexport\\s*(?:type\\s*)?\\{[^{}]*${word}(?!\\s+as\\b)[^{}]*\\}`, 'mu').test(code)
    || (language === 'python' && importSource(code, name) !== null);
}

/** `Box.open`: what a note calls a function that shares its name with one still in the file. */
const withOwner = (key: string) => segments(key).slice(-2).join('.');

/** What became of a function, as one text; null when no call can be affected, `'wait'` when that cannot be told yet. */
function changeOf(key: string, before: Before, after: Functions): string | null {
  const now = after.found.get(key);
  if (now) {
    const [was, is] = [before.forms, now.forms];
    if (was.includes(null) || is.includes(null)) return null;
    return changed(was as Inputs[], is as Inputs[]) ? JSON.stringify(is) : null;
  }
  const name = calledAs(key, before.name);
  if ((after.broken || !after.checked) && holds(after.text, name)) return 'wait';
  const owner = segments(key).at(-2);
  if (name !== before.name) return definesType(after.code, name) || stillBinds(after.code, after.language, name) ? null : 'gone';
  if (owner !== undefined) {
    // Its class has another name now, and still has it.
    const kept = [...after.found.values()].some((function_) => function_.name === name);
    return kept && !definesType(after.code, owner) ? null : 'gone';
  }
  return stillBinds(after.code, after.language, name) ? null : 'gone';
}

/** Each occurrence is looked at this far on both sides, and this many of them. */
const IMPORT_WINDOW = 2000;
const MAX_OCCURRENCES = 100;

/** Where `text` imports `name` from, as written, or null when it does not. */
function importSource(text: string, name: string): string | null {
  let seen = 0;
  for (const { index: at } of text.matchAll(new RegExp(wholeName(name), 'gu'))) {
    if (++seen > MAX_OCCURRENCES) return null;
    const before = text.slice(Math.max(0, at - IMPORT_WINDOW), at);
    const after = text.slice(at + name.length, at + name.length + IMPORT_WINDOW);
    const line = before.slice(before.lastIndexOf('\n') + 1);
    const statement = before.slice(Math.max(...[';', '"', "'", '`', '=', ')'].map((c) => before.lastIndexOf(c))) + 1);
    const list = statement.slice(statement.lastIndexOf('{') + 1);
    if (!list.includes('}') && /(?:^|\n)[ \t]*(?:import|export)\b[^{]*\{?$/.test(statement.slice(0, statement.length - list.length).slice(-200)) || /^[ \t]*import\b/.test(line)) {
      const from = /^[^;'"()=]{0,1900}\bfrom\s*['"]([^'"\n]+)['"]/.exec(after);
      if (from) return from[1]!;
    }
    if (/\b(?:const|let|var)\s*\{[^{}]*$/.test(statement.slice(-500))) {
      const from = /^[^{}]{0,1900}\}\s*=\s*require\(\s*['"]([^'"\n]+)['"]/.exec(after);
      if (from) return from[1]!;
    }
    const python = /(?:^|\n)[ \t]*from[ \t]+(\S+)[ \t]+import\b([^\n]*|[ \t]*\([^()]*)$/.exec(before.slice(Math.max(0, before.lastIndexOf('from ') - 200)));
    if (python) return python[1]!;
    if (/^[ \t]*(?:pub\s+)?(?:import|use|using)\b[^'"=]*$/.test(line)) return line;
  }
  return null;
}

/** Whether an import written as `source` names this file, as far as its last part tells. */
function namesFile(source: string, filePath: string): boolean {
  const stem = path.posix.basename(filePath).replace(/\..*$/, '');
  const place = /^(?:index|mod|lib|__init__)$/.test(stem) ? path.posix.basename(path.posix.dirname(filePath)) : stem;
  return holds(source, stem) || holds(source, place) || (place !== stem && /^\.{1,2}(?:\/|$)/.test(source) && !/\w/.test(source));
}

interface CallerFile { text: string; language: Language; code: () => string; readable: boolean }
/** Files read for calls. The process answers one tool call, so none changes meanwhile. */
const callerFiles = new Map<string, CallerFile>();

function callerFile(root: string, file: string): CallerFile {
  const place = path.join(root, file);
  let read = callerFiles.get(place);
  if (!read) {
    const held = inProject(root, place) === null ? null : textOf(place);
    const text = held ?? '';
    const language = detectLanguage(file, text);
    let masked: string | undefined;
    read = { text, language, code: () => (masked ??= maskCode(text, language)), readable: held !== null };
    callerFiles.set(place, read);
  }
  return read;
}

interface Verdicts { total: number; broken: Place[]; unsure: Place[]; files: string[]; unread: number; unreadFiles: number }
interface Site { line: number; owner?: string; unsure: boolean; named: boolean }

/** Languages in which code of the same folder is called without an import. */
const BY_FOLDER: ReadonlySet<Language> = new Set<Language>(['go', 'java', 'kotlin', 'csharp', 'scala', 'swift']);
/** How a subclass calls the constructor above it. */
const PARENT_CALL: Partial<Record<Language, string>> = { typescript: 'super', tsx: 'super', javascript: 'super', jsx: 'super', java: 'super', dart: 'super', csharp: 'base', python: '__init__', php: '__construct' };

/**
 * Files that may still call a function the index no longer has: it forgets the
 * calls once it has read that. They import this file, or one that passes it on,
 * or need no import.
 */
function possibleCallers(cg: CodeGraph, root: string, filePath: string, language: Language): string[] {
  const files = new Set(cg.getFileDependents(filePath));
  for (const file of [...files].slice(0, MAX_FILES_READ)) {
    if (/^[ \t]*export[ \t]*(?:\*|\{)/m.test(callerFile(root, file).text)) for (const further of cg.getFileDependents(file)) files.add(further);
  }
  if (BY_FOLDER.has(language)) {
    const folder = path.posix.dirname(filePath);
    for (const file of cg.getFiles()) if (file.language === language && path.posix.dirname(file.path) === folder) files.add(file.path);
  }
  return [...files];
}

/** Each call of a changed function, read from the disk as it is now, until `until`. */
function callsOf(cg: CodeGraph, root: string, filePath: string, key: string, before: Before, after: Functions, until: number): Verdicts {
  const now = after.found.get(key);
  const name = calledAs(key, before.name);
  const owner = name === before.name ? null : segments(key).slice(0, -1).join('::');
  const inFile = cg.getNodesInFile(filePath);
  const owners = owner === null ? [] : inFile.filter((node) => node.qualifiedName === owner && node.kind !== 'import');
  const targets = [...inFile.filter((node) => node.qualifiedName === key && CALLABLE_KINDS.has(node.kind)), ...owners];
  const shared = callablesNamed(cg, before.name).some((node) => !(node.filePath === filePath && node.qualifiedName === key));
  const edges = cg.getIncomingEdgesTo(targets.map((node) => node.id), [...CALLS, 'references']);
  const extended = cg.getIncomingEdgesTo(owners.map((node) => node.id), ['extends']);
  const sources = cg.getNodesByIds([...new Set([...edges, ...extended].map((edge) => edge.source))]);
  /** What the index says of each file that calls it. */
  const known = new Map<string, Site[]>();
  for (const edge of edges) {
    const source = sources.get(edge.source);
    if (!source || edge.line === undefined || isConfigNode(source)) continue;
    (known.get(source.filePath) ?? known.set(source.filePath, []).get(source.filePath)!).push({
      line: edge.line, owner: source.kind === 'file' ? undefined : source.name, named: edge.kind === 'references',
      unsure: isGuess(edge) || (shared && (confidenceOf(edge) ?? 1) < CERTAIN_AMONG_SEVERAL),
    });
  }
  const subclasses = groupBy(extended.flatMap((edge) => sources.get(edge.source) ?? []), (node) => node.filePath);
  for (const file of subclasses.keys()) if (!known.has(file)) known.set(file, []);
  // Without a target the index has read the change, and has no call of it.
  if (!now) for (const file of [...(before.callers ?? []), ...(targets.length === 0 ? possibleCallers(cg, root, filePath, after.language) : cg.getFileDependents(filePath))]) if (!known.has(file)) known.set(file, []);
  if (!known.has(filePath)) known.set(filePath, []);
  const verdicts: Verdicts = { total: 0, broken: [], unsure: [], files: [...known.keys()], unread: 0, unreadFiles: 0 };
  const verdictOf = (call: ReturnType<typeof callsIn>[number]['call']) => (now ? judge(call, before.forms as Inputs[], now.forms as Inputs[]) : 'broken');
  const put = (verdict: 'fits' | 'broken' | 'unsure', place: Place) => {
    verdicts.total++;
    if (verdict !== 'fits') verdicts[verdict].push(place);
  };
  let filesRead = 0;
  for (const [file, sites] of [...known].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const caller = file === filePath || (filesRead++ < MAX_FILES_READ && Date.now() < until) ? callerFile(root, file) : null;
    if (!caller?.readable) {
      // One that is gone holds no call.
      if (caller && !fs.lstatSync(path.join(root, file), { throwIfNoEntry: false })) continue;
      if (sites.length > 0) verdicts.unread += sites.length;
      else verdicts.unreadFiles++;
      continue;
    }
    const { text, code, language } = caller;
    const current = fileDrift(cg, file) === 'current';
    const parent = subclasses.get(file) && PARENT_CALL[language];
    if (parent) {
      for (const { line, call } of callsIn(code(), language, parent)) {
        if (call.args === null || (current && !subclasses.get(file)!.some((node) => line >= node.startLine && line <= node.endLine))) continue;
        const verdict = verdictOf(call);
        put(verdict === 'broken' && (!current || parent.startsWith('__')) ? 'unsure' : verdict, { file, line });
      }
    }
    if (!text.includes(name)) continue;
    const calls = callsIn(code(), language, name);
    if (sites.length > 0 && current) {
      const rows = text.split('\n');
      const lines = new Map<number, Site[]>();
      for (const site of sites) (lines.get(site.line) ?? lines.set(site.line, []).get(site.line)!).push(site);
      for (const [line, here] of lines) {
        let written = calls.filter((call) => call.line === line);
        // A chain is written below where it starts, unless the name is on this line, out of reach.
        if (written.length === 0 && !holds(rows[line - 1] ?? '', name)) written = calls.filter((call) => call.line > line && call.line <= line + CHAIN_LINES && !lines.has(call.line)).slice(0, 1);
        if (written.length === 0 && here.every((site) => site.named)) continue;
        const all = written.map(({ call }) => verdictOf(call));
        const worst = all.length === 0 ? 'unsure' : all.includes('broken') ? 'broken' : all.includes('unsure') ? 'unsure' : 'fits';
        put(worst === 'broken' && here.every((site) => site.unsure) ? 'unsure' : worst, { file, line: written[0]?.line ?? line, owner: here.find((site) => site.owner)?.owner });
      }
      continue;
    }
    // The lines have moved since it was indexed, so every call of the name is looked at.
    const from = importSource(text, name);
    if (!now && file === filePath && from !== null) continue; // moved away, and imported from its new place
    if (from !== null && file !== filePath && !namesFile(from, filePath) && definedAt(root, file, from, name)) continue;
    const imported = from !== null && namesFile(from, filePath);
    const doubtful = file === filePath ? shared && segments(key).length > 1 : shared || (from !== null && !imported) || (!now && !imported);
    for (const { line, call } of calls) {
      if (call.args === null && (file === filePath || sites.length === 0)) continue;
      const verdict = verdictOf(call);
      put(verdict === 'broken' && doubtful ? 'unsure' : verdict, { file, line });
    }
    if (sites.length > 0) for (const line of hiddenCalls(text, code(), name)) put('unsure', { file, line });
  }
  return verdicts;
}

/** Whether the file that `from` names, as `file` writes it, defines `name` itself: the call is of that one. */
function definedAt(root: string, file: string, from: string, name: string): boolean {
  if (!from.startsWith('.')) return false;
  const base = from.includes('/') ? path.posix.join(path.posix.dirname(file), from)
    : path.posix.join(path.posix.dirname(file), '../'.repeat(from.search(/[^.]|$/) - 1), from.replace(/^\.+/, '').replace(/\./g, '/'));
  const stem = base.replace(/\.[cm]?jsx?$/, '');
  return ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.py', '.vue'].some((end) => {
    const target = callerFile(root, stem + end);
    return target.readable && new RegExp(`\\b(?:function\\s*\\*?|const|let|var|def|class)\\s+${wholeName(name)}`, 'u').test(target.code());
  });
}

const written = (inputs: Inputs) => inputs.params.map(({ name, required, rest }) =>
  `${rest && name !== '...' ? '...' : ''}${/^[\p{L}\p{N}_$]{1,40}$|^\.\.\.$/u.test(name) ? name : '{…}'}${required || rest ? '' : '?'}`).join(', ');
const clipped = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

const placesOf = (places: readonly Place[], room: number) => places.slice(0, room).map(({ file, line, owner }) => `${plainPath(file)}:${line}${owner ? ` (${plainName(owner)})` : ''}`).join(', ')
  + (places.length > room ? `${room > 0 ? ' ' : ''}+${places.length - room}` : '');

/** One change and the calls it leaves behind, or null when every call fits. */
function lineFor(cg: CodeGraph, filePath: string, key: string, before: Before, after: Functions, { total, broken, unsure, unread, unreadFiles }: Verdicts): string | null {
  if (broken.length + unsure.length === 0) return null;
  const now = after.found.get(key);
  const called = calledAs(key, before.name);
  const twin = !now && called === before.name && [...after.found.values()].some((function_) => function_.name === called);
  const name = plainName(twin ? withOwner(key) : called);
  const form = (forms: ReadonlyArray<Inputs | null>, other: ReadonlyArray<Inputs | null>) => forms.find((one) => !other.some((two) => JSON.stringify(one) === JSON.stringify(two))) ?? forms[0]!;
  const parts: string[] = [];
  if (!now) parts.push(`\`${name}\` is no longer in ${plainPath(filePath)}.`);
  else {
    const [was, is] = [written(form(before.forms, now.forms)!), written(form(now.forms, before.forms)!)].map((list) => clipped(list, 120));
    parts.push(was === is ? `\`${name}(${is})\` takes other types now.` : `\`${name}(${was})\` is now \`${name}(${is})\`.`);
  }
  if (broken.length > 0) {
    parts.push(`${now ? `${broken.length} of ${plural(total, 'call')} ${broken.length === 1 ? 'does' : 'do'} not fit it yet` : `${plural(broken.length, 'call')} still ${broken.length === 1 ? 'uses' : 'use'} it`}: ${placesOf(broken, MAX_CALLS_NAMED)}.`);
  }
  const room = Math.max(0, MAX_CALLS_NAMED - broken.length);
  if (unsure.length > 0) parts.push(`${plural(unsure.length, broken.length > 0 ? 'more call' : 'call')} to check${room > 0 ? `: ${placesOf(unsure, room)}` : ''}.`);
  if (unread > 0) parts.push(`${plural(unread, 'more call')} not read.`);
  if (unreadFiles > 0) parts.push(`${plural(unreadFiles, 'more file')} not read.`);
  const nodes = cg.getNodesInFile(filePath).filter((node) => node.qualifiedName === key && CALLABLE_KINDS.has(node.kind));
  if (nodes.length > 0 && closestTests(cg, nodes, 1).files.length > 0) parts.push(testsOf(cg, nodes, path.posix.basename));
  return clean(parts.join(' '));
}

/** `lines` under a heading, as many as fit, with the rest counted. */
function editNote(heading: string, lines: readonly string[]): string | null {
  for (let kept = lines.length; kept > 0; kept--) {
    const more = lines.length - kept;
    const text = lines.length === 1 && heading === '' ? `Nervura: ${lines[0]}`
      : [`Nervura:${heading}`, ...lines.slice(0, kept).map((line) => `- ${line}`), ...(more > 0 ? [`+${plural(more, 'more changed function')} with calls to look at.`] : [])].join('\n');
    if (text.length <= MAX_EDIT_CHARS) return text;
  }
  return null;
}

/** An edit's files, with what reading them takes loaded. Null when it changed none that was there. */
export async function editToCheck(input: Record<string, unknown>): Promise<FileEdit[] | null> {
  const edits = editsIn(input);
  if (edits.length === 0) return null;
  await prepare(edits.map(({ file }) => file));
  return edits;
}

/** How long the calls of one tool call are read for: the host stops waiting, and other edits of the session wait for the record. */
const READING_MS = 1500;

/** The text of an edited file, empty when it is gone, or null when it cannot be read. */
const textNow = (file: string): string | null => (fs.lstatSync(file, { throwIfNoEntry: false }) ? textOf(file) : '');

/** The calls an edit left behind, each change once. */
export function impactOfEdit(cg: CodeGraph, root: string, input: Record<string, unknown>, edits: readonly FileEdit[]): string | null {
  const until = Date.now() + READING_MS;
  const lines = withEditRecord(input.session_id, (record) => edits.flatMap(({ file, before }): string[] => {
    const filePath = inProject(root, file);
    const text = filePath === null || !cg.getFile(filePath) ? null : textNow(file);
    if (filePath === null || text === null) return [];
    const place = path.join(root, filePath);
    const after = functionsIn(filePath, text);
    const waiting = record[place];
    const earlier = before === null ? null : functionsIn(filePath, before);
    const was = new Map<string, Before>([...(earlier?.found ?? indexedFunctions(cg, filePath) ?? new Map<string, Function>()), ...Object.entries(waiting ?? {})]);
    /** With the files that call it now: the index forgets them once it has read a text without it. */
    const remember = (key: string, function_: Before, files?: readonly string[]): Before => ({
      ...function_, callers: [...new Set([...(function_.callers ?? []), ...(files ?? callingFiles(cg, filePath, key))])].slice(0, MAX_FILES_READ),
    });
    if (after.broken && (waiting || earlier?.broken === false)) {
      record[place] = Object.fromEntries([...was].map(([key, function_]) => [key, after.found.has(key) ? function_ : remember(key, function_)]));
      return [];
    }
    const kept: Record<string, Before> = {};
    const said: string[] = [];
    for (const [key, function_] of was) {
      const change = changeOf(key, function_, after);
      if (change === null) continue;
      kept[key] = function_;
      if (function_.said === change) continue;
      if (change === 'wait') {
        kept[key] = remember(key, function_);
        continue;
      }
      const verdicts = callsOf(cg, root, filePath, key, function_, after, until);
      kept[key] = { ...remember(key, function_, verdicts.files), said: change };
      const line = lineFor(cg, filePath, key, function_, after, verdicts);
      if (line !== null) said.push(line);
    }
    record[place] = kept;
    return said;
  }));
  return editNote('', lines);
}

/** The files the index has a call from. */
function callingFiles(cg: CodeGraph, filePath: string, key: string): string[] {
  const owner = segments(key).slice(0, -1).join('::');
  const constructor = CONSTRUCTORS.test(segments(key).at(-1)!);
  const targets = cg.getNodesInFile(filePath).filter((node) => node.qualifiedName === key || (constructor && node.qualifiedName === owner));
  const sources = cg.getNodesByIds([...new Set(cg.getIncomingEdgesTo(targets.map((node) => node.id), CALLS).map((edge) => edge.source))]);
  return [...new Set([...sources.values()].map((node) => node.filePath))];
}

/** The files a session changed whose calls may still be behind, with what reading them takes loaded. */
export async function editsToRecall(input: Record<string, unknown>): Promise<boolean> {
  const files = withEditRecord(input.session_id, (record) => Object.keys(record));
  if (files.length > 0) await prepare(files);
  return files.length > 0;
}

/** At the user's next message: the calls that still do not fit. Once, and only what is certain. */
export function impactReminder(cg: CodeGraph, root: string, input: Record<string, unknown>): string | null {
  const until = Date.now() + READING_MS;
  return withEditRecord(input.session_id, (record: EditRecord) => editNote(' calls left behind by earlier edits in this session.', Object.entries(record).flatMap(([place, functions]) => {
    const filePath = inProject(root, place);
    const text = filePath === null || !cg.getFile(filePath) ? null : textNow(place);
    if (filePath === null || text === null) return [];
    const now = functionsIn(filePath, text);
    if (now.broken && Object.values(functions).some((function_) => function_.said === undefined)) return [];
    delete record[place];
    return Object.entries(functions).flatMap(([key, function_]) => {
      const change = changeOf(key, function_, now);
      if (change === null || change === 'wait') return [];
      const verdicts = callsOf(cg, root, filePath, key, function_, now, until);
      return verdicts.broken.length > 0 ? lineFor(cg, filePath, key, function_, now, { ...verdicts, unsure: [] }) ?? [] : [];
    });
  })));
}
