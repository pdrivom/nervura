/**
 * What the tests of one generated file at 2 MB or more share
 * (large-file-extractors, large-file-frameworks, large-file-bridges).
 *
 * A large file indexes in the time its size asks for in the languages the
 * native kernel does not read, and when it is a framework's routes file.
 *
 * large-file-indexing.test.ts covers the languages the kernel reads. The
 * same shape of slowness, work for each symbol or route that goes through
 * the whole file, was in what it does not cover: the wasm extractor's own
 * language modules, the extractors that read a file without a grammar, and
 * the framework passes that turn a routes file into routes and link each to
 * its handler. At 1.2 MB an Express file of inline handlers took 58 seconds,
 * Liquid markup 41, a CodeIgniter routes file 31, ArkTS 21, a React Native
 * Fabric spec 20, a file of event listeners 16, and React Router, Angular and
 * Play route tables about 12. A script minified to one line was worse than any
 * of them, in the pass that links an emitted event to its listeners: every
 * function of the file is around every call on that line (#3501).
 *
 * Each case here is one such file at 2 MB or more, where the square was
 * minutes. They pin that it is indexed in seconds, and that what the faster
 * path decides is what the slow one decided: a decorator on the declaration
 * under it, a tag on its own line and column, a route linked to its own
 * handler and no other, a nested route's path joined to its parent's, a
 * call that a local binding hides left unlinked.
 *
 * The time allowed is generous, for a loaded machine: every case takes a few
 * seconds.
 */

import { expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import CodeGraph from '../src/index';
import type { Node } from '../src/types';

vi.setConfig({ testTimeout: 240_000, hookTimeout: 60_000 });

/** What a case may take. Each took minutes at this size, where it was indexed at all. */
export const ALLOWED_MS = 60_000;

export const MB = 1024 * 1024;

/** `unit(i)` repeated until the text is `bytes` long, between a head and a tail. */
export function fill(bytes: number, unit: (i: number) => string, head = '', tail = ''): { text: string; count: number } {
  const parts = [head];
  let length = head.length + tail.length;
  let count = 0;
  for (; length < bytes; count++) {
    const part = unit(count);
    parts.push(part);
    length += part.length;
  }
  parts.push(tail);
  return { text: parts.join(''), count };
}
/** `unit(i)` for each of `count`. */
export const each = (count: number, unit: (i: number) => string): string => Array.from({ length: count }, (_, i) => unit(i)).join('');

let dir: string;
let cg: CodeGraph | null = null;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nervura-large-file-'));
});

afterEach(() => {
  cg?.close();
  cg = null;
  fs.rmSync(dir, { recursive: true, force: true });
});

/** The index of the current test's project. */
export const graph = (): CodeGraph => cg!;

/** An empty project again, within a test. */
export function startOver(): void {
  cg!.uninitialize();
  cg = null;
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir);
}

/** Writes the files, indexes them, and says how long that took. */
export async function index(files: Record<string, string>): Promise<number> {
  for (const [file, content] of Object.entries(files)) {
    const full = path.join(dir, file);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content);
  }
  cg = await CodeGraph.init(dir);
  const started = Date.now();
  await cg.indexAll();
  return Date.now() - started;
}

export const inFile = (file: string, kind: Node['kind']): Node[] => graph().getNodesInFile(file).filter((n) => n.kind === kind);
export const named = (file: string, name: string, kind?: Node['kind']): Node => {
  const found = graph().getNodesInFile(file).filter((n) => n.name === name && (!kind || n.kind === kind));
  expect(found.map((n) => n.kind), `${name} in ${file}`).toHaveLength(1);
  return found[0]!;
};
/** What points at a node, as `kind from name`, in order. */
export const into = (node: Node, ...kinds: string[]): string[] =>
  graph().getIncomingEdges(node.id)
    .filter((e) => kinds.includes(e.kind))
    .map((e) => `${e.kind} from ${graph().getNode(e.source)?.name}`)
    .sort();
