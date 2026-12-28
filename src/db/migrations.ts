/**
 * Database Migrations
 *
 * Schema versioning and migration support.
 */

import { SqliteDatabase } from './sqlite-adapter';
import { referenceNameTail, MEMBER_TAIL_SQL, MODULE_PARKED_SQL } from './reference-tail';

/**
 * Current schema version
 */
export const CURRENT_SCHEMA_VERSION = 19;

/**
 * Migration definition
 */
interface Migration {
  version: number;
  description: string;
  up: (db: SqliteDatabase) => void;
}

/**
 * All migrations in order
 *
 * Note: Version 1 is the initial schema, handled by schema.sql
 * Future migrations go here.
 */
const migrations: Migration[] = [
  {
    version: 2,
    description: 'Add project metadata, provenance tracking, and unresolved ref context',
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS project_metadata (
          key TEXT PRIMARY KEY,
          value TEXT NOT NULL,
          updated_at INTEGER NOT NULL
        );
        ALTER TABLE unresolved_refs ADD COLUMN file_path TEXT NOT NULL DEFAULT '';
        ALTER TABLE unresolved_refs ADD COLUMN language TEXT NOT NULL DEFAULT 'unknown';
        ALTER TABLE edges ADD COLUMN provenance TEXT DEFAULT NULL;
        CREATE INDEX IF NOT EXISTS idx_unresolved_file_path ON unresolved_refs(file_path);
        CREATE INDEX IF NOT EXISTS idx_edges_provenance ON edges(provenance);
      `);
    },
  },
  {
    version: 3,
    description: 'Add lower(name) expression index for memory-efficient case-insensitive lookups',
    up: (db) => {
      db.exec(`
        CREATE INDEX IF NOT EXISTS idx_nodes_lower_name ON nodes(lower(name));
      `);
    },
  },
  {
    version: 4,
    description:
      'Drop redundant idx_edges_source / idx_edges_target (covered by source_kind / target_kind composites)',
    up: (db) => {
      db.exec(`
        DROP INDEX IF EXISTS idx_edges_source;
        DROP INDEX IF EXISTS idx_edges_target;
      `);
    },
  },
  {
    version: 5,
    description:
      'Add nodes.return_type — normalized return/result type for receiver-type inference (C++ singletons/factories, #645)',
    up: (db) => {
      db.exec(`
        ALTER TABLE nodes ADD COLUMN return_type TEXT;
      `);
    },
  },
  {
    version: 6,
    description:
      'Dedup duplicate edge rows and add a UNIQUE identity index so INSERT OR IGNORE actually dedups (#1034)',
    up: (db) => {
      // `insertEdge` has always used `INSERT OR IGNORE`, but the edges table had
      // no UNIQUE constraint, so nothing conflicted and byte-identical rows
      // accumulated whenever two passes emitted the same edge. Collapse each
      // identity group to its lowest id, then add the constraint that makes
      // `OR IGNORE` keep its promise. IFNULL folds nullable line/col so
      // coordinate-less edges dedup too (SQLite treats each NULL as distinct) —
      // and it MUST match the GROUP BY exactly, or the index creation would
      // fail on a pair the DELETE left behind. Idempotent: the index is
      // `IF NOT EXISTS` and the DELETE is a no-op once the table is unique.
      db.exec(`
        DELETE FROM edges
        WHERE id NOT IN (
          SELECT MIN(id) FROM edges
          GROUP BY source, target, kind, IFNULL(line, -1), IFNULL(col, -1)
        );
        CREATE UNIQUE INDEX IF NOT EXISTS idx_edges_identity
          ON edges(source, target, kind, IFNULL(line, -1), IFNULL(col, -1));
      `);
    },
  },
  {
    version: 7,
    description:
      'Add name_segment_vocab — prose-word → symbol-name lookup for the prompt hook’s graph-derived gate',
    up: (db) => {
      // DDL only — instant on any size database (the row-churn hazards of #1067
      // don't apply). The table starts EMPTY on migrated databases; `sync`
      // detects that over a populated graph and backfills batched+yielding
      // (CodeGraph.rebuildNameSegmentVocab), and a full index into a fresh
      // database fills it from scratch. Keep the definition in lockstep with
      // schema.sql.
      db.exec(`
        CREATE TABLE IF NOT EXISTS name_segment_vocab (
          segment TEXT NOT NULL,
          name TEXT NOT NULL,
          PRIMARY KEY (segment, name)
        ) WITHOUT ROWID;
      `);
    },
  },
  {
    version: 8,
    description:
      'Track attempted-but-unresolvable refs as status=failed so sync can retry them when a changed file adds a matching symbol (#1240)',
    up: (db) => {
      // DDL only — instant on any size database. No backfill needed: rows are
      // only ever queried by name_tail once they carry status='failed', and
      // both fields are written together by markReferencesFailed. Legacy rows
      // (all 'pending' after this migration) are orphans from interrupted runs
      // that the #1187 sweep grinds down on the next sync, marking survivors
      // failed with their tails as it goes. The tail index is partial: on a
      // healthy index the pending set is empty and the failed set is the only
      // population worth indexing. Keep the definitions in lockstep with
      // schema.sql. ALTER TABLE has no IF NOT EXISTS, so guard each column for
      // idempotency — a database created from current schema.sql already has
      // both (matters when migrations are re-run from an older recorded
      // version, as the v6 regression test does).
      const cols = db.prepare('PRAGMA table_info(unresolved_refs)').all() as Array<{ name: string }>;
      const hasColumn = (name: string) => cols.some((c) => c.name === name);
      if (!hasColumn('status')) {
        db.exec("ALTER TABLE unresolved_refs ADD COLUMN status TEXT NOT NULL DEFAULT 'pending'");
      }
      if (!hasColumn('name_tail')) {
        db.exec("ALTER TABLE unresolved_refs ADD COLUMN name_tail TEXT NOT NULL DEFAULT ''");
      }
      db.exec(`
        CREATE INDEX IF NOT EXISTS idx_unresolved_status ON unresolved_refs(status);
        CREATE INDEX IF NOT EXISTS idx_unresolved_failed_tail ON unresolved_refs(name_tail) WHERE status = 'failed';
      `);
    },
  },
  {
    version: 9,
    description:
      'Add files.generated — index-time content-header generated-file detection for ranking (#1500)',
    up: (db) => {
      // DDL only — instant on any size database, and NO backfill: the flag is
      // derived from file CONTENT, which this migration has no access to (the
      // files table stores a hash, not the bytes). Migrated rows therefore stay
      // 0 until the next full index re-extracts them, and every reader unions
      // the flag with the path-only check, so an un-backfilled database keeps
      // exactly the pre-#1500 behavior instead of regressing. `sync` heals it
      // file-by-file as files change. This is why the CHANGELOG entry says a
      // re-index is required to pick up the new detection.
      //
      // ALTER TABLE has no IF NOT EXISTS, so guard for idempotency — a database
      // created from current schema.sql already has the column (matters when
      // migrations are re-run from an older recorded version, as the v6
      // regression test does). Keep in lockstep with schema.sql.
      const cols = db.prepare('PRAGMA table_info(files)').all() as Array<{ name: string }>;
      if (!cols.some((c) => c.name === 'generated')) {
        db.exec('ALTER TABLE files ADD COLUMN generated INTEGER NOT NULL DEFAULT 0');
      }
      db.exec(
        'CREATE INDEX IF NOT EXISTS idx_files_generated ON files(path) WHERE generated = 1'
      );
    },
  },
  {
    version: 10,
    description: 'Track synthesis inputs and stabilize synthesis traversal for incremental refresh (#1988)',
    up: (db) => {
      db.exec(`
        DROP INDEX IF EXISTS idx_nodes_kind;
        CREATE INDEX idx_nodes_kind ON nodes(kind, file_path, start_line, id);
        CREATE TABLE IF NOT EXISTS synthesis_inputs (
          file_path TEXT PRIMARY KEY REFERENCES files(path) ON DELETE CASCADE
        );
        CREATE INDEX IF NOT EXISTS idx_edges_synthesis_site ON edges(CASE WHEN json_valid(metadata) THEN json_extract(metadata, '$.registeredAt') END)
          WHERE CASE WHEN json_valid(metadata) THEN json_extract(metadata, '$.synthesizedBy') END IS NOT NULL;
        UPDATE edges SET metadata = json_set(CASE WHEN json_valid(metadata) THEN metadata ELSE '{}' END, '$.synthesizedBy', 'go-method-contains')
          WHERE kind = 'contains' AND provenance IS NULL AND EXISTS (
            SELECT 1 FROM nodes s JOIN nodes t ON t.id = edges.target
            WHERE s.id = edges.source AND s.language = 'go' AND t.language = 'go'
              AND s.kind IN ('struct', 'class', 'interface', 'enum', 'type_alias') AND t.kind = 'method'
              AND s.file_path != t.file_path
          );
        INSERT OR REPLACE INTO project_metadata(key, value, updated_at)
          VALUES ('synthesis_pending', '1', 0);
      `);
    },
  },
  {
    version: 11,
    description: 'Guard synthesis metadata lookups against malformed JSON',
    up: (db) => {
      // Existing v10 indexes keep their old expression under IF NOT EXISTS.
      // Rebuild transactionally; the guarded v10 definition also lets older
      // databases containing malformed metadata reach this migration safely.
      db.exec(`
        DROP INDEX IF EXISTS idx_edges_synthesis_site;
        CREATE INDEX idx_edges_synthesis_site
          ON edges(CASE WHEN json_valid(metadata) THEN json_extract(metadata, '$.registeredAt') END)
          WHERE CASE WHEN json_valid(metadata) THEN json_extract(metadata, '$.synthesizedBy') END IS NOT NULL;
      `);
    },
  },
  {
    version: 12,
    description: 'Retry a failed import when sync adds the file it names: path tails and failed-import indexes',
    up: (db) => {
      // Partial over failed imports, so both stay small. Keep the definitions
      // in lockstep with schema.sql.
      db.exec(`
        CREATE INDEX IF NOT EXISTS idx_unresolved_failed_import_tail ON unresolved_refs(reference_kind, name_tail) WHERE status = 'failed' AND reference_kind = 'imports';
        CREATE INDEX IF NOT EXISTS idx_unresolved_failed_import_name ON unresolved_refs(reference_kind, reference_name) WHERE status = 'failed' AND reference_kind = 'imports';
      `);
      // A path import parked before this version carries its dotted tail —
      // the extension or a path fragment — which no file's keys match.
      // Rewrite it to the path tail a failed import is parked under now.
      // Idempotent: a rewritten tail rewrites to itself.
      const update = db.prepare('UPDATE unresolved_refs SET name_tail = ? WHERE id = ?');
      const rows = db
        .prepare("SELECT id, reference_name FROM unresolved_refs WHERE status = 'failed' AND reference_kind = 'imports' AND reference_name LIKE '%/%'")
        .all() as Array<{ id: number; reference_name: string }>;
      for (const row of rows) update.run(referenceNameTail(row.reference_name, 'imports'), row.id);
    },
  },
  {
    version: 13,
    description: 'Retry a failed path reference when sync adds the file it names: file-name tails',
    up: (db) => {
      // A path reference parked before this version — a Liquid
      // `snippets/price.liquid` — carries its extension as its tail, which no
      // node is named. Rewrite it to the file name a failed path reference is
      // parked under now. Idempotent: a rewritten tail rewrites to itself.
      const update = db.prepare('UPDATE unresolved_refs SET name_tail = ? WHERE id = ?');
      const rows = db
        .prepare("SELECT id, reference_name, name_tail FROM unresolved_refs WHERE status = 'failed' AND reference_kind = 'references' AND reference_name LIKE '%/%.%'")
        .all() as Array<{ id: number; reference_name: string; name_tail: string }>;
      for (const row of rows) {
        const tail = referenceNameTail(row.reference_name, 'references');
        if (tail !== row.name_tail) update.run(tail, row.id);
      }
    },
  },
  {
    version: 14,
    description: 'Retry a failed route module reference when sync adds or changes its file: module tails',
    up: (db) => {
      // A route's reference to the module it lazily loads, parked before this
      // version — React Router's `lazy-import:./pages/Team`, Vue Router's and
      // Angular's `import:./home/home.component#HomeComponent`, each also
      // behind `layout:` — carries a fragment of its path as its tail
      // ('/pages/Team', 'component#HomeComponent'), which no file's keys
      // match. Rewrite it to the module tail it is parked under now.
      // Idempotent: a rewritten tail rewrites to itself.
      //
      // Each prefix is a range of idx_unresolved_name. The `+` keeps the
      // planner off idx_unresolved_status, which it otherwise picks although
      // 'failed' is nearly every row: on vscode's index that read 830K rows,
      // about a second, to select none.
      const update = db.prepare('UPDATE unresolved_refs SET name_tail = ? WHERE id = ?');
      const rows = db
        .prepare(`SELECT id, reference_name, reference_kind, name_tail FROM unresolved_refs
          WHERE (reference_name GLOB 'lazy-import:*' OR reference_name GLOB 'import:*' OR reference_name GLOB 'layout:*')
            AND +status = 'failed' AND +reference_kind IN ('references', 'calls')`)
        .all() as Array<{ id: number; reference_name: string; reference_kind: string; name_tail: string }>;
      for (const row of rows) {
        const tail = referenceNameTail(row.reference_name, row.reference_kind);
        if (tail !== row.name_tail) update.run(tail, row.id);
      }
    },
  },
  {
    version: 15,
    description: 'Retry a failed reference through an import binding by its whole name: module-tail name index',
    up: (db) => {
      // A failed reference through an import binding the module declares
      // under another name is parked under the module's key from this
      // version on, and still looked up by its whole name. Rows parked before
      // keep the tail their name gives, which the name lookup already finds;
      // a re-index parks them under their modules. Keep the definition in
      // lockstep with schema.sql.
      db.exec(`
        CREATE INDEX IF NOT EXISTS idx_unresolved_failed_module_name ON unresolved_refs(status, reference_name) WHERE status = 'failed' AND name_tail GLOB 'module:*';
      `);
    },
  },
  {
    version: 16,
    description: 'Retry a failed member reference through an import binding by its member: module-tail member index',
    up: (db) => {
      // A failed member reference through an import binding (`store.get`) is
      // parked under the module's key from this version on, and still looked
      // up by its member, the tail its name gives. Rows parked before keep
      // that tail, which the tail lookup already finds; a re-index parks
      // them under their modules. Keep the definition in lockstep with
      // schema.sql: the expression is MEMBER_TAIL_SQL.
      db.exec(`
        CREATE INDEX IF NOT EXISTS idx_unresolved_failed_module_member ON unresolved_refs(status, ${MEMBER_TAIL_SQL}) WHERE ${MODULE_PARKED_SQL};
      `);
    },
  },
  {
    version: 17,
    description: 'Add object_members: the names of object-literal members that have no node, for search by name (#3408)',
    up: (db) => {
      // DDL only, instant on a database of any size. The table starts EMPTY on
      // a migrated database: its rows are written with the nodes they belong
      // to, so a full index fills it and a sync fills it for the files it
      // re-reads. Until then a search finds what it found before. Keep the
      // definitions in lockstep with schema.sql.
      db.exec(`
        CREATE TABLE IF NOT EXISTS object_members (
          id INTEGER PRIMARY KEY,
          owner TEXT NOT NULL UNIQUE,
          lines TEXT NOT NULL,
          names TEXT NOT NULL,
          FOREIGN KEY (owner) REFERENCES nodes(id) ON DELETE CASCADE
        );
      `);
      // The text index over it, where this build of SQLite has FTS5 (#1532).
      // Without it the names are stored and no search reads them.
      try {
        db.exec(`
          CREATE VIRTUAL TABLE IF NOT EXISTS object_members_fts USING fts5(
            names,
            content='object_members',
            content_rowid='id',
            detail=none,
            columnsize=0
          );
          CREATE TRIGGER IF NOT EXISTS object_members_ai AFTER INSERT ON object_members BEGIN
            INSERT INTO object_members_fts(rowid, names) VALUES (NEW.id, NEW.names);
          END;
          CREATE TRIGGER IF NOT EXISTS object_members_ad AFTER DELETE ON object_members BEGIN
            INSERT INTO object_members_fts(object_members_fts, rowid, names) VALUES ('delete', OLD.id, OLD.names);
          END;
        `);
      } catch {
        // No FTS5 in this build.
      }
    },
  },
  {
    version: 18,
    description: 'Store edges and unresolved references by node number instead of node id, for an index less than half the size',
    up: (db) => {
      // Copies the three big tables, so it takes about as long as SQLite needs
      // to write them, in one transaction: a process killed part-way leaves
      // the old index. An edge or reference whose node is gone, which only a
      // connection without foreign keys could leave, is not copied. Keep the
      // definitions in lockstep with schema.sql.
      //
      // The triggers on nodes and object_members are put back as they were
      // found: an open that finds nodes' triggers missing knows a bulk load was
      // cut short, and a Node.js without FTS5 has none.
      const triggers = db
        .prepare("SELECT name, sql FROM sqlite_master WHERE type = 'trigger' AND tbl_name IN ('nodes', 'object_members')")
        .all() as Array<{ name: string; sql: string }>;
      for (const { name } of triggers) db.exec(`DROP TRIGGER ${name}`);
      db.exec(`
        ALTER TABLE nodes RENAME TO nodes_v17;
        CREATE TABLE nodes (
            pk INTEGER PRIMARY KEY,
            id TEXT NOT NULL UNIQUE,
            kind TEXT NOT NULL,
            name TEXT NOT NULL,
            qualified_name TEXT NOT NULL,
            file_path TEXT NOT NULL,
            language TEXT NOT NULL,
            start_line INTEGER NOT NULL,
            end_line INTEGER NOT NULL,
            start_column INTEGER NOT NULL,
            end_column INTEGER NOT NULL,
            docstring TEXT,
            signature TEXT,
            visibility TEXT,
            is_exported INTEGER DEFAULT 0,
            is_async INTEGER DEFAULT 0,
            is_static INTEGER DEFAULT 0,
            is_abstract INTEGER DEFAULT 0,
            decorators TEXT,
            type_parameters TEXT,
            return_type TEXT,
            updated_at INTEGER NOT NULL
        );
        INSERT INTO nodes (pk, id, kind, name, qualified_name, file_path, language, start_line, end_line, start_column, end_column,
          docstring, signature, visibility, is_exported, is_async, is_static, is_abstract, decorators, type_parameters,
          return_type, updated_at)
        SELECT rowid, id, kind, name, qualified_name, file_path, language, start_line, end_line, start_column, end_column,
          docstring, signature, visibility, is_exported, is_async, is_static, is_abstract, decorators, type_parameters,
          return_type, updated_at
        FROM nodes_v17 ORDER BY rowid;

        CREATE TABLE edge_rows (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            source INTEGER NOT NULL REFERENCES nodes(pk) ON DELETE CASCADE,
            target INTEGER NOT NULL REFERENCES nodes(pk) ON DELETE CASCADE,
            kind TEXT NOT NULL,
            metadata TEXT,
            line INTEGER,
            col INTEGER,
            provenance TEXT DEFAULT NULL
        );
        INSERT INTO edge_rows (id, source, target, kind, metadata, line, col, provenance)
        SELECT e.id, s.pk, t.pk, e.kind, e.metadata, e.line, e.col, e.provenance
        FROM edges e CROSS JOIN nodes s ON s.id = e.source CROSS JOIN nodes t ON t.id = e.target ORDER BY e.id;
        DROP TABLE edges;
        CREATE VIEW edges AS
            SELECT e.id, s.id AS source, t.id AS target, e.kind, e.metadata, e.line, e.col, e.provenance
            FROM edge_rows e JOIN nodes s ON s.pk = e.source JOIN nodes t ON t.pk = e.target;
        CREATE TRIGGER edges_insert INSTEAD OF INSERT ON edges BEGIN
            INSERT INTO edge_rows (id, source, target, kind, metadata, line, col, provenance)
            VALUES (NEW.id, IFNULL((SELECT pk FROM nodes WHERE id = NEW.source), 0), IFNULL((SELECT pk FROM nodes WHERE id = NEW.target), 0),
                NEW.kind, NEW.metadata, NEW.line, NEW.col, NEW.provenance);
        END;
        CREATE TRIGGER edges_update INSTEAD OF UPDATE ON edges BEGIN
            UPDATE edge_rows SET kind = NEW.kind, metadata = NEW.metadata, line = NEW.line, col = NEW.col, provenance = NEW.provenance,
                source = IFNULL((SELECT pk FROM nodes WHERE id = NEW.source), 0), target = IFNULL((SELECT pk FROM nodes WHERE id = NEW.target), 0)
            WHERE id = OLD.id;
        END;
        CREATE TRIGGER edges_delete INSTEAD OF DELETE ON edges BEGIN
            DELETE FROM edge_rows WHERE id = OLD.id;
        END;

        CREATE TABLE unresolved_ref_rows (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            from_node INTEGER NOT NULL REFERENCES nodes(pk) ON DELETE CASCADE,
            reference_name TEXT NOT NULL,
            reference_kind TEXT NOT NULL,
            line INTEGER NOT NULL,
            col INTEGER NOT NULL,
            candidates TEXT,
            language TEXT,
            status TEXT NOT NULL DEFAULT 'pending',
            name_tail TEXT NOT NULL DEFAULT ''
        );
        INSERT INTO unresolved_ref_rows (id, from_node, reference_name, reference_kind, line, col, candidates, language, status, name_tail)
        SELECT r.id, n.pk, r.reference_name, r.reference_kind, r.line, r.col, r.candidates, NULLIF(r.language, n.language), r.status, r.name_tail
        FROM unresolved_refs r CROSS JOIN nodes n ON n.id = r.from_node_id ORDER BY r.id;
        DROP TABLE unresolved_refs;
        CREATE VIEW unresolved_refs AS
            SELECT r.id, n.id AS from_node_id, r.reference_name, r.reference_kind, r.line, r.col, r.candidates,
                n.file_path, IFNULL(r.language, n.language) AS language, r.status, r.name_tail
            FROM unresolved_ref_rows r JOIN nodes n ON n.pk = r.from_node;
        CREATE TRIGGER unresolved_refs_insert INSTEAD OF INSERT ON unresolved_refs BEGIN
            INSERT INTO unresolved_ref_rows (id, from_node, reference_name, reference_kind, line, col, candidates, language, status, name_tail)
            VALUES (NEW.id, IFNULL((SELECT pk FROM nodes WHERE id = NEW.from_node_id), 0), NEW.reference_name, NEW.reference_kind,
                NEW.line, NEW.col, NEW.candidates, NULLIF(NEW.language, (SELECT language FROM nodes WHERE id = NEW.from_node_id)),
                IFNULL(NEW.status, 'pending'), IFNULL(NEW.name_tail, ''));
        END;
        CREATE TRIGGER unresolved_refs_update INSTEAD OF UPDATE ON unresolved_refs BEGIN
            UPDATE unresolved_ref_rows SET from_node = IFNULL((SELECT pk FROM nodes WHERE id = NEW.from_node_id), 0),
                reference_name = NEW.reference_name, reference_kind = NEW.reference_kind, line = NEW.line, col = NEW.col,
                candidates = NEW.candidates, language = NULLIF(NEW.language, (SELECT language FROM nodes WHERE id = NEW.from_node_id)),
                status = NEW.status, name_tail = NEW.name_tail
            WHERE id = OLD.id;
        END;
        CREATE TRIGGER unresolved_refs_delete INSTEAD OF DELETE ON unresolved_refs BEGIN
            DELETE FROM unresolved_ref_rows WHERE id = OLD.id;
        END;

        CREATE TABLE object_members_v18 (
            id INTEGER PRIMARY KEY,
            owner TEXT NOT NULL UNIQUE,
            lines TEXT NOT NULL,
            names TEXT NOT NULL,
            FOREIGN KEY (owner) REFERENCES nodes(id) ON DELETE CASCADE
        );
        INSERT INTO object_members_v18 SELECT id, owner, lines, names FROM object_members;
        DROP TABLE object_members;
        ALTER TABLE object_members_v18 RENAME TO object_members;

        DROP TABLE nodes_v17;
        CREATE INDEX idx_nodes_kind ON nodes(kind, file_path, start_line, id);
        CREATE INDEX idx_nodes_name ON nodes(name);
        CREATE INDEX idx_nodes_qualified_name ON nodes(qualified_name);
        CREATE INDEX idx_nodes_language ON nodes(language);
        CREATE INDEX idx_nodes_file_line ON nodes(file_path, start_line);
        CREATE INDEX idx_nodes_lower_name ON nodes(lower(name));
        CREATE INDEX idx_edges_kind ON edge_rows(kind);
        CREATE INDEX idx_edges_target_kind ON edge_rows(target, kind);
        CREATE UNIQUE INDEX idx_edges_identity
          ON edge_rows(source, kind, target, IFNULL(line, -1), IFNULL(col, -1));
        CREATE INDEX idx_unresolved_name ON unresolved_ref_rows(reference_name);
        CREATE INDEX idx_unresolved_from_name ON unresolved_ref_rows(from_node, reference_name);
        CREATE INDEX idx_unresolved_status ON unresolved_ref_rows(status) WHERE status = 'pending';
        CREATE INDEX idx_unresolved_failed_tail ON unresolved_ref_rows(name_tail) WHERE status = 'failed';
        CREATE INDEX idx_unresolved_failed_import_tail ON unresolved_ref_rows(reference_kind, name_tail) WHERE status = 'failed' AND reference_kind = 'imports';
        CREATE INDEX idx_unresolved_failed_import_name ON unresolved_ref_rows(reference_kind, reference_name) WHERE status = 'failed' AND reference_kind = 'imports';
        CREATE INDEX idx_unresolved_failed_module_name ON unresolved_ref_rows(status, reference_name) WHERE ${MODULE_PARKED_SQL};
        CREATE INDEX idx_unresolved_failed_module_member ON unresolved_ref_rows(status, ${MEMBER_TAIL_SQL}) WHERE ${MODULE_PARKED_SQL};
        CREATE INDEX idx_edges_provenance ON edge_rows(provenance) WHERE provenance IS NOT NULL;
        CREATE INDEX idx_edges_synthesis_site ON edge_rows(CASE WHEN json_valid(metadata) THEN json_extract(metadata, '$.registeredAt') END)
            WHERE CASE WHEN json_valid(metadata) THEN json_extract(metadata, '$.synthesizedBy') END IS NOT NULL;
      `);
      for (const { sql } of triggers) db.exec(sql);
      // The planner's statistics went with the old tables.
      db.exec('PRAGMA analysis_limit = 1000; ANALYZE;');
    },
  },
  {
    version: 19,
    description: 'Keep what the linking passes found a file does not hold, so a sync does not search it again',
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS synthesis_scans (
          file_path TEXT PRIMARY KEY REFERENCES files(path) ON DELETE CASCADE,
          text_key TEXT NOT NULL,
          known INTEGER NOT NULL
        );
      `);
    },
  },
];

/**
 * Get the current schema version from the database
 */
export function getCurrentVersion(db: SqliteDatabase): number {
  try {
    const row = db
      .prepare('SELECT MAX(version) as version FROM schema_versions')
      .get() as { version: number | null } | undefined;
    return row?.version ?? 0;
  } catch {
    // Table doesn't exist yet
    return 0;
  }
}

/**
 * Record a migration as applied
 */
function recordMigration(db: SqliteDatabase, version: number, description: string): void {
  db.prepare(
    'INSERT INTO schema_versions (version, applied_at, description) VALUES (?, ?, ?)'
  ).run(version, Date.now(), description);
}

/**
 * Run all pending migrations
 *
 * Another process may be opening the same index right now and running them
 * too (#2980), so `fromVersion`, read before, can be out of date by the time a
 * migration runs. Each one runs in a transaction that takes the write lock up
 * front, waiting out a process already migrating, and reads the version again
 * there, skipping a migration that process has applied. Before, the second
 * process applied it again and its open failed: recording the version broke
 * the version's uniqueness, or a migration that reads first got SQLITE_BUSY.
 * `fromVersion` stays a floor: a database built from schema.sql records only
 * v1 and the current version, and a rewound one replays what is above it.
 */
export function runMigrations(db: SqliteDatabase, fromVersion: number): void {
  const pending = migrations.filter((m) => m.version > fromVersion);

  if (pending.length === 0) {
    return;
  }

  // Sort by version
  pending.sort((a, b) => a.version - b.version);

  // Run each migration in a transaction
  for (const migration of pending) {
    db.transaction(() => {
      if (Math.max(fromVersion, getCurrentVersion(db)) >= migration.version) return;
      migration.up(db);
      recordMigration(db, migration.version, migration.description);
    }, { immediate: true })();
  }
}

/**
 * Check if the database needs migration
 */
export function needsMigration(db: SqliteDatabase): boolean {
  const current = getCurrentVersion(db);
  return current < CURRENT_SCHEMA_VERSION;
}

/**
 * Get list of pending migrations
 */
export function getPendingMigrations(db: SqliteDatabase): Migration[] {
  const current = getCurrentVersion(db);
  return migrations
    .filter((m) => m.version > current)
    .sort((a, b) => a.version - b.version);
}

/**
 * Get migration history from database
 */
export function getMigrationHistory(
  db: SqliteDatabase
): Array<{ version: number; appliedAt: number; description: string | null }> {
  const rows = db
    .prepare('SELECT version, applied_at, description FROM schema_versions ORDER BY version')
    .all() as Array<{ version: number; applied_at: number; description: string | null }>;

  return rows.map((row) => ({
    version: row.version,
    appliedAt: row.applied_at,
    description: row.description,
  }));
}
