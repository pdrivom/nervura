import type { Node } from '../types';

// Each bucket holds the only file that can answer a lookup. Collisions across
// files fall back to SQL. Within a file we always compare the full spelling.
export interface SymbolIndex {
  files: string[];
  names: Int32Array;
  qualified: Int32Array;
}

function bucket(key: string, table: Int32Array): number {
  let hash = 0;
  for (let i = 0; i < key.length; i++) hash = Math.imul(hash, 31) + key.charCodeAt(i);
  return (hash ^ (hash >>> 16)) & (table.length - 1);
}

// Both shared tables together occupy at most 2 MiB. Larger graphs keep
// streaming distinct names from the covering SQLite index.
export function createSymbolIndex(count: number): SymbolIndex | undefined {
  if (count === 0 || count > 65_536) return undefined;
  const size = 2 ** Math.ceil(Math.log2(Math.max(1, count * 4)));
  const slots = new SharedArrayBuffer(size * 8);
  return { files: [], names: new Int32Array(slots, 0, size), qualified: new Int32Array(slots, size * 4) };
}

export function recordSymbol(table: Int32Array, key: string, file: number): void {
  const slot = bucket(key, table);
  const prior = table[slot];
  table[slot] = prior && prior !== file ? -1 : file;
}

export function lookupSymbol(index: SymbolIndex, key: string, field: 'name' | 'qualifiedName',
  cached: (path: string) => Node[] | undefined): Node[] | undefined {
  const table = field === 'name' ? index.names : index.qualified;
  const file = table[bucket(key, table)]!;
  if (file === 0) return [];
  if (file < 0) return undefined;
  const nodes = cached(index.files[file - 1]!);
  // Avoid a quadratic scan when resolving many names from one generated file.
  if (!nodes || nodes.length > 128) return undefined;
  return nodes.filter(node => node[field] === key);
}
