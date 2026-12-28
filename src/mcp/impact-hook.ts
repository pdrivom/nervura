/**
 * What `nervura grep-hook` says about the effect of a change: with the code an
 * agent opens, who relies on it and which tests are closest.
 *
 * It holds names, paths, counts and line numbers, and never a line of a file.
 */
import * as path from 'path';
import type CodeGraph from '../index';
import { closestTests } from '../graph/closest-tests';
import { testCodeReading } from '../graph/test-code';
import type { Edge, Node } from '../types';
import { escapesRoot, plainName, plainPath } from '../utils';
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
  const relative = path.relative(root, realPath(file) ?? file);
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
