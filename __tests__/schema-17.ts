import type { SqliteDatabase } from '../src/db/sqlite-adapter';

/**
 * Give a current index the shape it had up to schema 17, when `edges` and
 * `unresolved_refs` were tables that held node ids, with its rows kept. A test
 * of an older index starts from this, then takes away what later versions
 * added. FTS and the triggers that feed it are the same in both.
 */
export function toSchema17(db: SqliteDatabase): void {
  const foreignKeys = (db.prepare('PRAGMA foreign_keys').get() as { foreign_keys: number }).foreign_keys;
  db.exec('PRAGMA foreign_keys = OFF');
  const triggers = db
    .prepare("SELECT name, sql FROM sqlite_master WHERE type = 'trigger' AND tbl_name = 'nodes'")
    .all() as Array<{ name: string; sql: string }>;
  for (const { name } of triggers) db.exec(`DROP TRIGGER ${name}`);
  db.exec(`
    CREATE TABLE edges_17 (
      id INTEGER PRIMARY KEY AUTOINCREMENT, source TEXT NOT NULL, target TEXT NOT NULL, kind TEXT NOT NULL,
      metadata TEXT, line INTEGER, col INTEGER, provenance TEXT DEFAULT NULL,
      FOREIGN KEY (source) REFERENCES nodes(id) ON DELETE CASCADE,
      FOREIGN KEY (target) REFERENCES nodes(id) ON DELETE CASCADE
    );
    INSERT INTO edges_17 SELECT id, source, target, kind, metadata, line, col, provenance FROM edges;
    CREATE TABLE unresolved_refs_17 (
      id INTEGER PRIMARY KEY AUTOINCREMENT, from_node_id TEXT NOT NULL, reference_name TEXT NOT NULL,
      reference_kind TEXT NOT NULL, line INTEGER NOT NULL, col INTEGER NOT NULL, candidates TEXT,
      file_path TEXT NOT NULL DEFAULT '', language TEXT NOT NULL DEFAULT 'unknown',
      status TEXT NOT NULL DEFAULT 'pending', name_tail TEXT NOT NULL DEFAULT '',
      FOREIGN KEY (from_node_id) REFERENCES nodes(id) ON DELETE CASCADE
    );
    INSERT INTO unresolved_refs_17
      SELECT id, from_node_id, reference_name, reference_kind, line, col, candidates, file_path, language, status, name_tail FROM unresolved_refs;
    DROP VIEW edges;
    DROP VIEW unresolved_refs;
    DROP TABLE edge_rows;
    DROP TABLE unresolved_ref_rows;
    CREATE TABLE nodes_17 (
      id TEXT PRIMARY KEY, kind TEXT NOT NULL, name TEXT NOT NULL, qualified_name TEXT NOT NULL,
      file_path TEXT NOT NULL, language TEXT NOT NULL, start_line INTEGER NOT NULL, end_line INTEGER NOT NULL,
      start_column INTEGER NOT NULL, end_column INTEGER NOT NULL, docstring TEXT, signature TEXT, visibility TEXT,
      is_exported INTEGER DEFAULT 0, is_async INTEGER DEFAULT 0, is_static INTEGER DEFAULT 0,
      is_abstract INTEGER DEFAULT 0, decorators TEXT, type_parameters TEXT, return_type TEXT, updated_at INTEGER NOT NULL
    );
    INSERT INTO nodes_17 (rowid, id, kind, name, qualified_name, file_path, language, start_line, end_line, start_column,
        end_column, docstring, signature, visibility, is_exported, is_async, is_static, is_abstract, decorators,
        type_parameters, return_type, updated_at)
      SELECT * FROM nodes;
    DROP TABLE nodes;
    PRAGMA legacy_alter_table = ON;
    ALTER TABLE nodes_17 RENAME TO nodes;
    ALTER TABLE edges_17 RENAME TO edges;
    ALTER TABLE unresolved_refs_17 RENAME TO unresolved_refs;
    PRAGMA legacy_alter_table = OFF;
    CREATE INDEX idx_nodes_kind ON nodes(kind, file_path, start_line, id);
    CREATE INDEX idx_nodes_name ON nodes(name);
    CREATE INDEX idx_nodes_qualified_name ON nodes(qualified_name);
    CREATE INDEX idx_nodes_file_path ON nodes(file_path);
    CREATE INDEX idx_nodes_language ON nodes(language);
    CREATE INDEX idx_nodes_file_line ON nodes(file_path, start_line);
    CREATE INDEX idx_nodes_lower_name ON nodes(lower(name));
    CREATE INDEX idx_edges_kind ON edges(kind);
    CREATE INDEX idx_edges_source_kind ON edges(source, kind);
    CREATE INDEX idx_edges_target_kind ON edges(target, kind);
    CREATE UNIQUE INDEX idx_edges_identity ON edges(source, target, kind, IFNULL(line, -1), IFNULL(col, -1));
    CREATE INDEX idx_edges_provenance ON edges(provenance);
    CREATE INDEX idx_edges_synthesis_site ON edges(CASE WHEN json_valid(metadata) THEN json_extract(metadata, '$.registeredAt') END)
      WHERE CASE WHEN json_valid(metadata) THEN json_extract(metadata, '$.synthesizedBy') END IS NOT NULL;
    CREATE INDEX idx_unresolved_from_node ON unresolved_refs(from_node_id);
    CREATE INDEX idx_unresolved_name ON unresolved_refs(reference_name);
    CREATE INDEX idx_unresolved_file_path ON unresolved_refs(file_path);
    CREATE INDEX idx_unresolved_from_name ON unresolved_refs(from_node_id, reference_name);
    CREATE INDEX idx_unresolved_status ON unresolved_refs(status);
    CREATE INDEX idx_unresolved_failed_tail ON unresolved_refs(name_tail) WHERE status = 'failed';
    CREATE INDEX idx_unresolved_failed_import_tail ON unresolved_refs(reference_kind, name_tail) WHERE status = 'failed' AND reference_kind = 'imports';
    CREATE INDEX idx_unresolved_failed_import_name ON unresolved_refs(reference_kind, reference_name) WHERE status = 'failed' AND reference_kind = 'imports';
    CREATE INDEX idx_unresolved_failed_module_name ON unresolved_refs(status, reference_name) WHERE status = 'failed' AND name_tail GLOB 'module:*';
    CREATE INDEX idx_unresolved_failed_module_member ON unresolved_refs(status, substr(reference_name, length(rtrim(reference_name, replace(reference_name, '.', ''))) + 1)) WHERE status = 'failed' AND name_tail GLOB 'module:*';
    DELETE FROM schema_versions WHERE version >= 17;
    INSERT INTO schema_versions (version, applied_at, description) VALUES (17, 0, 'schema 17');
  `);
  for (const { sql } of triggers) db.exec(sql);
  db.exec(`PRAGMA foreign_keys = ${foreignKeys ? 'ON' : 'OFF'}`);
}
