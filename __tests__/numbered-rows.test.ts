/**
 * Edges and unresolved references are stored by node number, under views with
 * their old names and shape (schema 18). An index from before is converted when
 * it is opened to write, without losing a row.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import CodeGraph from '../src';
import { DatabaseConnection, getDatabasePath } from '../src/db';
import { CURRENT_SCHEMA_VERSION, getCurrentVersion } from '../src/db/migrations';
import { QueryBuilder } from '../src/db/queries';
import type { SqliteDatabase } from '../src/db/sqlite-adapter';
import type { Edge, Node } from '../src/types';
import { toSchema17 } from './schema-17';

const DIST_DB = path.resolve(__dirname, '../dist/db/index.js');

let root: string;
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'numbered-rows-')); });
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });

/** Every row an index holds, as a reader sees it. */
function rows(db: SqliteDatabase): Record<string, unknown[]> {
  const all = (sql: string) => db.prepare(sql).all();
  return {
    nodes: all(`SELECT rowid AS number, id, kind, name, qualified_name, file_path, language, start_line, end_line, docstring,
      signature, visibility, is_exported, is_async, is_static, is_abstract, decorators, type_parameters, return_type FROM nodes ORDER BY id`),
    edges: all('SELECT id, source, target, kind, metadata, line, col, provenance FROM edges ORDER BY id'),
    refs: all('SELECT id, from_node_id, reference_name, reference_kind, line, col, candidates, file_path, language, status, name_tail FROM unresolved_refs ORDER BY id'),
    members: all('SELECT id, owner, lines, names FROM object_members ORDER BY id'),
  };
}

/** Every table, view, index and trigger, without the layout of its definition. */
function definitions(db: SqliteDatabase): string[] {
  return (db.prepare("SELECT type, name, sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%'").all() as Array<{ type: string; name: string; sql: string }>)
    .map(({ type, name, sql }) => `${type} ${name}: ${sql.replace(/--.*/g, '').replace(/IF NOT EXISTS /g, '').replace(/["\s]+/g, '')}`)
    .sort();
}

/** An indexed project whose index has the shape of schema 17, and the rows it holds. */
async function oldIndex(): Promise<{ dbPath: string; before: ReturnType<typeof rows>; current: string[] }> {
  fs.writeFileSync(path.join(root, 'a.ts'), `
import { missing } from 'nowhere';
/** How long a session lives. */
export const SETTINGS = {
${Array.from({ length: 60 }, (_, i) => `  setting${i}: ${i},`).join('\n')}
  idleMinutes: 5,
};
export function callee(): number { return SETTINGS.idleMinutes; }
export function caller(): void { callee(); missing(); undefinedThing.go(); }
`);
  (await CodeGraph.init(root, { index: true })).close();
  const dbPath = getDatabasePath(root);
  const conn = DatabaseConnection.open(dbPath);
  conn.getDb().exec("UPDATE unresolved_refs SET language = 'javascript' WHERE reference_name = 'undefinedThing.go'");
  const before = rows(conn.getDb());
  const current = definitions(conn.getDb());
  toSchema17(conn.getDb());
  conn.close();
  expect(before.edges!.length).toBeGreaterThan(0);
  expect(before.refs!.length).toBeGreaterThan(0);
  expect(before.members!.length).toBeGreaterThan(0);
  return { dbPath, before, current };
}

describe('converting an index to numbered rows', () => {
  it('keeps every row and ends with the tables a new index has', async () => {
    const { dbPath, before, current } = await oldIndex();
    const conn = DatabaseConnection.open(dbPath);
    try {
      const db = conn.getDb();
      expect(getCurrentVersion(db)).toBe(CURRENT_SCHEMA_VERSION);
      expect(rows(db)).toEqual(before);
      expect(definitions(db)).toEqual(current);
      expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
      expect(db.prepare('PRAGMA integrity_check').get()).toEqual({ integrity_check: 'ok' });
      const queries = new QueryBuilder(db);
      expect(queries.searchNodes('caller').map((r) => r.node.name)).toContain('caller');
      expect(queries.findObjectMembers('idleMinutes')).toHaveLength(1);
    } finally {
      conn.close();
    }
  });

  it('leaves the old index when the process is killed part-way, for the next one to convert', async () => {
    const { dbPath, before } = await oldIndex();
    const child = spawnSync(process.execPath, ['-e', `
      const { DatabaseSync } = require('node:sqlite');
      const exec = DatabaseSync.prototype.exec;
      // The migration's last step: everything is written, nothing committed.
      DatabaseSync.prototype.exec = function (sql) {
        if (sql.includes('ANALYZE')) { console.log('REACHED'); process.kill(process.pid, 'SIGKILL'); }
        return exec.call(this, sql);
      };
      require(process.argv[1]).DatabaseConnection.open(process.argv[2]);
    `, DIST_DB, dbPath], { encoding: 'utf8', timeout: 30_000 });
    expect(child.stdout).toContain('REACHED');

    const reader = DatabaseConnection.open(dbPath, { readOnly: true });
    try {
      expect(getCurrentVersion(reader.getDb())).toBe(17);
      expect(rows(reader.getDb())).toEqual(before);
      expect(new QueryBuilder(reader.getDb()).getStats().edgeCount).toBe(before.edges!.length);
    } finally {
      reader.close();
    }
    const conn = DatabaseConnection.open(dbPath);
    try {
      expect(rows(conn.getDb())).toEqual(before);
    } finally {
      conn.close();
    }
  });

  it('gives back the pages the old tables used', async () => {
    const { dbPath } = await oldIndex();
    const conn = DatabaseConnection.open(dbPath);
    try {
      const pages = (name: string) => Number(conn.getDb().pragma(name, { simple: true }));
      expect(pages('freelist_count') * 4).toBeLessThanOrEqual(pages('page_count'));
    } finally {
      conn.close();
    }
  });
});

describe('the edges and unresolved_refs views', () => {
  let conn: DatabaseConnection;
  let db: SqliteDatabase;
  let queries: QueryBuilder;
  const node = (id: string, filePath = 'a.ts'): Node => ({
    id, kind: 'function', name: id, qualifiedName: id, filePath, language: 'typescript',
    startLine: 1, endLine: 2, startColumn: 0, endColumn: 0, updatedAt: 1,
  });
  const edge = (source: string, target: string, line = 1): Edge => ({ source, target, kind: 'calls', line, column: 0 });
  const count = (table: string) => (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;

  beforeEach(() => {
    conn = DatabaseConnection.initialize(path.join(root, 'test.db'));
    db = conn.getDb();
    queries = new QueryBuilder(db);
    queries.insertNodes([node('a'), node('b'), node('c', 'c.ts')]);
  });
  afterEach(() => conn.close());

  it('take an edge by node id, once', () => {
    queries.insertEdges([edge('a', 'b'), edge('a', 'b'), edge('b', 'c')]);
    queries.insertEdges([edge('a', 'b')]);
    expect(queries.getOutgoingEdges('a')).toMatchObject([{ source: 'a', target: 'b', kind: 'calls', line: 1 }]);
    expect(count('edge_rows')).toBe(2);
  });

  it('refuse an edge or a reference of a node that does not exist', () => {
    expect(() => db.prepare("INSERT OR IGNORE INTO edges (source, target, kind) VALUES ('a', 'gone', 'calls')").run()).toThrow(/FOREIGN KEY/);
    expect(() => db.prepare("INSERT INTO unresolved_refs (from_node_id, reference_name, reference_kind, line, col) VALUES ('gone', 'x', 'calls', 1, 0)").run()).toThrow(/FOREIGN KEY/);
    expect(count('edge_rows') + count('unresolved_ref_rows')).toBe(0);
  });

  it('can be updated and deleted from', () => {
    queries.insertEdges([edge('a', 'b')]);
    db.exec("UPDATE edges SET target = 'c', metadata = '{}' WHERE source = 'a'");
    expect(db.prepare('SELECT source, target, metadata FROM edges').all()).toEqual([{ source: 'a', target: 'c', metadata: '{}' }]);
    db.exec("DELETE FROM edges WHERE target = 'c'");
    expect(count('edge_rows')).toBe(0);
  });

  it("read a reference's file and language from its node, and lose its rows with the node", () => {
    queries.insertUnresolvedRef({ fromNodeId: 'c', referenceName: 'x.y', referenceKind: 'calls', line: 3, column: 4, filePath: 'c.ts', language: 'typescript' });
    queries.insertEdges([edge('a', 'c'), edge('c', 'b')]);
    expect(queries.getUnresolvedReferencesByFiles(['c.ts'])).toMatchObject([{ fromNodeId: 'c', referenceName: 'x.y', filePath: 'c.ts', language: 'typescript' }]);
    queries.deleteNodesByFile('c.ts');
    expect(count('edge_rows') + count('unresolved_ref_rows')).toBe(0);
  });

  it("keep a reference's own language where it is not its node's", () => {
    const ref = (language: 'javascript' | 'typescript') => ({ fromNodeId: 'a', referenceName: language, referenceKind: 'calls' as const, line: 1, column: 0, filePath: 'a.ts', language });
    queries.insertUnresolvedRefsBatch([ref('javascript'), ref('typescript')]);
    expect(queries.getUnresolvedReferencesByFiles(['a.ts']).map((r) => r.language)).toEqual(['javascript', 'typescript']);
    expect(db.prepare('SELECT language FROM unresolved_ref_rows ORDER BY id').all()).toEqual([{ language: 'javascript' }, { language: null }]);
  });

  it('report how many references a write changed', () => {
    const ref = (name: string) => ({ fromNodeId: 'a', referenceName: name, referenceKind: 'calls' as const, line: 1, column: 0, filePath: 'a.ts', language: 'typescript' as const });
    queries.insertUnresolvedRefsBatch([ref('x'), ref('y'), ref('z')]);
    const ids = queries.getUnresolvedReferencesByFiles(['a.ts']).filter((r) => r.referenceName !== 'z').map((r) => r.rowId!);
    expect(queries.reopenFailedReferences(ids)).toBe(0);
    expect(queries.deleteReferencesByRowIds(ids)).toBe(2);
    expect(count('unresolved_ref_rows')).toBe(1);
  });
});
