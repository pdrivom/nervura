/**
 * A rollback journal can name a second file, which older SQLite versions delete
 * when they open the database. A repository can carry such a journal.
 */
import { afterEach, beforeEach, expect, it } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { DatabaseSync } from 'node:sqlite';
import CodeGraph from '../src/index';
import { getCodeGraphDir, isInitialized } from '../src/directory';

let project: string;
let database: string;

beforeEach(async () => {
  project = fs.mkdtempSync(path.join(os.tmpdir(), 'nervura-journal-'));
  fs.writeFileSync(path.join(project, 'a.ts'), 'export function first() {}\n');
  (await CodeGraph.init(project, { index: true })).close();
  database = path.join(getCodeGraphDir(project), 'codegraph.db');
});
afterEach(() => fs.rmSync(project, { recursive: true, force: true }));

/** The journal SQLite itself writes for an interrupted change. */
function interruptedChange(): Buffer {
  const db = new DatabaseSync(database);
  try {
    db.exec("PRAGMA journal_mode = DELETE; BEGIN; INSERT INTO project_metadata (key, value, updated_at) VALUES ('x', 'y', 0)");
    const journal = fs.readFileSync(`${database}-journal`);
    db.exec('ROLLBACK');
    return journal;
  } finally {
    db.close();
  }
}

it('is refused when it names another file', async () => {
  const name = Buffer.from('/somewhere/precious.txt');
  const end = Buffer.alloc(8);
  end.writeUInt32BE(name.length, 0);
  end.writeUInt32BE(name.reduce((sum, byte) => sum + byte, 0), 4);
  fs.writeFileSync(`${database}-journal`, Buffer.concat([interruptedChange(), Buffer.alloc(4), name, end, Buffer.from('d9d505f920a163d7', 'hex')]));

  expect(isInitialized(project)).toBe(false);
  expect(() => CodeGraph.openSync(project)).toThrow();
  await expect(CodeGraph.init(project)).rejects.toThrow('names another file to delete');
  expect(fs.existsSync(`${database}-journal`)).toBe(true);
});

it('is accepted when an interrupted change left it', () => {
  fs.writeFileSync(`${database}-journal`, interruptedChange());
  const cg = CodeGraph.openSync(project);
  try {
    expect(cg.getNodesByName('first')).toHaveLength(1);
  } finally {
    cg.close();
  }
});
