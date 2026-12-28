/**
 * What `nervura grep-hook` remembers of a session's edits, to compare a change
 * made in several steps with what was there before the first, and to say each
 * thing once.
 *
 * One file a session under `~/.nervura/edits/`: paths, function names and their
 * inputs as names and types. No line of code. Removed after seven days.
 */
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { ensurePrivateDir, isPrivateFolder, nervuraHome } from './directory';
import { readPrivateFileSync } from './file-limits';
import type { Inputs } from './graph/inputs';
import { FileLock } from './utils';

const KEEP_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_RECORD_BYTES = 1_000_000;

/** A function as it was before the session's first change to it. */
export interface Before {
  name: string;
  /** One entry for each form of an overloaded function; null where its inputs could not be read. */
  forms: Array<Inputs | null>;
  /** The change last spoken of, so that it is spoken of once. */
  said?: string;
  /** The files that called it when it was first missing: the index forgets them. */
  callers?: string[];
}

/** By file (absolute path), then by qualified name. */
export type EditRecord = Record<string, Record<string, Before>>;

const folder = () => path.join(nervuraHome(), 'edits');

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const isRecordOf = (value: unknown): value is EditRecord => isObject(value) && Object.values(value).every((file) => isObject(file)
  && Object.values(file).every((before) => isObject(before) && typeof before.name === 'string' && Array.isArray(before.forms)));

/**
 * Change the record of a session with `use`, alone: two edits can end at once.
 * Without a session, or a folder only this user can write to, `use` gets an
 * empty record that is not kept.
 */
export function withEditRecord<T>(session: unknown, use: (record: EditRecord) => T): T {
  const blank = Object.create(null) as EditRecord;
  if (typeof session !== 'string' || session === '') return use(blank);
  const file = path.join(folder(), `${crypto.createHash('sha256').update(session).digest('hex').slice(0, 32)}.json`);
  if (!isPrivateFolder('edits') && !ensurePrivateDir('edits')) return use(blank);
  const lock = new FileLock(`${file}.lock`);
  const until = Date.now() + 1000;
  for (;;) {
    try {
      lock.acquire();
      break;
    } catch (err) {
      if (Date.now() > until) throw err;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
    }
  }
  try {
    let record = blank;
    let held = '';
    try {
      held = readPrivateFileSync(file) ?? '';
      const parsed: unknown = held ? JSON.parse(held) : null;
      if (isRecordOf(parsed)) record = Object.assign(blank, parsed);
    } catch { /* none yet, or not ours */ }
    const result = use(record);
    for (const name of Object.keys(record)) if (Object.keys(record[name]!).length === 0) delete record[name];
    const text = JSON.stringify(record);
    if (Object.keys(record).length === 0) fs.rmSync(file, { force: true });
    else if (text !== held && text.length <= MAX_RECORD_BYTES) {
      const draft = `${file}.${crypto.randomBytes(6).toString('hex')}.tmp`;
      fs.writeFileSync(draft, text, { mode: 0o600, flag: 'wx' });
      fs.renameSync(draft, file);
      removeOld();
    }
    return result;
  } finally {
    lock.release();
  }
}

/** Whether some session has a record at all. */
export const hasEditRecords = (): boolean => isPrivateFolder('edits');

function removeOld(): void {
  for (const name of fs.readdirSync(folder())) {
    const file = path.join(folder(), name);
    const stat = fs.lstatSync(file, { throwIfNoEntry: false });
    if (stat && Date.now() - stat.mtimeMs > KEEP_MS) fs.rmSync(file, { force: true });
  }
}
