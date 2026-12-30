import { describe, expect, it } from 'vitest';
import { createSymbolIndex, lookupSymbol, recordSymbol } from '../src/resolution/symbol-index';
import type { Node } from '../src/types';

describe('shared resolver symbol index', () => {
  it('keeps large projects and dense files on the indexed database path', () => {
    expect(createSymbolIndex(65_537)).toBeUndefined();
    const index = createSymbolIndex(129)!;
    recordSymbol(index.names, 'generated', index.files.push('bundle.ts'));
    expect(lookupSymbol(index, 'generated', 'name', () => Array<Node>(129))).toBeUndefined();
  });

  it('only uses a cached file for an exact match and preserves overload order', () => {
    const index = createSymbolIndex(3)!;
    const file = index.files.push('α.ts');
    const nodes = [
      { name: 'read', qualifiedName: 'A::read', startLine: 1 },
      { name: 'read', qualifiedName: 'B::read', startLine: 2 },
      { name: 'read', qualifiedName: 'A::read', startLine: 3 },
    ] as Node[];
    for (const n of nodes) {
      recordSymbol(index.names, n.name, file);
      recordSymbol(index.qualified, n.qualifiedName, file);
    }
    const worker = structuredClone(index);
    const cached = (path: string) => path === 'α.ts' ? nodes : undefined;
    expect(lookupSymbol(worker, 'read', 'name', cached)).toEqual(nodes);
    expect(lookupSymbol(worker, 'A::read', 'qualifiedName', cached)).toEqual([nodes[0], nodes[2]]);
    expect(lookupSymbol(worker, 'read', 'name', () => undefined)).toBeUndefined();
    expect(lookupSymbol(worker, 'missing', 'name', cached)).toEqual([]);
  });

  it('checks spellings within a bucket and defers cross-file collisions to SQLite', () => {
    const index = createSymbolIndex(1)!;
    recordSymbol(index.names, 'Aa', index.files.push('a.ts'));
    const cached = () => [{ name: 'Aa' }] as Node[];
    expect(lookupSymbol(index, 'BB', 'name', cached)).toEqual([]);
    recordSymbol(index.names, 'BB', index.files.push('b.ts'));
    expect(lookupSymbol(index, 'Aa', 'name', cached)).toBeUndefined();
    expect(lookupSymbol(index, 'BB', 'name', cached)).toBeUndefined();
  });
});
