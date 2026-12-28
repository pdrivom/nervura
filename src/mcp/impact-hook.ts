/**
 * What `nervura grep-hook` says about the effect of a change: with the code an
 * agent opens, who relies on it and which tests are closest; after an edit,
 * which calls no longer fit what it changed.
 *
 * It holds names, paths, counts and line numbers, and never a line of a file.
 */
import * as path from 'path';
import { withEditRecord, type Before, type EditRecord } from '../edit-record';
import { extractFromSource } from '../extraction/tree-sitter';
import { detectLanguage, getParser, initGrammars, loadGrammarsForLanguages } from '../extraction/grammars';
import type CodeGraph from '../index';
import { closestTests } from '../graph/closest-tests';
import { fileDrift } from '../graph/file-drift';
import { callsIn, changed, inputsOf, judge, maskCode, type Inputs } from '../graph/inputs';
import { wholeNamePattern } from '../graph/symbol-references';
import { testCodeReading } from '../graph/test-code';
import type { Edge, Language, Node } from '../types';
import { escapesRoot, plainName, plainPath } from '../utils';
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
    const shared = cg.getNodesByName(node.name).filter((other) => CALLABLE_KINDS.has(other.kind)).length > 1;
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
  const same = cg.getNodesByName(node.name).filter((other) => CALLABLE_KINDS.has(other.kind) && shortName(other) === name);
  return `\`${plainName(name)}\`${same.length > 1 ? ` (${plainPath(node.filePath)})` : ''}`;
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
interface Functions { found: Map<string, Function>; broken: boolean }
interface Place { file: string; line: number; owner?: string }

const segments = (qualifiedName: string) => qualifiedName.split(/::|\./);
/** The name a call writes: a constructor is called by its class. */
const calledAs = (key: string, name: string) => (CONSTRUCTORS.test(name) ? segments(key).at(-2) ?? name : name);

/** Load what {@link functionsIn} needs to read these files. */
async function prepare(files: readonly string[]): Promise<void> {
  await initGrammars();
  await loadGrammarsForLanguages([...new Set(files.map((file) => detectLanguage(file)))]);
}

/** The functions of a file with this text. `broken`: it does not parse, as in the middle of a change. */
function functionsIn(filePath: string, text: string): Functions {
  const found = new Map<string, Function>();
  if (text === '') return { found, broken: false };
  const language = detectLanguage(filePath, text);
  const code = maskCode(text, language);
  for (const node of extractFromSource(filePath, text, language).nodes) {
    if (!CALLABLE_KINDS.has(node.kind)) continue;
    const inputs = node.language === language ? inputsOf(code, language, { name: node.name, startLine: node.startLine, startColumn: node.startColumn, isMethod: node.kind === 'method' }) : null;
    const known = found.get(node.qualifiedName);
    if (known) known.forms.push(inputs);
    else found.set(node.qualifiedName, { name: node.name, forms: [inputs] });
  }
  return { found, broken: getParser(language)?.parse(text)?.rootNode.hasError ?? false };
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

/** What became of a function, as one text, or null when no call can be affected. */
function changeOf(before: Before, now: Function | undefined): string | null {
  if (!now) return 'gone';
  const [was, is] = [before.forms, now.forms];
  if (was.includes(null) || is.includes(null)) return null;
  return changed(was as Inputs[], is as Inputs[]) ? JSON.stringify(is) : null;
}

/** Whether a line of `text` imports `name`, in one of the ways the languages write it. */
function importsName(text: string, name: string): boolean {
  const word = wholeNamePattern(name).source;
  return [`^\\s*(?:import|from|use|using)\\b[^;'"=\\n]*${word}`, `^\\s*(?:import|export)\\b[^;'"()=]*${word}[^;'"()=]*\\}\\s*from\\b`, `^\\s*from\\s+\\S+\\s+import\\s*\\([^)]*${word}`]
    .some((pattern) => new RegExp(pattern, 'mu').test(text));
}

interface CallerFile { text: string; language: Language; code: () => string }
/** Files read for calls. The process answers one tool call, so none changes meanwhile. */
const callerFiles = new Map<string, CallerFile>();

function callerFile(root: string, file: string): CallerFile {
  const place = path.join(root, file);
  let read = callerFiles.get(place);
  if (!read) {
    const text = textOf(place) ?? '';
    const language = detectLanguage(file, text);
    let masked: string | undefined;
    read = { text, language, code: () => (masked ??= maskCode(text, language)) };
    callerFiles.set(place, read);
  }
  return read;
}

interface Verdicts { total: number; broken: Place[]; unsure: Place[]; files: string[]; unread: number }

/** Each call of a changed function, read from the disk as it is now. */
function callsOf(cg: CodeGraph, root: string, filePath: string, key: string, before: Before, now: Function | undefined): Verdicts {
  const name = calledAs(key, before.name);
  const owner = name === before.name ? null : segments(key).slice(0, -1).join('::');
  const targets = cg.getNodesInFile(filePath).filter((node) => (node.qualifiedName === key && CALLABLE_KINDS.has(node.kind)) || (owner !== null && node.qualifiedName === owner && node.kind !== 'import'));
  const shared = cg.getNodesByName(before.name).filter((node) => CALLABLE_KINDS.has(node.kind) && !(node.filePath === filePath && node.qualifiedName === key)).length > 0;
  const edges = cg.getIncomingEdgesTo(targets.map((node) => node.id), [...CALLS, 'references']);
  const sources = cg.getNodesByIds([...new Set(edges.map((edge) => edge.source))]);
  /** What the index says of each file that calls it. */
  const known = new Map<string, Array<{ line: number; owner?: string; unsure: boolean; named: boolean }>>();
  const add = (file: string, site: { line: number; owner?: string; unsure: boolean; named: boolean }) => (known.get(file) ?? known.set(file, []).get(file)!).push(site);
  for (const edge of edges) {
    const source = sources.get(edge.source);
    if (!source || edge.line === undefined || isConfigNode(source)) continue;
    add(source.filePath, {
      line: edge.line, owner: source.kind === 'file' ? undefined : source.name, named: edge.kind === 'references',
      unsure: isGuess(edge) || (shared && (confidenceOf(edge) ?? 1) < CERTAIN_AMONG_SEVERAL),
    });
  }
  // The index forgets a call once it has read that the function is gone. The files that made one still import this one.
  if (!now) for (const file of [...(before.callers ?? []), ...cg.getFileDependents(filePath)]) if (!known.has(file)) known.set(file, []);
  if (!known.has(filePath)) known.set(filePath, []);
  const verdicts: Verdicts = { total: 0, broken: [], unsure: [], files: [...known.keys()], unread: 0 };
  for (const [file, sites] of [...known].sort(([a], [b]) => (a < b ? -1 : 1))) {
    if (verdicts.files.indexOf(file) >= MAX_FILES_READ) {
      verdicts.unread += sites.length;
      continue;
    }
    const { text, code, language } = callerFile(root, file);
    if (!text.includes(name)) continue;
    const calls = callsIn(code(), language, name);
    const verdictOf = (call: (typeof calls)[number]['call']) => (now ? judge(call, before.forms as Inputs[], now.forms as Inputs[]) : 'broken');
    const put = (verdict: 'fits' | 'broken' | 'unsure', place: Place) => {
      verdicts.total++;
      if (verdict !== 'fits') verdicts[verdict].push(place);
    };
    if (sites.length > 0 && fileDrift(cg, file) === 'current') {
      const lines = new Map<number, Array<(typeof sites)[number]>>();
      for (const site of sites) lines.set(site.line, [...(lines.get(site.line) ?? []), site]);
      for (const [line, here] of lines) {
        let written = calls.filter((call) => call.line === line);
        if (written.length === 0) written = calls.filter((call) => call.line > line && call.line <= line + CHAIN_LINES).slice(0, 1);
        if (written.length === 0 && here.every((site) => site.named)) continue;
        const all = written.map(({ call }) => verdictOf(call));
        const worst = all.length === 0 ? 'unsure' : all.includes('broken') ? 'broken' : all.includes('unsure') ? 'unsure' : 'fits';
        put(worst === 'broken' && here.every((site) => site.unsure) ? 'unsure' : worst, { file, line: written[0]?.line ?? line, owner: here.find((site) => site.owner)?.owner });
      }
      continue;
    }
    // The lines have moved since it was indexed, so every call of the name is looked at.
    const imported = importsName(text, name);
    if (!now && file === filePath && imported) continue; // moved away, and imported from its new place
    const doubtful = file === filePath ? shared && segments(key).length > 1 : shared || (!now && !imported);
    for (const { line, call } of calls) {
      if (call.args === null && (file === filePath || sites.length === 0)) continue;
      const verdict = verdictOf(call);
      put(verdict === 'broken' && doubtful ? 'unsure' : verdict, { file, line });
    }
  }
  return verdicts;
}

const written = (inputs: Inputs) => inputs.params.map(({ name, required, rest }) =>
  `${rest && name !== '...' ? '...' : ''}${/^[\p{L}\p{N}_$]{1,40}$|^\.\.\.$/u.test(name) ? name : '{…}'}${required || rest ? '' : '?'}`).join(', ');
const clipped = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

const placesOf = (places: readonly Place[], room: number) => places.slice(0, room).map(({ file, line, owner }) => `${plainPath(file)}:${line}${owner ? ` (${plainName(owner)})` : ''}`).join(', ')
  + (places.length > room ? `${room > 0 ? ' ' : ''}+${places.length - room}` : '');

/** One change and the calls it leaves behind, or null when every call fits. */
function lineFor(cg: CodeGraph, filePath: string, key: string, before: Before, now: Function | undefined, { total, broken, unsure, unread }: Verdicts): string | null {
  if (broken.length + unsure.length === 0) return null;
  const name = plainName(calledAs(key, before.name));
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

/** The calls an edit left behind, each change once. */
export function impactOfEdit(cg: CodeGraph, root: string, input: Record<string, unknown>, edits: readonly FileEdit[]): string | null {
  const lines = withEditRecord(input.session_id, (record) => edits.flatMap(({ file, before }): string[] => {
    const filePath = inProject(root, file);
    if (filePath === null || !cg.getFile(filePath)) return [];
    const place = path.join(root, filePath);
    const after = functionsIn(filePath, textOf(file) ?? '');
    const waiting = record[place];
    const earlier = before === null ? null : functionsIn(filePath, before);
    const was = new Map<string, Before>([...(earlier?.found ?? indexedFunctions(cg, filePath) ?? new Map<string, Function>()), ...Object.entries(waiting ?? {})]);
    if (after.broken && (waiting || earlier?.broken === false)) {
      record[place] = Object.fromEntries(was);
      return [];
    }
    const kept: Record<string, Before> = {};
    const said: string[] = [];
    for (const [key, function_] of was) {
      const now = after.found.get(key);
      const change = changeOf(function_, now);
      if (change === null) continue;
      kept[key] = function_;
      if (function_.said === change) continue;
      const verdicts = callsOf(cg, root, filePath, key, function_, now);
      kept[key] = { ...function_, said: change, callers: [...new Set([...(function_.callers ?? []), ...verdicts.files])].slice(0, MAX_FILES_READ) };
      const line = lineFor(cg, filePath, key, function_, now, verdicts);
      if (line !== null) said.push(line);
    }
    record[place] = kept;
    return said;
  }));
  return editNote('', lines);
}

/** The files a session changed whose calls may still be behind, with what reading them takes loaded. */
export async function editsToRecall(input: Record<string, unknown>): Promise<boolean> {
  const files = withEditRecord(input.session_id, (record) => Object.keys(record));
  if (files.length > 0) await prepare(files);
  return files.length > 0;
}

/** At the user's next message: the calls that still do not fit. Once, and only what is certain. */
export function impactReminder(cg: CodeGraph, root: string, input: Record<string, unknown>): string | null {
  return withEditRecord(input.session_id, (record: EditRecord) => editNote(' calls left behind by earlier edits in this session.', Object.entries(record).flatMap(([place, functions]) => {
    const filePath = inProject(root, place);
    if (filePath === null || !cg.getFile(filePath)) return [];
    const now = functionsIn(filePath, textOf(place) ?? '');
    if (now.broken && Object.values(functions).some((function_) => function_.said === undefined)) return [];
    delete record[place];
    return Object.entries(functions).flatMap(([key, function_]) => {
      if (changeOf(function_, now.found.get(key)) === null) return [];
      const verdicts = callsOf(cg, root, filePath, key, function_, now.found.get(key));
      return verdicts.broken.length > 0 ? lineFor(cg, filePath, key, function_, now.found.get(key), { ...verdicts, unsure: [] }) ?? [] : [];
    });
  })));
}

