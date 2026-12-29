import * as fs from 'fs';
import * as fsp from 'fs/promises';
import * as path from 'path';

/**
 * Largest source file CodeGraph will parse or read during resolution. Generated
 * bundles, minified sources, and dependency archives above this limit provide no
 * useful symbols.
 *
 * It was 1 MB, on the reasoning that 1 MB covers essentially all hand-written
 * source. It does not: this repository's own src/resolution/name-matcher.ts is
 * 1.9 MB and 37,000 lines, and at 1 MB the graph held none of it. At 4 MB that
 * file is indexed and the generated parsers beside it (7 to 35 MB) still are
 * not. Files between the two, such as a 1.7 MB generated protobuf file, are now
 * indexed as well.
 */
export const MAX_SOURCE_FILE_SIZE_BYTES = 4 * 1024 * 1024;

/**
 * What stands in for the content of a file over MAX_SOURCE_FILE_SIZE_BYTES. Such a file is
 * never parsed, so its bytes are never needed — reading them only to hash and
 * discard cost multi-GB RSS spikes on committed video/blob fixtures and could
 * fail outright with `Invalid string length` (#1910). The stamp is a function
 * of size alone: change detection compares it to the stored hash, so a
 * same-size rewrite of an oversize file is not a change (nothing about it is
 * indexed), while crossing the limit in either direction is.
 */
export function oversizeStamp(size: number): string {
  return `nervura:oversize:${size}`;
}

/**
 * The text whose hash the index stores for a file of `size` bytes: its content
 * within the limit, the size stamp over it. Anything that checks a file on disk
 * against its stored `contentHash` has to hash this, or every unchanged file
 * over the limit reads as drifted. `content` is only read within the limit.
 */
export function indexedHashInput(size: number, content: () => string): string {
  return size > MAX_SOURCE_FILE_SIZE_BYTES ? oversizeStamp(size) : content();
}

/**
 * A source file's text, or null for what extraction wouldn't take: anything but
 * a regular file, or a file over the limit, which decoding could multiply into
 * gigabytes of heap. Checked on the open file: looking the path up twice is a
 * quarter of the read. O_NONBLOCK keeps a FIFO with no writer from parking the
 * open itself. Throws what a failed open or read throws.
 */
export function readSourceText(file: string, encoding: BufferEncoding = 'utf-8'): string | null {
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK ?? 0));
  try {
    const stats = fs.fstatSync(fd);
    if (!stats.isFile() || stats.size > MAX_SOURCE_FILE_SIZE_BYTES) return null;
    return fs.readFileSync(fd, encoding);
  } finally {
    fs.closeSync(fd);
  }
}

/** What a name that isn't a regular file throws: to every caller, a file that can't be read. */
function notRegularFile(file: string): NodeJS.ErrnoException {
  return Object.assign(new Error(`ENOTSUP: not a regular file, open '${file}'`), { code: 'ENOTSUP', syscall: 'open', path: file });
}

/**
 * `fs.readFileSync` for a file found by its name: a manifest, an ignore file,
 * a project file. Only a regular file is read, and a link to one is one.
 * Anything else under the name throws as an unreadable file does, so each
 * caller does with it what it already does with that. A FIFO with no writer
 * parks `readFileSync` until one arrives, and `init` and `sync` with it
 * (#3308); a device can answer without end. Checked on the open file, as
 * readSourceText does, with O_NONBLOCK keeping the open itself from waiting.
 * No size limit, unlike readSourceText: a compile database runs to megabytes.
 */
export function readRegularFileSync(file: string): Buffer;
export function readRegularFileSync(file: string, encoding: BufferEncoding): string;
export function readRegularFileSync(file: string, encoding?: BufferEncoding): string | Buffer {
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK ?? 0));
  try {
    if (!fs.fstatSync(fd).isFile()) throw notRegularFile(file);
    return encoding ? fs.readFileSync(fd, encoding) : fs.readFileSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * Read a private regular file owned by this user and not group/world writable,
 * without following a trailing symlink (`O_NOFOLLOW`) or blocking on a FIFO
 * (`O_NONBLOCK`). Throws `ENOENT` when absent so callers can treat missing files
 * as empty; returns `null` for symlinks, non-regular files, foreign owners, or
 * group/world-writable files.
 */
export function readPrivateFileSync(file: string): string | null {
  let fd: number;
  try {
    fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK ?? 0) | (fs.constants.O_NOFOLLOW ?? 0));
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ELOOP' || code === 'ENOTSUP') return null;
    throw err;
  }
  try {
    const stats = fs.fstatSync(fd);
    if (!stats.isFile()) return null;
    if (process.platform !== 'win32' && (stats.uid !== process.getuid?.() || (stats.mode & 0o022) !== 0)) return null;
    return fs.readFileSync(fd, 'utf-8');
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * `fs.writeFileSync` for the same kind of name: it replaces a regular file's
 * text, or creates the file. Opening a FIFO to write waits for a reader as
 * opening it to read waits for a writer, so a reader that writes its file back
 * (`codegraph.json`, `.codegraph/.gitignore`) hangs there instead. With
 * O_NONBLOCK that open fails at once when nothing reads the FIFO; when
 * something does, the check on the open file stops the write. Either way this
 * throws, having written nothing, and nothing is emptied before it is known
 * to be a regular file.
 */
export function writeRegularFileSync(file: string, text: string): void {
  const fd = fs.openSync(file, fs.constants.O_WRONLY | fs.constants.O_CREAT | (fs.constants.O_NONBLOCK ?? 0), 0o666);
  try {
    if (!fs.fstatSync(fd).isFile()) throw notRegularFile(file);
    fs.ftruncateSync(fd, 0);
    fs.writeFileSync(fd, text, 'utf-8');
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * The longest run of name characters a pattern is given as written. No name,
 * path, number or chain of members is this long; a longer one is data: an
 * embedded asset, a key, a table of hex.
 */
export const LONGEST_NAME_RUN = 1024;

/** What a longer run reads as: no part of a name, no blank, no bracket and no quote. */
const RUN_FILL = '\u0001';

/** Whether a character code is a name's, or what joins names into one run: `A-Z a-z 0-9 _ $ . : / + = -`. */
const IN_NAME_RUN = (() => {
  const set = new Uint8Array(128);
  for (const c of 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_$.:/+=-') set[c.charCodeAt(0)] = 1;
  return set;
})();

/**
 * `text` with every run of name characters longer than LONGEST_NAME_RUN
 * blanked, at the same length: what the patterns that read a file for names
 * are given. Such a pattern starts a name at each character of a run and
 * reads to the run's end, so its time grows with the square of the run: one
 * 30 KB string of hex cost a second, and a megabyte of it eighteen minutes.
 * Returns `text` itself when it has no such run.
 */
export function withoutLongRuns(text: string): string {
  let parts: string[] | null = null;
  let copied = 0;
  // Probe the end of each possible oversized run. A separator rules
  // out every start through that position, so ordinary text takes few probes.
  for (let start = 0; start + LONGEST_NAME_RUN < text.length;) {
    let end = start + LONGEST_NAME_RUN;
    let probe = end;
    while (probe >= start && IN_NAME_RUN[text.charCodeAt(probe)] === 1) probe--;
    if (probe >= start) {
      start = probe + 1;
      continue;
    }
    while (++end < text.length && IN_NAME_RUN[text.charCodeAt(end)] === 1) { /* finish the run */ }
    (parts ??= []).push(text.slice(copied, start), RUN_FILL.repeat(end - start));
    copied = end;
    start = end + 1;
  }
  if (!parts) return text;
  parts.push(text.slice(copied));
  return parts.join('');
}

/** A source file's stats, and its bytes when they are within the limit (null = oversize). */
export interface BoundedSource {
  stats: fs.Stats;
  bytes: Buffer | null;
}

const READ_CHUNK_BYTES = 64 * 1024;

function assertRegularFile(stats: fs.Stats): void {
  if (!stats.isFile()) throw new Error('Source path is not a regular file');
}

/**
 * Read a source file without ever holding more than the limit plus one byte.
 * A stat before the read is not enough: the file can grow between the stat
 * and the read (a log, a download, a build output being written), so the
 * descriptor is re-checked after opening and the read itself stops one byte
 * past the limit. Returns `bytes: null` for an oversize file.
 */
export async function readBoundedSource(file: string): Promise<BoundedSource> {
  const initial = await fsp.stat(file);
  assertRegularFile(initial);
  if (initial.size > MAX_SOURCE_FILE_SIZE_BYTES) return { stats: initial, bytes: null };
  const handle = await fsp.open(file, 'r');
  try {
    let stats = await handle.stat();
    assertRegularFile(stats);
    if (stats.size > MAX_SOURCE_FILE_SIZE_BYTES) return { stats, bytes: null };
    const chunks: Buffer[] = [];
    let size = 0;
    while (size <= MAX_SOURCE_FILE_SIZE_BYTES) {
      // Most files fit the first read. Keep growth bounded even on a short read.
      const chunk = Buffer.allocUnsafe(Math.min(READ_CHUNK_BYTES, size ? MAX_SOURCE_FILE_SIZE_BYTES + 1 - size : stats.size + 1));
      const { bytesRead } = await handle.read(chunk, 0, chunk.length, size);
      if (!bytesRead) break;
      chunks.push(chunk.subarray(0, bytesRead));
      size += bytesRead;
      if (size === stats.size) {
        const after = await handle.stat();
        if (after.size === size) return { stats: after, bytes: chunks.length === 1 ? chunks[0]! : Buffer.concat(chunks, size) };
      }
    }
    stats = await handle.stat();
    if (size > MAX_SOURCE_FILE_SIZE_BYTES || stats.size > MAX_SOURCE_FILE_SIZE_BYTES) {
      stats.size = Math.max(size, stats.size);
      return { stats, bytes: null };
    }
    return { stats, bytes: chunks.length === 1 ? chunks[0]! : Buffer.concat(chunks, size) };
  } finally {
    await handle.close();
  }
}

/** Synchronous {@link readBoundedSource}. */
export function readBoundedSourceSync(file: string): BoundedSource {
  const initial = fs.statSync(file);
  assertRegularFile(initial);
  if (initial.size > MAX_SOURCE_FILE_SIZE_BYTES) return { stats: initial, bytes: null };
  const fd = fs.openSync(file, 'r');
  try {
    let stats = fs.fstatSync(fd);
    assertRegularFile(stats);
    if (stats.size > MAX_SOURCE_FILE_SIZE_BYTES) return { stats, bytes: null };
    const chunks: Buffer[] = [];
    let size = 0;
    while (size <= MAX_SOURCE_FILE_SIZE_BYTES) {
      // Most files fit the first read. Keep growth bounded even on a short read.
      const chunk = Buffer.allocUnsafe(Math.min(READ_CHUNK_BYTES, size ? MAX_SOURCE_FILE_SIZE_BYTES + 1 - size : stats.size + 1));
      const bytesRead = fs.readSync(fd, chunk, 0, chunk.length, size);
      if (!bytesRead) break;
      chunks.push(chunk.subarray(0, bytesRead));
      size += bytesRead;
      if (size === stats.size) {
        const after = fs.fstatSync(fd);
        if (after.size === size) return { stats: after, bytes: chunks.length === 1 ? chunks[0]! : Buffer.concat(chunks, size) };
      }
    }
    stats = fs.fstatSync(fd);
    if (size > MAX_SOURCE_FILE_SIZE_BYTES || stats.size > MAX_SOURCE_FILE_SIZE_BYTES) {
      stats.size = Math.max(size, stats.size);
      return { stats, bytes: null };
    }
    return { stats, bytes: chunks.length === 1 ? chunks[0]! : Buffer.concat(chunks, size) };
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * Write a temporary file of our own. Its name can be guessed, so whatever holds
 * it is removed first: a link there would send the text somewhere else.
 */
export function writeOwnTempFileSync(file: string, text: string, mode?: number): void {
  fs.rmSync(file, { force: true });
  fs.writeFileSync(file, text, { flag: 'wx', mode });
}

/**
 * Read up to the last `maxBytes` of an absolute regular file as UTF-8, without
 * blocking on FIFOs or non-regular paths. Never throws.
 */
export function readFileTail(file: string, maxBytes: number): { text: string; truncated: boolean } {
  if (!path.isAbsolute(file) || maxBytes <= 0) return { text: '', truncated: false };
  let fd: number | undefined;
  try {
    fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK ?? 0));
    const stat = fs.fstatSync(fd);
    if (!stat.isFile()) return { text: '', truncated: false };
    const size = Math.min(stat.size, maxBytes);
    const buf = Buffer.alloc(size);
    const bytesRead = fs.readSync(fd, buf, 0, size, stat.size - size);
    return { text: buf.subarray(0, bytesRead).toString('utf8'), truncated: stat.size > maxBytes };
  } catch {
    return { text: '', truncated: false };
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}
