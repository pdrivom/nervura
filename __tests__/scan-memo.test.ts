/**
 * A sync keeps, for each file, which linking passes found nothing in its text,
 * and does not search it again for them until the text changes. These hold it
 * to what matters: an edited file is searched again, an answer never outlives
 * the text or the rules it came from, and the links are a fresh index's.
 */
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createHash } from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const reads = vi.hoisted(() => new Set<string>());
vi.mock('../src/file-limits', async (importOriginal) => {
  const real = await importOriginal<typeof import('../src/file-limits')>();
  return {
    ...real,
    readSourceText: (file: string, ...rest: unknown[]) => {
      reads.add(file);
      return (real.readSourceText as (...args: unknown[]) => string | null)(file, ...rest);
    },
  };
});

import CodeGraph from '../src';
import { SCAN, ScanMemo, scanKey } from '../src/resolution/scan-memo';

const sha = (text: string): string => createHash('sha256').update(text).digest('hex');

describe('ScanMemo', () => {
  it('keeps an answer for the text the index holds, and only for the question asked', () => {
    const memo = new ScanMemo(new Map([['a.ts', { contentHash: sha('text'), known: 0 }]]));
    expect(memo.has('a.ts', SCAN.registry)).toBe(false);
    memo.note('a.ts', SCAN.registry, 'text');
    memo.note('a.ts', SCAN.markup, 'edited between passes');
    expect([memo.has('a.ts', SCAN.registry), memo.has('a.ts', SCAN.markup)]).toEqual([true, false]);
    expect([...memo.unsaved()]).toEqual([{ file: 'a.ts', key: scanKey(sha('text')), known: SCAN.registry }]);
  });

  it('keeps nothing for a text the index does not hold, or a file it does not know', () => {
    const memo = new ScanMemo(new Map([['a.ts', { contentHash: sha('indexed'), known: 0 }]]));
    memo.note('a.ts', SCAN.registry, 'saved since');
    memo.note('b.ts', SCAN.registry, 'text');
    expect([memo.has('a.ts', SCAN.registry), memo.has('b.ts', SCAN.registry), [...memo.unsaved()].length]).toEqual([false, false, 0]);
  });
});

describe('sync with kept answers', () => {
  let dir: string;
  let graphs: CodeGraph[] = [];
  const write = (file: string, text: string): void => fs.writeFileSync(path.join(dir, file), text);
  const PLAIN = (i: number): string => `export function plain${i}(list: number[], at: number) {\n  return list[at] + ${i};\n}\n`;
  const TABLE =
    'function saveIt() { return 1; }\nfunction loadIt() { return 2; }\n' +
    'const actions = { save: saveIt, load: loadIt };\nexport function runIt(name: string) {\n  return actions[name]();\n}\n';

  beforeEach(() => {
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cg-scan-memo-')));
    for (let i = 0; i < 12; i++) write(`plain${i}.ts`, PLAIN(i));
    write('table.ts', TABLE);
    write('bus.ts', "import { EventEmitter } from 'events';\nconst bus = new EventEmitter();\nfunction onDone() {}\nbus.on('done', onDone);\nexport function finish() { bus.emit('done'); }\n");
  });
  afterEach(() => {
    for (const graph of graphs) graph.close();
    graphs = [];
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const open = async (): Promise<CodeGraph> => {
    const graph = await CodeGraph.init(dir, { index: true });
    graphs.push(graph);
    return graph;
  };
  const linksOf = (graph: CodeGraph): string[] => {
    const nodes = new Map(graph.getFiles().flatMap((f) => graph.getNodesInFile(f.path)).map((n) => [n.id, `${n.filePath}:${n.qualifiedName}:${n.startLine}`] as const));
    return graph.getOutgoingEdgesFrom([...nodes.keys()]).map((e) => `${e.kind} ${nodes.get(e.source)} -> ${nodes.get(e.target)} @${e.line} ${JSON.stringify(e.metadata ?? {})}`).sort();
  };
  const synthesized = (graph: CodeGraph, by: string): number => linksOf(graph).filter((l) => l.includes(`"synthesizedBy":"${by}"`)).length;
  const db = (graph: CodeGraph): { prepare(sql: string): { all(): unknown[] }; exec(sql: string): void } =>
    (graph as unknown as { db: { getDb(): never } }).db.getDb();
  const sameAsFresh = async (graph: CodeGraph): Promise<void> => {
    const synced = linksOf(graph);
    const copy = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cg-scan-memo-fresh-')));
    try {
      fs.cpSync(dir, copy, { recursive: true });
      const fresh = await CodeGraph.init(copy, { index: true });
      try {
        expect(synced).toEqual(linksOf(fresh));
      } finally {
        fresh.close();
      }
    } finally {
      fs.rmSync(copy, { recursive: true, force: true });
    }
  };

  it('does not read a file again that holds nothing any pass looks for', async () => {
    const graph = await open();
    write('plain0.ts', `${PLAIN(0)}// one\n`);
    await graph.sync();
    write('plain0.ts', `${PLAIN(0)}// two\n`);
    reads.clear();
    await graph.sync();
    const read = [...reads].map((file) => path.basename(file));
    expect(read.filter((file) => /^plain(?:[1-9]|1[01])\.ts$/.test(file))).toEqual([]);
    expect(synthesized(graph, 'object-registry')).toBe(2);
    await sameAsFresh(graph);
  }, 60_000);

  it('searches a file again once it is edited, both ways', async () => {
    const graph = await open();
    write('plain0.ts', `${PLAIN(0)}// one\n`);
    await graph.sync();
    write('plain1.ts', TABLE.replace(/It/g, 'Other'));
    await graph.sync();
    expect(synthesized(graph, 'object-registry')).toBe(4);
    await sameAsFresh(graph);
    write('table.ts', PLAIN(20));
    write('plain2.ts', "import { EventEmitter } from 'events';\nconst e = new EventEmitter();\nfunction hear() {}\ne.on('x', hear);\nexport function tell() { e.emit('x'); }\n");
    await graph.sync();
    expect(synthesized(graph, 'object-registry')).toBe(2);
    await sameAsFresh(graph);
    // Back to a text it had before.
    write('table.ts', TABLE);
    write('plain1.ts', PLAIN(1));
    await graph.sync();
    expect(synthesized(graph, 'object-registry')).toBe(2);
    await sameAsFresh(graph);
  }, 60_000);

  it('uses no answer another version of the rules kept', async () => {
    const graph = await open();
    write('plain0.ts', `${PLAIN(0)}// one\n`);
    await graph.sync();
    // An older version, wrong about every file.
    db(graph).exec(`UPDATE synthesis_scans SET known = -1, text_key = 'older' || text_key`);
    write('plain0.ts', `${PLAIN(0)}// two\n`);
    await graph.sync();
    expect(synthesized(graph, 'object-registry')).toBe(2);
    await sameAsFresh(graph);
  }, 60_000);

  it('drops the answers of a file that leaves the project', async () => {
    const graph = await open();
    write('plain0.ts', `${PLAIN(0)}// one\n`);
    await graph.sync();
    fs.rmSync(path.join(dir, 'plain3.ts'));
    await graph.sync();
    const kept = (db(graph).prepare('SELECT file_path FROM synthesis_scans').all() as Array<{ file_path: string }>).map((r) => r.file_path);
    expect(kept).toContain('plain4.ts');
    expect(kept).not.toContain('plain3.ts');
  }, 60_000);
});
