/**
 * A question that lands on a widely extended class costs what it keeps of the
 * class's subtypes, not what the project holds of them.
 *
 * `main.ts startup CodeMain CodeApplication` on VS Code reached `Disposable`,
 * and the search read the subtypes of each of its 5,557 descendants, one query
 * a class, to keep at most fifty. It did so again for every question.
 *
 * What is kept must be what the full walk kept, in the same order: the first
 * types it comes to, and the edges between any two types the search holds,
 * however far down they are. The second half pins that against the full walk
 * over generated hierarchies.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import CodeGraph from '../src/index';
import { GraphTraverser } from '../src/graph/traversal';
import type { QueryBuilder } from '../src/db/queries';
import type { Edge, EdgeKind, Node, Subgraph } from '../src/types';

vi.setConfig({ testTimeout: 120_000, hookTimeout: 60_000 });

let root: string | undefined;
let cg: CodeGraph | undefined;

afterEach(() => {
  cg?.close();
  cg = undefined;
  if (root) fs.rmSync(root, { recursive: true, force: true });
  root = undefined;
});

describe('a question about a class thousands of others extend', () => {
  it('reads the subtypes it keeps, not every one', async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'cg-wide-'));
    const write = (file: string, text: string) => fs.writeFileSync(path.join(root!, file), text);
    write('base.ts', 'export abstract class Lifetime {\n  release(): void {}\n}\n');
    const files = 40;
    const perFile = 200;
    for (let f = 0; f < files; f++) {
      write(`part${f}.ts`, `import { Lifetime } from './base';\n${Array.from({ length: perFile }, (_, i) =>
        `export class Part${f}x${i} extends ${i % 4 === 3 ? `Part${f}x${i - 1}` : 'Lifetime'} {}\n`).join('')}`);
    }
    cg = await CodeGraph.init(root, { index: true });

    const base = cg.getNodesByName('Lifetime').find((n) => n.kind === 'class')!;
    expect(cg.getTypeHierarchy(base.id).nodes.size).toBe(files * perFile + 1);

    const reads = vi.spyOn((cg as unknown as { queries: QueryBuilder }).queries, 'getIncomingEdges');
    const started = performance.now();
    const found = await cg.findRelevantContext('Lifetime', { searchLimit: 8, traversalDepth: 3, maxNodes: 200, minScore: 0.2 });
    expect(performance.now() - started).toBeLessThan(20_000);
    // It was one for each of the 8,000 subtypes.
    expect(reads.mock.calls.length).toBeLessThan(1_000);

    const subtypes = [...found.nodes.values()].filter((n) => /^Part\d/.test(n.name));
    expect(found.roots).toContain(base.id);
    expect(subtypes.length).toBeGreaterThanOrEqual(40);
    // Each came with the edge that says what it extends.
    for (const each of subtypes) {
      expect(found.edges.some((e) => e.kind === 'extends' && e.source === each.id), each.name).toBe(true);
    }
  });
});

describe('a type hierarchy read only as far as it is kept', () => {
  function random(seed: number): () => number {
    let state = seed >>> 0;
    return () => {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      return state / 0x100000000;
    };
  }

  /** The reads the walk makes, over a graph held in memory and in the store's order. */
  function store(count: number, pairs: Array<[number, number, EdgeKind]>): QueryBuilder {
    const nodes = new Map(Array.from({ length: count }, (_, i) => [`c${i}`, { id: `c${i}`, kind: 'class', name: `C${i}` } as Node]));
    const edges = pairs.map(([s, t, kind]) => ({ source: `c${s}`, target: `c${t}`, kind }) as Edge);
    const by = (end: 'source' | 'target', other: 'source' | 'target') => (id: string): Edge[] =>
      edges.filter((e) => e[end] === id).sort((a, b) => a.kind.localeCompare(b.kind) || (a[other] < b[other] ? -1 : 1));
    const outgoing = by('source', 'target');
    return {
      getNodeById: (id: string) => nodes.get(id) ?? null,
      getNodesByIds: (ids: string[]) => new Map(ids.filter((id) => nodes.has(id)).map((id) => [id, nodes.get(id)!])),
      getIncomingEdges: by('target', 'source'),
      getOutgoingEdges: outgoing,
      getOutgoingEdgesFrom: (ids: string[]) => ids.flatMap(outgoing),
    } as unknown as QueryBuilder;
  }

  /** What the search keeps of a hierarchy: `room` new types, and the edges whose two ends it holds. */
  function keep(hierarchy: Subgraph, held: ReadonlySet<string>, room: number): { ids: string[]; edges: string[] } {
    const ids = new Set(held);
    let added = 0;
    for (const id of hierarchy.nodes.keys()) if (!ids.has(id) && added < room) { ids.add(id); added++; }
    return {
      ids: [...ids],
      edges: hierarchy.edges.filter((e) => ids.has(e.source) && ids.has(e.target)).map((e) => `${e.source} ${e.kind} ${e.target}`),
    };
  }

  it('keeps what the full walk keeps, in its order', () => {
    const next = random(17);
    let cut = 0;
    for (let round = 0; round < 1_500; round++) {
      const count = 2 + Math.floor(next() * 60);
      const pairs: Array<[number, number, EdgeKind]> = [];
      const seen = new Set<string>();
      for (let i = 0; i < count * (0.6 + next() * 1.6); i++) {
        const source = Math.floor(next() * count);
        // Mostly a few bases many extend; now and then a cycle or a class that extends itself.
        const target = next() < 0.9 ? Math.floor(next() * next() * source) : Math.floor(next() * count);
        const kind: EdgeKind = next() < 0.7 ? 'extends' : 'implements';
        if (!seen.has(`${source} ${target} ${kind}`)) pairs.push([source, target, kind]);
        seen.add(`${source} ${target} ${kind}`);
      }
      const traverser = new GraphTraverser(store(count, pairs));
      const id = `c${Math.floor(next() * next() * count)}`;
      const held = new Set(Array.from({ length: Math.floor(next() * 8) }, () => `c${Math.floor(next() * count)}`));
      const room = Math.floor(next() * 12);

      const whole = traverser.getTypeHierarchy(id);
      const part = traverser.getTypeHierarchy(id, { held, room });
      expect(keep(part, held, room), `round ${round}`).toEqual(keep(whole, held, room));
      if (part.nodes.size < whole.nodes.size) cut++;
    }
    // Otherwise the comparison never saw a walk that stopped.
    expect(cut).toBeGreaterThan(300);
  });

  it('keeps the edge to a type the search already holds, far below where the walk stopped', () => {
    const chain = Array.from({ length: 30 }, (_, i) => [i + 1, i, 'extends'] as [number, number, EdgeKind]);
    const traverser = new GraphTraverser(store(31, chain));
    const part = traverser.getTypeHierarchy('c0', { held: new Set(['c0', 'c28', 'c29']), room: 2 });
    expect(keep(part, new Set(['c0', 'c28', 'c29']), 2)).toEqual({
      ids: ['c0', 'c28', 'c29', 'c1', 'c2'],
      edges: ['c1 extends c0', 'c2 extends c1', 'c29 extends c28'],
    });
  });
});
