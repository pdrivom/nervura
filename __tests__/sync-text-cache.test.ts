/**
 * A sync that rebuilds the synthesized edges runs every whole-project pass over
 * the same files, one pass after another. The resolver kept the text of a fixed
 * number of files, so a project with more than that read each file from disk
 * again for each pass. The rebuild now keeps text up to a size instead.
 */

import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';

const reads = vi.hoisted(() => new Map<string, number>());
vi.mock('../src/file-limits', async (importOriginal) => {
  const real = await importOriginal<typeof import('../src/file-limits')>();
  return {
    ...real,
    readSourceText: (file: string, ...rest: unknown[]) => {
      reads.set(file, (reads.get(file) ?? 0) + 1);
      return (real.readSourceText as (...args: unknown[]) => string | null)(file, ...rest);
    },
  };
});

import CodeGraph from '../src';
import { LRUCache } from '../src/resolution/lru-cache';

describe('LRUCache with a weight budget', () => {
  const byLength = { budget: 10, of: (text: string) => text.length };

  it('keeps more entries than its count while they fit the budget', () => {
    const cache = new LRUCache<string, string>(2, byLength);
    for (const key of ['a', 'b', 'c', 'd']) cache.set(key, 'xx');
    expect(['a', 'b', 'c', 'd'].map((key) => cache.get(key))).toEqual(['xx', 'xx', 'xx', 'xx']);
  });

  it('drops the least recently used once over the budget, never below its count', () => {
    const cache = new LRUCache<string, string>(2, byLength);
    for (const key of ['a', 'b', 'c']) cache.set(key, 'xxx');
    cache.get('a');
    cache.set('d', 'xxx');
    expect([cache.has('a'), cache.has('b'), cache.has('c'), cache.has('d')]).toEqual([true, false, true, true]);
    cache.set('e', 'x'.repeat(50));
    expect([cache.size, cache.has('d'), cache.has('e')]).toEqual([2, true, true]);
  });

  it('weighs a replaced value again, and nothing after a clear', () => {
    const cache = new LRUCache<string, string>(1, byLength);
    cache.set('a', 'x'.repeat(9));
    cache.set('a', 'x');
    cache.set('b', 'x'.repeat(9));
    expect(cache.size).toBe(2);
    cache.set('a', 'xx');
    expect([cache.has('a'), cache.has('b')]).toEqual([true, false]);
    cache.clear();
    cache.set('c', 'x'.repeat(5));
    cache.set('d', 'x'.repeat(5));
    expect(cache.size).toBe(2);
  });

  it('holds exactly its count without a budget', () => {
    const cache = new LRUCache<string, string>(2);
    for (const key of ['a', 'b', 'c']) cache.set(key, '');
    expect([cache.size, cache.has('a')]).toEqual([2, false]);
  });
});

describe('sync with more files than the text cache counts', () => {
  const FILES = 130;
  let dir: string;
  let cg: CodeGraph | undefined;

  beforeEach(() => {
    // The smallest text cache there is, 64 files.
    vi.stubEnv('CODEGRAPH_RESOLVER_CACHE_SIZE', '320');
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cg-sync-text-')));
    fs.mkdirSync(path.join(dir, 'src'));
    fs.writeFileSync(
      path.join(dir, 'src', 'bus.ts'),
      "import { EventEmitter } from 'events';\nexport const bus = new EventEmitter();\n"
    );
    for (let i = 0; i < FILES; i++) {
      fs.writeFileSync(
        path.join(dir, 'src', `mod${i}.ts`),
        `import { bus } from './bus';\nexport function onEvent${i}() { return ${i}; }\n` +
          `export function listen${i}() { bus.on('event-${i}', onEvent${i}); }\n` +
          `export function send${i}() { bus.emit('event-${(i + 1) % FILES}'); }\n`
      );
    }
  });

  afterEach(() => {
    cg?.close();
    cg = undefined;
    vi.unstubAllEnvs();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('reads an unchanged file a few times at most, and links by the edited text', async () => {
    cg = await CodeGraph.init(dir, { index: true });
    const calledBySend0 = () => {
      const send = cg!.getNodesByName('send0')[0]!;
      return cg!.getCallees(send.id).map((c) => c.node.name).filter((n) => n.startsWith('onEvent'));
    };
    expect(calledBySend0()).toEqual(['onEvent1']);

    const edited = path.join(dir, 'src', 'mod0.ts');
    fs.writeFileSync(edited, fs.readFileSync(edited, 'utf8').replace("emit('event-1')", "emit('event-7')"));
    reads.clear();
    await cg.sync();

    expect(calledBySend0()).toEqual(['onEvent7']);
    const unchanged = [...reads].filter(([file]) => /mod[1-9]\d*\.ts$/.test(file)).map(([, n]) => n);
    expect(unchanged.length).toBeGreaterThan(100);
    expect(Math.max(...unchanged)).toBeLessThanOrEqual(2);
  });
});
