/**
 * The names of the files that hold code another file calls, one a line, beside
 * the index. The plugin's launcher reads it to decide, without starting this
 * program, whether a file an agent opened or edited can lead to a note
 * (`mcp/impact-hook.ts`).
 *
 * A name too many costs one start of the program for nothing; a missing one
 * hides a note. So a sync only adds, and a full index writes the list anew.
 */
import * as fs from 'fs';
import * as path from 'path';
import { randomBytes } from 'crypto';
import { getCodeGraphDir } from './directory';
import type { QueryBuilder } from './db/queries';

export const CALLED_FILES = 'called-files';

const namesOf = (files: readonly string[]): string[] => files.map((file) => path.posix.basename(file)).filter((name) => name !== '' && !/[\r\n]/.test(name));

function write(dir: string, names: ReadonlySet<string>): void {
  const file = path.join(dir, CALLED_FILES);
  const draft = `${file}.${randomBytes(6).toString('hex')}.tmp`;
  try {
    fs.writeFileSync(draft, [...names].sort().map((name) => `${name}\n`).join(''), { mode: 0o600, flag: 'wx' });
    fs.renameSync(draft, file);
  } catch (err) {
    fs.rmSync(draft, { force: true });
    throw err;
  }
}

/** Bring the list up to date: all of it, or with what the files a sync `changed` add to it. Never fails an index. */
export function updateCalledFiles(projectRoot: string, queries: QueryBuilder, changed?: readonly string[]): void {
  try {
    const dir = getCodeGraphDir(projectRoot);
    const known = changed && fs.lstatSync(path.join(dir, CALLED_FILES), { throwIfNoEntry: false })?.isFile()
      ? new Set(fs.readFileSync(path.join(dir, CALLED_FILES), 'utf8').split('\n').filter(Boolean)) : null;
    if (!known) return write(dir, new Set(namesOf(queries.getFilesCalledFromOthers())));
    const touched = new Set(changed!.flatMap((file) => [file, ...queries.getDependencyFilePaths(file)]));
    const added = namesOf(queries.getFilesCalledFromOthers([...touched])).filter((name) => !known.has(name));
    if (added.length > 0) write(dir, new Set([...known, ...added]));
  } catch { /* the hook goes without */ }
}
