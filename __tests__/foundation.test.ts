/**
 * Foundation Tests
 *
 * Tests for the CodeGraph foundation layer.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import { ToolHandler, __setLoadCodeGraphForTests } from '../src/mcp/tools';
import * as os from 'os';
import { CodeGraph } from '../src';
import { Node, Edge } from '../src/types';
import { isInitialized, getCodeGraphDir, validateDirectory, isCodeGraphDataDir, makePrivateFolder, nervuraHome } from '../src/directory';
import { DatabaseConnection, getDatabasePath, removeDatabaseFiles } from '../src/db';
import { CURRENT_SCHEMA_VERSION } from '../src/db/migrations';

// Create a temporary directory for each test
function createTempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'nervura-test-'));
}

// Clean up temporary directory
function cleanupTempDir(dir: string): void {
  if (fs.existsSync(dir)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** Normalize a PRAGMA read across return shapes (array | object | scalar). */
function pragmaValue(raw: unknown, key: string): unknown {
  const row = Array.isArray(raw) ? raw[0] : raw;
  if (row !== null && typeof row === 'object') return (row as Record<string, unknown>)[key];
  return row;
}

describe('Nervura Foundation', () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = createTempDir();
  });

  afterEach(() => {
    cleanupTempDir(tempDir);
  });

  describe('Initialization', () => {
    it('should initialize a new project', () => {
      const cg = CodeGraph.initSync(tempDir);

      expect(CodeGraph.isInitialized(tempDir)).toBe(true);
      expect(fs.existsSync(getCodeGraphDir(tempDir))).toBe(true);
      expect(fs.existsSync(getDatabasePath(tempDir))).toBe(true);

      cg.close();
    });

    it('should throw if already initialized', () => {
      const cg = CodeGraph.initSync(tempDir);
      cg.close();

      expect(() => CodeGraph.initSync(tempDir)).toThrow(/already initialized/i);
    });
  });

  describe('Opening Projects', () => {
    it('should open an existing project', () => {
      // First initialize
      const cg1 = CodeGraph.initSync(tempDir);
      cg1.close();

      // Then open
      const cg2 = CodeGraph.openSync(tempDir);
      expect(cg2.getProjectRoot()).toBe(path.resolve(tempDir));
      cg2.close();
    });

    it('should throw if not initialized', () => {
      expect(() => CodeGraph.openSync(tempDir)).toThrow(/not initialized/i);
    });
  });

  describe('Static Methods', () => {
    it('isInitialized should return false for new directory', () => {
      expect(CodeGraph.isInitialized(tempDir)).toBe(false);
    });

    it('isInitialized should return true after init', () => {
      const cg = CodeGraph.initSync(tempDir);
      expect(CodeGraph.isInitialized(tempDir)).toBe(true);
      cg.close();
    });
  });

  describe('Database', () => {
    it('should create database with correct schema', () => {
      const cg = CodeGraph.initSync(tempDir);

      // Check that we can get stats (requires tables to exist)
      const stats = cg.getStats();
      expect(stats.nodeCount).toBe(0);
      expect(stats.edgeCount).toBe(0);
      expect(stats.fileCount).toBe(0);

      cg.close();
    });

    it('restores every secondary index after a crash inside bulk parse load (#1556)', () => {
      const dbPath = getDatabasePath(tempDir);
      const first = DatabaseConnection.initialize(dbPath);
      const before = (first.getDb()
        .prepare("SELECT name FROM sqlite_master WHERE type = 'index' ORDER BY name")
        .all() as Array<{ name: string }>).map((r) => r.name);
      first.beginBulkParseLoad();
      first.close();

      const reopened = DatabaseConnection.open(dbPath);
      const after = (reopened.getDb()
        .prepare("SELECT name FROM sqlite_master WHERE type = 'index' ORDER BY name")
        .all() as Array<{ name: string }>).map((r) => r.name);
      reopened.close();

      expect(after).toEqual(before);
    });

    it('skips secondary-index DDL when the schema is already healthy', () => {
      const dbPath = getDatabasePath(tempDir);
      const connection = DatabaseConnection.initialize(dbPath);
      const db = connection.getDb();
      const originalExec = db.exec.bind(db);
      let execCalls = 0;
      db.exec = (sql: string) => {
        execCalls++;
        originalExec(sql);
      };

      (connection as any).healBulkSecondaryIndexes();
      connection.close();

      expect(execCalls).toBe(0);
    });

    it('should return correct database size', () => {
      const cg = CodeGraph.initSync(tempDir);
      const stats = cg.getStats();

      // Database should have some size (at least the schema)
      expect(stats.dbSizeBytes).toBeGreaterThan(0);

      cg.close();
    });

    it('should support optimize operation', () => {
      const cg = CodeGraph.initSync(tempDir);

      // Should not throw
      expect(() => cg.optimize()).not.toThrow();

      cg.close();
    });

    it('should support clear operation', () => {
      const cg = CodeGraph.initSync(tempDir);

      // Should not throw
      expect(() => cg.clear()).not.toThrow();

      const stats = cg.getStats();
      expect(stats.nodeCount).toBe(0);

      cg.close();
    });
  });

  // recreate() backs `codegraph index`: it discards the existing DB and returns
  // a fresh, empty instance rather than DELETE-clearing in place — the path that
  // recovers a poisoned/oversized prior index without wedging (#1067).
  describe('Recreate (#1067)', () => {
    it('returns a fresh, empty, usable instance', async () => {
      const cg = CodeGraph.initSync(tempDir);
      // Give the DB some content so "empty afterwards" is meaningful.
      fs.writeFileSync(path.join(tempDir, 'a.ts'), 'export function f() { return 1; }\n');
      await cg.indexAll();
      expect(cg.getStats().nodeCount).toBeGreaterThan(0);
      cg.close();

      const fresh = await CodeGraph.recreate(tempDir);
      try {
        // Empty graph, but a working instance: re-indexing repopulates it.
        expect(fresh.getStats().nodeCount).toBe(0);
        const result = await fresh.indexAll();
        expect(result.success).toBe(true);
        expect(fresh.getStats().nodeCount).toBeGreaterThan(0);
      } finally {
        fresh.close();
      }
    });

    it('discards the old database file rather than emptying it in place', async () => {
      const cg = CodeGraph.initSync(tempDir);
      await cg.indexAll();
      cg.close();

      // Stamp a sentinel into the existing DB header. PRAGMA user_version is
      // untouched by DELETE, so an in-place clear() would preserve it — but a
      // from-scratch recreate cannot. (An inode-equality check is unreliable:
      // ext4/overlayfs recycle the inode number after unlink+recreate, so a
      // "new inode" assertion false-fails on Linux while passing on macOS.)
      const dbPath = getDatabasePath(tempDir);
      const stamp = DatabaseConnection.open(dbPath);
      stamp.getDb().pragma('user_version = 4242');
      stamp.close();

      const fresh = await CodeGraph.recreate(tempDir);
      fresh.close();

      // The file exists, and the sentinel is gone — proof the old DB was
      // discarded and rebuilt, not row-DELETE'd in place (the path that wedged
      // on a poisoned graph, #1067).
      expect(fs.existsSync(dbPath)).toBe(true);
      const check = DatabaseConnection.open(dbPath);
      const userVersion = pragmaValue(check.getDb().pragma('user_version'), 'user_version');
      check.close();
      expect(Number(userVersion)).not.toBe(4242);
    });

    it('throws a clear error when the project is not initialized', async () => {
      await expect(CodeGraph.recreate(tempDir)).rejects.toThrow(/not initialized/i);
    });
  });

  describe('removeDatabaseFiles (#1067)', () => {
    it('deletes the database and its -wal/-shm sidecars', () => {
      const cg = CodeGraph.initSync(tempDir);
      cg.close();
      const dbPath = getDatabasePath(tempDir);
      // Materialise the WAL sidecars so we can prove they're cleaned up too.
      fs.writeFileSync(dbPath + '-wal', 'x');
      fs.writeFileSync(dbPath + '-shm', 'x');
      expect(fs.existsSync(dbPath)).toBe(true);

      removeDatabaseFiles(dbPath);

      expect(fs.existsSync(dbPath)).toBe(false);
      expect(fs.existsSync(dbPath + '-wal')).toBe(false);
      expect(fs.existsSync(dbPath + '-shm')).toBe(false);
    });

    it('is a no-op (does not throw) when the files are already gone', () => {
      const dbPath = getDatabasePath(tempDir);
      expect(fs.existsSync(dbPath)).toBe(false);
      expect(() => removeDatabaseFiles(dbPath)).not.toThrow();
    });
  });

  describe('Directory Management', () => {
    it('should validate directory structure', () => {
      const cg = CodeGraph.initSync(tempDir);
      cg.close();

      const validation = validateDirectory(tempDir);
      expect(validation.valid).toBe(true);
      expect(validation.errors).toHaveLength(0);
    });

    it('should detect invalid directory', () => {
      const validation = validateDirectory(tempDir);
      expect(validation.valid).toBe(false);
      expect(validation.errors.length).toBeGreaterThan(0);
    });
  });

  describe('Uninitialize', () => {
    it('should remove .CodeGraph directory', () => {
      const cg = CodeGraph.initSync(tempDir);

      cg.uninitialize();

      expect(fs.existsSync(getCodeGraphDir(tempDir))).toBe(false);
      expect(CodeGraph.isInitialized(tempDir)).toBe(false);
    });
  });

  describe('Close/Destroy', () => {
    it('should close database but keep .CodeGraph directory', () => {
      const cg = CodeGraph.initSync(tempDir);

      cg.destroy(); // destroy is alias for close

      expect(fs.existsSync(getCodeGraphDir(tempDir))).toBe(true);
      expect(CodeGraph.isInitialized(tempDir)).toBe(true);
    });
  });

  describe('Graph Query Methods', () => {
    it('should throw "Node not found" for non-existent nodes', () => {
      const cg = CodeGraph.initSync(tempDir);

      // getContext throws for non-existent nodes
      expect(() => cg.getContext('non-existent')).toThrow(/not found/i);

      cg.close();
    });

    it('should return empty results for non-existent nodes', () => {
      const cg = CodeGraph.initSync(tempDir);

      // These methods return empty results instead of throwing
      const traverseResult = cg.traverse('non-existent');
      expect(traverseResult.nodes.size).toBe(0);

      const callGraph = cg.getCallGraph('non-existent');
      expect(callGraph.nodes.size).toBe(0);

      const typeHierarchy = cg.getTypeHierarchy('non-existent');
      expect(typeHierarchy.nodes.size).toBe(0);

      const usages = cg.findUsages('non-existent');
      expect(usages.length).toBe(0);

      cg.close();
    });

  });
});

describe('Database Connection', () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = createTempDir();
  });

  afterEach(() => {
    cleanupTempDir(tempDir);
  });

  it('should initialize new database', () => {
    const dbPath = path.join(tempDir, 'test.db');
    const db = DatabaseConnection.initialize(dbPath);

    expect(db.isOpen()).toBe(true);
    expect(fs.existsSync(dbPath)).toBe(true);

    db.close();
  });

  it('should get schema version', () => {
    const dbPath = path.join(tempDir, 'test.db');
    const db = DatabaseConnection.initialize(dbPath);

    const version = db.getSchemaVersion();
    expect(version).not.toBeNull();
    // A freshly initialized database records the current version outright
    // (schema.sql already contains every migration's end state).
    expect(version?.version).toBe(CURRENT_SCHEMA_VERSION);

    db.close();
  });

  it('should support transactions', () => {
    const dbPath = path.join(tempDir, 'test.db');
    const db = DatabaseConnection.initialize(dbPath);

    const result = db.transaction(() => {
      return 42;
    });

    expect(result).toBe(42);

    db.close();
  });

  it('should throw when opening non-existent database', () => {
    const dbPath = path.join(tempDir, 'nonexistent.db');

    expect(() => DatabaseConnection.open(dbPath)).toThrow(/not found/i);
  });
});

describe('Query Builder', () => {
  let tempDir: string;
  let cg: CodeGraph;

  beforeEach(() => {
    tempDir = createTempDir();
    cg = CodeGraph.initSync(tempDir);
  });

  afterEach(() => {
    cg.close();
    cleanupTempDir(tempDir);
  });

  it('should return null for non-existent node', () => {
    const node = cg.getNode('nonexistent');
    expect(node).toBeNull();
  });

  it('should return empty array for nodes in non-existent file', () => {
    const nodes = cg.getNodesInFile('nonexistent.ts');
    expect(nodes).toEqual([]);
  });

  it('should return empty array for edges from non-existent node', () => {
    const edges = cg.getOutgoingEdges('nonexistent');
    expect(edges).toEqual([]);
  });

  it('should return null for non-existent file', () => {
    const file = cg.getFile('nonexistent.ts');
    expect(file).toBeNull();
  });

  it('should return empty array for files when none tracked', () => {
    const files = cg.getFiles();
    expect(files).toEqual([]);
  });
});

describe('where an index lives', () => {
  let tempDir: string;
  beforeEach(() => { tempDir = createTempDir(); });
  afterEach(() => { cleanupTempDir(tempDir); });

  it("is a folder of the user's own, one for each checkout, found through a link to it too", () => {
    const [a, b] = ['one/app', 'two/app'].map((name) => path.join(tempDir, name));
    for (const dir of [a!, b!]) fs.mkdirSync(dir, { recursive: true });
    fs.symlinkSync(a!, path.join(tempDir, 'alias'), 'junction');

    CodeGraph.initSync(a!).close();
    expect(path.dirname(getCodeGraphDir(a!))).toBe(path.join(os.homedir(), '.nervura', 'indexes'));
    if (process.platform !== 'win32') expect(fs.statSync(getCodeGraphDir(a!)).mode & 0o777).toBe(0o700);
    expect(fs.readdirSync(a!)).toEqual([]);
    expect(CodeGraph.isInitialized(path.join(tempDir, 'alias'))).toBe(true);
    expect(CodeGraph.isInitialized(b!)).toBe(false);
  });

  it('is removed once its project is, and kept while the disk that held it may only be unmounted', () => {
    const [gone, unmounted, next] = ['gone', 'disk/project', 'next'].map((name) => path.join(tempDir, name));
    for (const dir of [gone!, unmounted!, next!]) fs.mkdirSync(dir, { recursive: true });
    const [goneIndex, unmountedIndex] = [gone!, unmounted!].map((dir) => {
      CodeGraph.initSync(dir).close();
      return getCodeGraphDir(dir);
    });
    fs.rmSync(gone!, { recursive: true });
    fs.rmSync(path.join(tempDir, 'disk'), { recursive: true });

    expect(CodeGraph.isInitialized(gone!)).toBe(false);
    CodeGraph.initSync(next!).close();
    expect(fs.existsSync(goneIndex!)).toBe(false);
    expect(fs.existsSync(unmountedIndex!)).toBe(true);
  });

  it.runIf(process.platform !== 'win32')('is not used once another account could have put something there', () => {
    const indexes = path.join(os.homedir(), '.nervura', 'indexes');
    CodeGraph.initSync(tempDir).close();
    const outside = path.join(tempDir, 'outside');
    fs.writeFileSync(outside, 'mine');
    fs.rmSync(path.join(getCodeGraphDir(tempDir), 'project'));
    fs.symlinkSync(outside, path.join(getCodeGraphDir(tempDir), 'project'));
    fs.chmodSync(indexes, 0o777);

    expect(CodeGraph.isInitialized(tempDir)).toBe(false);
    CodeGraph.initSync(tempDir).close();
    expect(fs.readFileSync(outside, 'utf8')).toBe('mine');
    expect(fs.statSync(indexes).mode & 0o777).toBe(0o700);
  });

  it.runIf(process.platform !== 'win32')('is not used while another account could swap the folder around it', () => {
    const own = path.join(os.homedir(), '.nervura');
    CodeGraph.initSync(tempDir).close();
    fs.chmodSync(own, 0o777);
    expect(CodeGraph.isInitialized(tempDir)).toBe(false);
    makePrivateFolder('indexes');
    expect(fs.statSync(own).mode & 0o777).toBe(0o700);
    expect(CodeGraph.isInitialized(tempDir)).toBe(true);
  });

  it.runIf(process.platform !== 'win32')('is kept when another account runs Nervura with this HOME', () => {
    CodeGraph.initSync(tempDir).close();
    const getuid = vi.spyOn(process, 'getuid').mockReturnValue(process.getuid!() + 1);
    try { expect(() => makePrivateFolder('indexes')).toThrow('another account'); } finally { getuid.mockRestore(); }
    expect(CodeGraph.isInitialized(tempDir)).toBe(true);
  });

  it('is never in the folder Nervura runs in, even with an empty HOME', () => {
    const home = process.env.HOME;
    process.env.HOME = '';
    try { expect(path.isAbsolute(nervuraHome())).toBe(true); } finally { process.env.HOME = home; }
  });

  it('is not filled from another folder a link has put in the place of the project', async () => {
    const [project, other] = ['project', 'other'].map((name) => path.join(tempDir, name));
    for (const dir of [project!, other!]) fs.mkdirSync(dir);
    fs.writeFileSync(path.join(other!, 'a.ts'), 'export function elsewhere() {}\n');
    fs.writeFileSync(path.join(project!, 'a.ts'), 'export function here() {}\n');
    const cg = await CodeGraph.init(project!, { index: true });
    const server = new ToolHandler(cg);
    expect((await server.execute('nervura_explore', { query: 'here' })).content[0]!.text).toContain('function here');
    fs.rmSync(project!, { recursive: true });
    fs.symlinkSync(other!, project!, 'junction');
    await expect(cg.sync()).rejects.toThrow('another folder');
    await expect(cg.indexAll()).rejects.toThrow('another folder');
    expect(cg.getNodesByName('elsewhere')).toEqual([]);
    const answer = await server.execute('nervura_explore', { query: 'here' });
    expect(answer.content[0]!.text).toContain('another folder');
    expect(answer.content[0]!.text).not.toContain('elsewhere');
    expect(answer.isError).toBeFalsy();

    // The other folder is still answered for by its own path, once it is indexed.
    (await CodeGraph.init(other!, { index: true })).close();
    __setLoadCodeGraphForTests(CodeGraph);
    const ask = async (projectPath: string) =>
      (await server.execute('nervura_explore', { query: 'elsewhere', projectPath })).content[0]!.text;
    const alias = path.join(tempDir, 'alias');
    fs.symlinkSync(project!, alias, 'junction');
    for (let round = 0; round < 2; round++) { // the second with the other folder open
      expect(await ask(project!)).toContain('another folder');
      expect(await ask(alias)).toContain('another folder');
      expect(await ask(fs.realpathSync(other!))).toContain('function elsewhere');
    }
    __setLoadCodeGraphForTests(null);
    await server.closeAll();
    cg.close();
  });

  it('keeps nothing of a folder a link brought in while it was being filled', async () => {
    const [project, other, aside] = ['project', 'other', 'aside'].map((name) => path.join(tempDir, name));
    for (const dir of [project!, other!]) fs.mkdirSync(dir);
    fs.writeFileSync(path.join(other!, 'a.ts'), 'export function elsewhere() {}\n');
    fs.writeFileSync(path.join(project!, 'a.ts'), 'export function here() {}\n');
    const cg = await CodeGraph.init(project!, { index: true });
    const swap = () => {
      if (fs.existsSync(aside!)) return;
      fs.renameSync(project!, aside!);
      fs.symlinkSync(other!, project!, 'junction');
    };
    const restore = () => { fs.unlinkSync(project!); fs.renameSync(aside!, project!); };

    for (const run of [() => cg.sync({ onProgress: swap }), () => cg.indexAll({ onProgress: swap })]) {
      fs.appendFileSync(path.join(project!, 'a.ts'), '// changed\n');
      await expect(run()).rejects.toThrow('another folder');
      expect(cg.getFiles()).toEqual([]);
      restore();
      await cg.sync({ paths: ['b.ts'] }); // fills the whole index, not only this file
      expect(cg.getNodesByName('here')).toHaveLength(1);
      expect(cg.getNodesByName('elsewhere')).toEqual([]);
    }

    const own = getCodeGraphDir(project!);
    CodeGraph.initSync(other!).close();
    swap();
    cg.uninitialize();
    expect(fs.existsSync(own)).toBe(false);
    expect(CodeGraph.isInitialized(other!)).toBe(true);
  });

  it('is never source, whichever version left one in the project', () => {
    for (const name of ['.nervura', '.nervura-wsl', '.codegraph']) expect(isCodeGraphDataDir(name)).toBe(true); // rebrand-keep
    for (const name of ['src', '.git', 'nervura', '.nervuraextra']) expect(isCodeGraphDataDir(name)).toBe(false);
  });
});
