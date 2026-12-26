/**
 * Project writer lock (#1740).
 *
 * At most one long-lived MCP *writer* (shared daemon OR direct-mode /
 * in-process engine that owns the FileWatcher) may serve a given project.
 * The shared daemon already multiplexes N stdio proxies onto one writer; this
 * lock closes the same-OS gap where two direct-mode `serve --mcp` processes
 * (via `CODEGRAPH_NO_DAEMON=1` or proxy→in-process fallback) each start a
 * watcher, contend on `codegraph.lock`, and degrade auto-sync.
 *
 * Deliberately separate from `daemon.pid`: proxies probe the daemon socket
 * and may clear a live pid that has no socket. A direct-mode holder must not
 * look like a daemon. `writer.pid` is only about "who owns live auto-sync".
 */

import * as fs from 'fs';
import * as path from 'path';
import { getCodeGraphDir } from '../directory';
import { writeOwnTempFileSync } from '../file-limits';
/** Signal-0 liveness (EPERM ⇒ alive). Local copy to avoid a daemon↔writer cycle. */
function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err: unknown) {
    const e = err as NodeJS.ErrnoException;
    if (e.code === 'EPERM') return true;
    return false;
  }
}


/** Absolute path to the writer pid lockfile for `projectRoot`. */
export function getWriterPidPath(projectRoot: string, lockName: 'writer.pid' | 'rebuild.pid' = 'writer.pid'): string {
  let root = projectRoot;
  try { root = fs.realpathSync(projectRoot); } catch { /* keep lexical */ }
  return path.join(getCodeGraphDir(root), lockName);
}

/**
 * The locks this process took, by the root they were taken for. A link can
 * take the place of that folder, and its path then gives another project's lock.
 */
const heldLocks = new Map<string, string>();

function heldKey(projectRoot: string, lockName: string): string {
  return `${lockName}:${projectRoot}`;
}

/** Structured contents of the writer pidfile. */
export interface WriterLockInfo {
  pid: number;
  /** `direct` | `daemon` | `fallback` — for actionable error text only. */
  mode: string;
  startedAt: number;
  /** False until the MCP owner has finished its initial catch-up. */
  ready?: boolean;
}

export type WriterAcquireResult =
  | { kind: 'acquired'; pidPath: string; info: WriterLockInfo }
  | { kind: 'taken'; existing: WriterLockInfo | null; pidPath: string };

function encode(info: WriterLockInfo): string {
  return JSON.stringify(info) + '\n';
}

export function decodeWriterLockInfo(raw: string): WriterLockInfo | null {
  try {
    const parsed = JSON.parse(raw.trim()) as Partial<WriterLockInfo>;
    if (typeof parsed.pid !== 'number' || typeof parsed.mode !== 'string') return null;
    return {
      pid: parsed.pid,
      mode: parsed.mode,
      startedAt: typeof parsed.startedAt === 'number' ? parsed.startedAt : 0,
      ...(typeof parsed.ready === 'boolean' ? { ready: parsed.ready } : {}),
    };
  } catch {
    return null;
  }
}

/**
 * Atomically create `writer.pid` (link-into-place, O_EXCL fallback). If held
 * by a dead PID, clear and retry once. Does not steal from a live holder.
 */
export function tryAcquireWriterLock(
  projectRoot: string,
  mode: string,
  lockName: 'writer.pid' | 'rebuild.pid' = 'writer.pid',
): WriterAcquireResult {
  const held = heldLocks.get(heldKey(projectRoot, lockName));
  if (held && held !== getWriterPidPath(projectRoot, lockName)) return { kind: 'taken', existing: null, pidPath: held };
  const result = acquire(projectRoot, mode, lockName);
  if (result.kind === 'acquired') heldLocks.set(heldKey(projectRoot, lockName), result.pidPath);
  return result;
}

function acquire(projectRoot: string, mode: string, lockName: 'writer.pid' | 'rebuild.pid'): WriterAcquireResult {
  const pidPath = getWriterPidPath(projectRoot, lockName);

  const info: WriterLockInfo = {
    pid: process.pid,
    mode,
    startedAt: Date.now(),
    ready: false,
  };

  const attempt = (): WriterAcquireResult => {
    const tmp = `${pidPath}.${process.pid}.tmp`;
    let acquired = false;
    try {
      writeOwnTempFileSync(tmp, encode(info), 0o600);
      try {
        fs.linkSync(tmp, pidPath);
        acquired = true;
      } catch (err: unknown) {
        if ((err as NodeJS.ErrnoException).code === 'EEXIST') {
          // taken
        } else {
          // No hard links — O_EXCL create.
          try {
            const fd = fs.openSync(pidPath, 'wx', 0o600);
            try {
              fs.writeSync(fd, encode(info));
              acquired = true;
            } finally {
              fs.closeSync(fd);
            }
          } catch (e2: unknown) {
            if ((e2 as NodeJS.ErrnoException).code !== 'EEXIST') throw e2;
          }
        }
      }
    } finally {
      try { fs.unlinkSync(tmp); } catch { /* ignore */ }
    }

    if (acquired) return { kind: 'acquired', pidPath, info };

    let existing: WriterLockInfo | null = null;
    try {
      existing = decodeWriterLockInfo(fs.readFileSync(pidPath, 'utf8'));
    } catch { /* unreadable */ }
    return { kind: 'taken', existing, pidPath };
  };

  let result = attempt();
  if (result.kind === 'taken' && result.existing && result.existing.pid === process.pid) {
    // Same process already holds it (daemon acquired before engine watch).
    return { kind: 'acquired', pidPath: result.pidPath, info: result.existing };
  }
  if (result.kind === 'taken') {
    const existing = result.existing;
    if (!existing || existing.pid <= 0 || !isProcessAlive(existing.pid)) {
      // Stale — clear (pid-verified) and retry once.
      try {
        const raw = fs.readFileSync(pidPath, 'utf8');
        const cur = decodeWriterLockInfo(raw);
        if (!cur || cur.pid === existing?.pid) {
          if (!cur || cur.pid <= 0 || !isProcessAlive(cur.pid)) {
            fs.unlinkSync(pidPath);
          }
        }
      } catch { /* ENOENT ok */ }
      result = attempt();
    }
  }
  return result;
}

/** Publish catch-up readiness without exposing a partially-written pidfile. */
export function markWriterReady(projectRoot: string): void {
  const pidPath = getWriterPidPath(projectRoot);
  if (pidPath !== heldLocks.get(heldKey(projectRoot, 'writer.pid'))) return;
  const info = readWriterLock(projectRoot);
  if (!info || info.pid !== process.pid) return;
  const tmp = `${pidPath}.${process.pid}.ready.tmp`;
  try {
    writeOwnTempFileSync(tmp, encode({ ...info, ready: true }), 0o600);
    fs.renameSync(tmp, pidPath);
  } finally {
    try { fs.unlinkSync(tmp); } catch { /* best-effort */ }
  }
}

/** Waits between retries of a writer-record swap refused by Windows (another process has the file open). */
const SWAP_RETRY_DELAYS_MS = [25, 50, 100, 200];

/**
 * Replace the writer record of `fromPid` with `next`, and only that record, so
 * the slot passes between two processes without ever falling free (#2335). A
 * stopped daemon's sessions serve themselves in-process the moment it goes, and
 * one that found the slot free or stale would claim it as their own writer.
 * Compare and rename are separate steps, so callers check the result: whether
 * the record was replaced. Never throws.
 */
export function swapWriterLock(projectRoot: string, fromPid: number, next: WriterLockInfo): boolean {
  const pidPath = getWriterPidPath(projectRoot);
  const tmp = `${pidPath}.${process.pid}.swap.tmp`;
  try {
    if (readWriterLock(projectRoot)?.pid !== fromPid) return false;
    writeOwnTempFileSync(tmp, encode(next), 0o600);
    for (let attempt = 0; ; attempt++) {
      try {
        fs.renameSync(tmp, pidPath);
        if (next.pid === process.pid) heldLocks.set(heldKey(projectRoot, 'writer.pid'), pidPath);
        else heldLocks.delete(heldKey(projectRoot, 'writer.pid'));
        return true;
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code;
        const delay = SWAP_RETRY_DELAYS_MS[attempt];
        if (process.platform !== 'win32' || !['EPERM', 'EACCES', 'EBUSY'].includes(code ?? '') || delay === undefined) {
          return false;
        }
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, delay);
        if (readWriterLock(projectRoot)?.pid !== fromPid) return false;
      }
    }
  } catch {
    return false;
  } finally {
    try { fs.unlinkSync(tmp); } catch { /* renamed, or never written */ }
  }
}

/** Release if we still own the lock (pid match). */
export function releaseWriterLock(projectRoot: string, lockName: 'writer.pid' | 'rebuild.pid' = 'writer.pid'): void {
  const key = heldKey(projectRoot, lockName);
  const pidPath = heldLocks.get(key) ?? getWriterPidPath(projectRoot, lockName);
  heldLocks.delete(key);
  try {
    if (!fs.existsSync(pidPath)) return;
    const info = decodeWriterLockInfo(fs.readFileSync(pidPath, 'utf8'));
    if (info && info.pid === process.pid) {
      fs.unlinkSync(pidPath);
    }
  } catch { /* best-effort */ }
}

/** Read current lock without acquiring. */
export function readWriterLock(projectRoot: string, lockName: 'writer.pid' | 'rebuild.pid' = 'writer.pid'): WriterLockInfo | null {
  const pidPath = getWriterPidPath(projectRoot, lockName);
  try {
    return decodeWriterLockInfo(fs.readFileSync(pidPath, 'utf8'));
  } catch {
    return null;
  }
}

/**
 * Actionable message when another live process owns the writer lock (#1740).
 */
export function writerLockHeldMessage(
  existing: WriterLockInfo | null,
  pidPath: string,
): string {
  const who = existing && existing.pid > 0
    ? `PID ${existing.pid} (${existing.mode || 'unknown'} mode)`
    : 'another process';
  return (
    'Nervura writer lock held by ' + who + '. ' +
    'Only one live MCP writer may serve a project (auto-sync / index). ' +
    'Stop the other server (if it is the shared daemon, pick it in `nervura daemon` to stop it; otherwise end the other MCP session), ' +
    'or unset CODEGRAPH_NO_DAEMON so additional clients proxy to the shared daemon. ' +
    'If this is stale, delete ' + pidPath
  );
}

/** Rebuild intent is separate from writer ownership: acquire BEFORE stopping
 * the daemon, so its disconnected proxies cannot reopen SQLite in the gap. */
/**
 * An index rebuild (`codegraph index`) owns the database. Expected and brief,
 * so the MCP layer answers it as guidance, never as a tool error (#1325).
 */
export class RebuildInProgressError extends Error {
  constructor() {
    super('Nervura index rebuild is in progress; retry when it finishes.');
    this.name = 'RebuildInProgressError';
  }
}

export function assertNoRebuild(root: string): void {
  if (isRebuildInProgress(root)) throw new RebuildInProgressError();
}

/** Whether another live process holds the project's rebuild lock (`codegraph index`). */
export function isRebuildInProgress(root: string): boolean {
  const lock = readWriterLock(root, 'rebuild.pid');
  return !!lock && lock.pid !== process.pid && isProcessAlive(lock.pid);
}

/**
 * Hold `rebuild.pid` and `writer.pid` around a full build (`init` or `index`).
 * Acquires `rebuild.pid` first (so `beforeWriterLock` can stop a daemon before
 * taking `writer.pid` without disconnected proxies reopening SQLite in the gap)
 * and releases both in reverse order on success or failure.
 */
export async function withBuildLocks<T>(
  projectRoot: string,
  mode: string,
  fn: () => Promise<T>,
  options: {
    rebuildTakenMessage: string;
    beforeWriterLock?: () => Promise<void>;
  },
): Promise<T> {
  const rebuild = tryAcquireWriterLock(projectRoot, mode, 'rebuild.pid');
  if (rebuild.kind === 'taken') throw new Error(options.rebuildTakenMessage);
  try {
    await options.beforeWriterLock?.();
    const writer = tryAcquireWriterLock(projectRoot, mode);
    if (writer.kind === 'taken') throw new Error(writerLockHeldMessage(writer.existing, writer.pidPath));
    try {
      return await fn();
    } finally {
      releaseWriterLock(projectRoot);
    }
  } finally {
    releaseWriterLock(projectRoot, 'rebuild.pid');
  }
}
