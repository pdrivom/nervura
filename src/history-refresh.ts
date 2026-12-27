/**
 * What a Stop leaves behind so that the turn it could not import is imported later, and what
 * `nervura history auto status` says about it. One private folder for each repository, beside its
 * history database, and there only while automatic recall is on. It holds which transcript is
 * waiting, since when and why, and never a message. A host can put the session and the working
 * directory in a transcript's path, so the path is as private as the history itself.
 */
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { shortHash } from './sessions';

export type StopAgent = 'codex' | 'claude';
/** Why a turn is not in the index, or how it got there. */
export type RefreshResult =
  | 'imported' | 'unchanged' | 'no-matching-dialogue'
  | 'source-missing' | 'unsupported-location' | 'unsafe-input'
  | 'lock-contention' | 'database-busy' | 'time-limit' | 'late-write' | 'interrupted' | 'failed' | 'expired';
export interface Pending {
  agent: StopAgent;
  /** The transcript, relative to the home folder. */
  source: string;
  since: string;
  /** Imports that began and did not finish. Waiting for a lock is not one. */
  attempts: number;
  reason: RefreshResult;
  /** The transcript as it was when its last message was missing. */
  stamp?: string;
}
interface AgentState { lastStop: string | null; lastRefresh: string | null; lastResult: RefreshResult | null; lastResultAt: string | null }

const MAX_PENDING = 32;
const MAX_ATTEMPTS = 5;
const MAX_AGE_MS = 7 * 86_400_000;
/** A message that was not written within this long will not be: the host counts it differently. */
const MAX_LATE_MS = 3_600_000;
const AGENTS: readonly StopAgent[] = ['codex', 'claude'];

export const refreshFolder = (database: string): string => database.replace(/\.sqlite$/, '') + '.refresh';

export function hasRefreshFolder(database: string): boolean {
  return fs.lstatSync(refreshFolder(database), { throwIfNoEntry: false })?.isDirectory() ?? false;
}
/** Never makes the folder around it, which only an index of the user's makes. */
export function makeRefreshFolder(database: string): void {
  try {
    fs.mkdirSync(refreshFolder(database), { mode: 0o700 });
  } catch (err) {
    if (!hasRefreshFolder(database)) throw err;
  }
}
export function removeRefreshFolder(database: string): void {
  fs.rmSync(refreshFolder(database), { recursive: true, force: true });
}

function read(file: string): Record<string, unknown> | null {
  try {
    const value = JSON.parse(fs.readFileSync(file, 'utf8'));
    return value && typeof value === 'object' ? value : null;
  } catch {
    return null; // removed meanwhile, or not ours
  }
}
/** Whole or not at all. Fails when the folder is gone, so nothing comes back after `auto off` or `clear`. */
function write(file: string, value: object): void {
  const draft = path.join(path.dirname(file), `draft-${crypto.randomBytes(6).toString('hex')}`);
  try {
    fs.writeFileSync(draft, JSON.stringify(value), { mode: 0o600, flag: 'wx' });
    fs.renameSync(draft, file);
  } catch (err) {
    fs.rmSync(draft, { force: true });
    throw err;
  }
}

function namesIn(dir: string): string[] {
  try {
    return fs.readdirSync(dir);
  } catch {
    return []; // none, or removed just now
  }
}

export function listPending(database: string): { file: string; entry: Pending }[] {
  const dir = refreshFolder(database);
  return namesIn(dir).filter((name) => name.startsWith('pending-')).flatMap((name) => {
    const file = path.join(dir, name);
    const entry = read(file) as Pending | null;
    if (!entry) return [];
    if (AGENTS.includes(entry.agent) && typeof entry.source === 'string' && Number.isFinite(Date.parse(entry.since))
      && Number.isInteger(entry.attempts)) return [{ file, entry }];
    fs.rmSync(file, { force: true });
    return [];
  }).sort((a, b) => a.entry.since.localeCompare(b.entry.since));
}

/** Write down that this transcript waits, in place of what older stops of it wrote. Returns its file. */
export function addPending(database: string, agent: StopAgent, source: string): string {
  const older = listPending(database);
  for (const name of namesIn(refreshFolder(database))) {
    if (!name.startsWith('draft-')) continue; // a process killed while it wrote leaves one
    const draft = path.join(refreshFolder(database), name);
    const stat = fs.lstatSync(draft, { throwIfNoEntry: false });
    if (stat && Date.now() - stat.mtimeMs > 60_000) fs.rmSync(draft, { force: true });
  }
  const file = path.join(refreshFolder(database), `pending-${shortHash(`${agent}:${source}`)}-${crypto.randomBytes(4).toString('hex')}`);
  // "interrupted" until the import says otherwise: a killed process cannot.
  write(file, { agent, source, since: new Date().toISOString(), attempts: 0, reason: 'interrupted' } satisfies Pending);
  const others = older.filter(({ entry }) => entry.agent !== agent || entry.source !== source);
  removePending(older.filter((one) => !others.includes(one)).map((one) => one.file));
  for (const { file: oldest, entry } of others.slice(0, Math.max(0, others.length + 1 - MAX_PENDING))) {
    fs.rmSync(oldest, { force: true });
    recordResult(database, entry.agent, 'expired');
  }
  return file;
}
export function updatePending(file: string, entry: Pending): void {
  if (fs.existsSync(file)) write(file, entry);
}
export const removePending = (files: readonly string[]): void => {
  for (const file of files) fs.rmSync(file, { force: true });
};
const ageOf = (entry: Pending): number => Date.now() - Date.parse(entry.since);
export const isExpired = (entry: Pending): boolean => entry.attempts >= MAX_ATTEMPTS || ageOf(entry) > MAX_AGE_MS;
/** Asked only of a transcript that has not changed: one that did is read, however long it took. */
export const isTooLate = (entry: Pending): boolean => ageOf(entry) > MAX_LATE_MS;

const stateFile = (database: string, agent: StopAgent): string => path.join(refreshFolder(database), `last-${agent}`);
function stateOf(database: string, agent: StopAgent): AgentState {
  const state = hasRefreshFolder(database) ? read(stateFile(database, agent)) : null;
  return { lastStop: null, lastRefresh: null, lastResult: null, lastResultAt: null, ...state };
}
export function recordStop(database: string, agent: StopAgent): void {
  write(stateFile(database, agent), { ...stateOf(database, agent), lastStop: new Date().toISOString() });
}
export function recordResult(database: string, agent: StopAgent, result: RefreshResult): void {
  const now = new Date().toISOString();
  const refreshed = result === 'imported' || result === 'unchanged' ? { lastRefresh: now } : {};
  write(stateFile(database, agent), { ...stateOf(database, agent), ...refreshed, lastResult: result, lastResultAt: now });
}

/** For `auto status`: dates, counts and fixed words, never a path. */
export function describeRefresh(database: string) {
  const waiting = listPending(database).map(({ entry }) => entry);
  const reasons: Partial<Record<RefreshResult, number>> = {};
  for (const { reason } of waiting) reasons[reason] = (reasons[reason] ?? 0) + 1;
  const agents = Object.fromEntries(AGENTS.map((agent) => {
    const state = stateOf(database, agent);
    return [agent, { hook: state.lastStop ? 'observed' : 'unknown', ...state }];
  }));
  return { agents, pending: { count: waiting.length, oldest: waiting[0]?.since ?? null, reasons } };
}
