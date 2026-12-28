/**
 * Which tests to run first for a changed function or file: one ranking for the
 * hooks, `nervura impact` and `nervura affected`.
 *
 * A test is close when few calls lie between it and the changed code. Equally
 * close ones go by name (a test named after the source file), then by how often
 * they call it, then by path.
 */
import * as path from 'path';
import type CodeGraph from '../index';
import type { Edge, Node } from '../types';
import { isTestPath } from '../search/query-utils';

const REACHES: Edge['kind'][] = ['calls', 'instantiates', 'references'];
/** Calls followed from the changed code towards a test. */
const MAX_DEPTH = 5;
/** Functions followed at one distance: past this every test is reached and none is telling. */
const MAX_WIDTH = 2000;

export interface ClosestTests {
  files: string[];
  /** Tests found and not in `files`. */
  more: number;
  /** The search stopped once it had enough, so there may be others further away. */
  open: boolean;
}

/** `price_test.go`, `test_price.py`, `PriceTest.java` and `price.spec.ts` are all named after `price`. */
export function namesItsSource(testFile: string, sourceFile: string): boolean {
  const plain = (name: string) => name.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
  const stem = (file: string) => path.posix.basename(file).replace(/\.[^.]+$/, '');
  const tested = stem(testFile).replace(/[._-](?:test|tests|spec|e2e|cy)$/i, '').replace(/^test[._-]/i, '').replace(/(?<=\p{Ll}|\p{N})(?:Tests?|Spec|IT)$/u, '');
  return plain(tested) === plain(stem(sourceFile));
}

interface Reached { file: string; distance: number; calls: number }

function byCloseness(sources: readonly string[]): (a: Reached, b: Reached) => number {
  const named = new Map<string, boolean>();
  const isNamed = ({ file }: Reached): boolean => {
    if (!named.has(file)) named.set(file, sources.some((source) => namesItsSource(file, source)));
    return named.get(file)!;
  };
  return (a, b) => a.distance - b.distance || Number(isNamed(b)) - Number(isNamed(a)) || b.calls - a.calls || (a.file < b.file ? -1 : a.file > b.file ? 1 : 0);
}

/** The `wanted` test files closest to `nodes`. It looks no further than the distance at which it has them. */
export function closestTests(cg: CodeGraph, nodes: readonly Node[], wanted: number, isTest: (filePath: string) => boolean = isTestPath): ClosestTests {
  const found = new Map<string, Reached>();
  const visited = new Set(nodes.map((node) => node.id));
  let frontier = [...visited];
  let open = false;
  for (let distance = 1; frontier.length > 0; distance++) {
    if (distance > MAX_DEPTH || frontier.length > MAX_WIDTH || found.size >= wanted) { open = true; break; }
    const edges = cg.getIncomingEdgesTo(frontier, REACHES);
    const sources = cg.getNodesByIds([...new Set(edges.map((edge) => edge.source))]);
    frontier = [];
    for (const edge of edges) {
      const source = sources.get(edge.source);
      if (!source) continue;
      if (isTest(source.filePath)) {
        const known = found.get(source.filePath);
        if (!known) found.set(source.filePath, { file: source.filePath, distance, calls: 1 });
        else if (known.distance === distance) known.calls++;
      } else if (!visited.has(source.id)) {
        visited.add(source.id);
        frontier.push(source.id);
      }
    }
  }
  const ranked = [...found.values()].sort(byCloseness([...new Set(nodes.map((node) => node.filePath))]));
  return { files: ranked.slice(0, wanted).map(({ file }) => file), more: Math.max(0, ranked.length - wanted), open };
}

/** Every test file of `distances` (files between it and a changed one), the closest first. */
export function rankTestFiles(cg: CodeGraph, changedFiles: readonly string[], distances: ReadonlyMap<string, number>): string[] {
  const calls = new Map<string, number>();
  const edges = cg.getIncomingEdgesTo(cg.getNodesInFiles(changedFiles).map((node) => node.id), REACHES);
  const sources = cg.getNodesByIds([...new Set(edges.map((edge) => edge.source))]);
  for (const edge of edges) {
    const file = sources.get(edge.source)?.filePath;
    if (file !== undefined && distances.has(file)) calls.set(file, (calls.get(file) ?? 0) + 1);
  }
  return [...distances].map(([file, distance]) => ({ file, distance, calls: calls.get(file) ?? 0 })).sort(byCloseness(changedFiles)).map(({ file }) => file);
}
