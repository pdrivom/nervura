/**
 * A rollback journal can name a second file, which older SQLite versions delete
 * when they open the database. A repository can carry such a journal, or a link
 * where a file of the index belongs, and can bring either while a server runs.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { DatabaseSync } from 'node:sqlite';
import { threadId } from 'worker_threads';
import CodeGraph from '../src/index';
import { getCodeGraphDir, isInitialized } from '../src/directory';
import { FileLock } from '../src/utils';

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

/** One that also names a second file. */
function planted(): Buffer {
  const name = Buffer.from('/somewhere/precious.txt');
  const end = Buffer.alloc(8);
  end.writeUInt32BE(name.length, 0);
  end.writeUInt32BE(name.reduce((sum, byte) => sum + byte, 0), 4);
  return Buffer.concat([interruptedChange(), Buffer.alloc(4), name, end, Buffer.from('d9d505f920a163d7', 'hex')]);
}

/** What a checkout does to a file: a new one takes the name. */
function replaceDatabase(put: (to: string) => void): void {
  put(`${database}.new`);
  fs.renameSync(`${database}.new`, database);
}

it('is refused when it names another file', async () => {
  fs.writeFileSync(`${database}-journal`, planted());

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

describe('while a server has the project open', () => {
  let outside: string;
  let before: Buffer;
  beforeEach(() => {
    outside = `${project}.outside.db`;
    fs.copyFileSync(database, outside);
    before = fs.readFileSync(outside);
  });
  afterEach(() => fs.rmSync(outside, { force: true }));

  it.each(['journal', 'link'])('a replaced database with a planted %s is not opened', async (what) => {
    if (what === 'link' && process.platform === 'win32') return;
    const journal = planted();
    const cg = CodeGraph.openSync(project);
    try {
      if (what === 'link') {
        replaceDatabase((to) => fs.symlinkSync(outside, to));
      } else {
        replaceDatabase((to) => fs.copyFileSync(outside, to));
        fs.writeFileSync(`${database}-journal`, journal);
      }
      expect(() => cg.reopenIfReplaced()).toThrow('not opened');
      fs.writeFileSync(path.join(project, 'b.ts'), 'export function second() {}\n');
      await expect(cg.sync()).rejects.toThrow('not opened');
      expect(cg.getNodesByName('first')).toHaveLength(1);
      expect(fs.readFileSync(outside).equals(before)).toBe(true);
      if (what === 'journal') expect(fs.readFileSync(`${database}-journal`).equals(journal)).toBe(true);
    } finally {
      cg.close();
    }
  });
});

it.runIf(process.platform !== 'win32')('a lock is not written through a link at its temporary name', () => {
  const elsewhere = path.join(project, 'elsewhere.txt');
  fs.writeFileSync(elsewhere, 'kept');
  const lock = path.join(project, 'x.lock');
  fs.symlinkSync(elsewhere, `${lock}.${process.pid}.${threadId}.tmp`);
  const held = new FileLock(lock);
  held.acquire();
  held.release();
  expect(fs.readFileSync(elsewhere, 'utf8')).toBe('kept');
});
