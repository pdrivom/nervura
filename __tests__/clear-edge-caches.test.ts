/**
 * `clearEdgeCaches()` resets edge- and resolution-derived caches between passes
 * while keeping immutable node, file, and filesystem caches warm.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import CodeGraph from '../src/index';
import { ReferenceResolver } from '../src/resolution/index';

describe('ReferenceResolver.clearEdgeCaches', () => {
  let dir: string;
  let cg: CodeGraph | undefined;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clear-edge-caches-'));
    fs.writeFileSync(path.join(dir, 'a.ts'), 'export class Base { run() {} }\nexport class Sub extends Base {}\nexport function caller(s: Sub) { s.run(); }\n');
    cg = CodeGraph.initSync(dir);
  });

  afterEach(() => {
    cg?.destroy();
    cg = undefined;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('preserves immutable node/file caches while resetting supertypeGen and edge-derived lookups', async () => {
    await cg!.indexAll();
    const queries = (cg as unknown as { queries: ConstructorParameters<typeof ReferenceResolver>[1] }).queries;
    const resolver = new ReferenceResolver(dir, queries);
    resolver.initialize();
    resolver.warmCaches();

    const priv = resolver as unknown as {
      cachesWarmed: boolean;
      knownNames: Set<string> | null;
      knownFiles: Set<string> | null;
      fileLinesCache: Map<string, string[]>;
      supertypeGen: number;
      supertypeMemo: Map<string, string[]>;
      importMappingCache: Map<string, unknown>;
      methodMatchCache: Map<string, unknown>;
    };

    priv.fileLinesCache.set('a.ts', ['cached-line']);
    priv.supertypeMemo.set('Sub', ['OldBase']);
    priv.importMappingCache.set('a.ts', new Map());
    priv.methodMatchCache.set('k', null);

    const beforeNames = priv.knownNames;
    const beforeFiles = priv.knownFiles;
    const beforeGen = priv.supertypeGen;

    resolver.clearEdgeCaches();

    expect(priv.cachesWarmed).toBe(true);
    expect(priv.knownNames).toBe(beforeNames);
    expect(priv.knownFiles).toBe(beforeFiles);
    expect(priv.fileLinesCache.get('a.ts')).toEqual(['cached-line']);
    expect(priv.supertypeGen).toBe(beforeGen + 1);
    expect(priv.supertypeMemo.size).toBe(0);
    expect(priv.importMappingCache.size).toBe(0);
    expect(priv.methodMatchCache.size).toBe(0);

    // Behavioral check: newly inserted `extends` edges become visible after clearEdgeCaches().
    const subNode = cg!.getNodesByName('Sub')[0]!;
    const callerNode = cg!.getNodesByName('caller')[0]!;
    expect(resolver.getResolutionContext().getSupertypes('Sub', 'typescript')).toContain('Base');
    queries.insertEdge({ source: subNode.id, target: callerNode.id, kind: 'implements', line: 2, column: 0 });
    expect(resolver.getResolutionContext().getSupertypes('Sub', 'typescript')).not.toContain('caller');
    resolver.clearEdgeCaches();
    expect(resolver.getResolutionContext().getSupertypes('Sub', 'typescript')).toEqual(expect.arrayContaining(['Base', 'caller']));

    // Full clearCaches() still drops everything including immutable caches.
    resolver.clearCaches();
    expect(priv.cachesWarmed).toBe(false);
    expect(priv.knownNames).toBeNull();
    expect(priv.knownFiles).toBeNull();
    expect(priv.fileLinesCache.size).toBe(0);
    expect(priv.supertypeGen).toBe(beforeGen + 3);
  });
});
