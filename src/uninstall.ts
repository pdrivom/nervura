/** Remove everything Nervura has put on this computer, for `nervura uninstall`. */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { indexedProjects, isPrivateFolder, nervuraHome } from './directory';
import { decodeLockInfo, type DaemonLockInfo } from './mcp/daemon-paths';
import { stopAllDaemons } from './mcp/daemon-registry';
import { describeProcess, isCodeGraphServerCommandLine } from './mcp/process-identity';
import { isRebuildInProgress, releaseWriterLock, tryAcquireWriterLock } from './mcp/writer-lock';
import { removeGitSyncHook } from './sync/git-hooks';

export interface UninstallResult {
  /** Files and folders removed. */
  removed: string[];
  /** Servers that would not stop. Every index stays while there is one. */
  running: number[];
  /** Where `~/.nervura` led when it was a link the user made: that folder stays. */
  linkedTo: string | null;
  /** Another account could have written the list of projects, so no git hook was looked for. */
  hooksUnknown: boolean;
  /** Projects whose git hooks could not be looked at or changed. */
  hooksLeft: string[];
}

type Project = ReturnType<typeof indexedProjects>[number];

/** The sockets of servers that were killed: in this temp folder, and wherever else one was recorded. */
function leftoverSockets(recorded: string[]): string[] {
  const files = new Set(recorded);
  try {
    for (const name of fs.readdirSync(os.tmpdir())) files.add(path.join(os.tmpdir(), name));
  } catch { /* no temp folder */ }
  return [...files].filter((file) => {
    if (!/^nervura-[0-9a-f]{16}\.sock$/.test(path.basename(file))) return false;
    const stat = fs.lstatSync(file, { throwIfNoEntry: false });
    return stat?.isSocket() && stat.uid === process.getuid?.();
  });
}

/** The shared server each project's lock names, running or not. */
function recordedServers(projects: Project[]): { project: string; lock: DaemonLockInfo }[] {
  return projects.flatMap(({ dir, project }) => {
    try {
      const lock = decodeLockInfo(fs.readFileSync(path.join(dir, 'daemon.pid'), 'utf8'));
      return lock ? [{ project, lock }] : [];
    } catch {
      return []; // no server was running
    }
  });
}

/** Stop every shared server. The ones left are returned, also a stuck one that can't answer. */
async function stopServers(projects: Project[]): Promise<number[]> {
  const recorded = recordedServers(projects);
  const running = new Set((await stopAllDaemons()).filter((stop) => stop.outcome === 'still-running').map((stop) => stop.pid!));
  for (const { project, lock } of recorded) {
    const { commandLine } = await describeProcess(lock.pid);
    if (commandLine && isCodeGraphServerCommandLine(commandLine) && commandLine.includes(project)) running.add(lock.pid);
  }
  return [...running];
}

export async function uninstall(): Promise<UninstallResult> {
  const projects = indexedProjects();
  try {
    // While this process holds a project's rebuild lock, no open session can start a server for it.
    for (const { project } of projects) {
      let lock;
      try {
        lock = tryAcquireWriterLock(project, 'uninstall', 'rebuild.pid');
      } catch {
        if (isRebuildInProgress(project)) throw new Error(`${project} is being indexed. Run this again when that is done.`);
        continue; // the project moved or the disk is full: that must not keep Nervura on the computer
      }
      if (lock.kind === 'taken') {
        throw new Error(`${project} is being indexed, or another uninstall is running (process ${lock.existing?.pid}). Run this again when that is done, or delete ${lock.pidPath} if that process, often shown as node, is not Nervura.`);
      }
    }
    return await removeAll(projects);
  } finally {
    for (const { project } of projects) releaseWriterLock(project, 'rebuild.pid');
  }
}

async function removeAll(projects: Project[]): Promise<UninstallResult> {
  const home = nervuraHome();
  const link = fs.lstatSync(home, { throwIfNoEntry: false });
  const uid = process.getuid?.();
  if (link && uid !== undefined && link.uid !== uid) throw new Error(`${home} belongs to another account.`);

  const removed: string[] = [];
  const hooksLeft: string[] = [];
  const hooksUnknown = fs.existsSync(path.join(home, 'indexes')) && !isPrivateFolder('indexes');
  const sockets = leftoverSockets(recordedServers(projects).map(({ lock }) => lock.socketPath));
  // A session that serves itself is left alone: with its index gone it writes nothing.
  const running = await stopServers(projects);
  if (running.length > 0) return { removed, running, linkedTo: null, hooksUnknown, hooksLeft };

  for (const { project } of projects) {
    if (!fs.existsSync(project)) {
      hooksLeft.push(project); // moved or deleted: a moved one still has its hooks
      continue;
    }
    try {
      // Every block of ours, also one that names the project by an older path.
      const { installed, hooksDir } = removeGitSyncHook(project, undefined, () => true);
      removed.push(...installed.map((hook) => `the sync lines in ${path.join(hooksDir!, hook)}`));
    } catch {
      hooksLeft.push(project); // a read-only hook, a full disk, or no git; the index still goes
    }
  }
  for (const socket of sockets) {
    if (!fs.existsSync(socket)) continue; // its server removed it when it stopped
    fs.rmSync(socket, { force: true });
    removed.push(socket);
  }

  // The list of projects goes only now, so an interrupted uninstall can be run
  // again. The program itself can be in here too.
  const linkedTo = link?.isSymbolicLink() ? path.resolve(path.dirname(home), fs.readlinkSync(home)) : null;
  // What an uninstall that was cut off during the delete left.
  const aside = `${home}-removing`;
  if (fs.lstatSync(aside, { throwIfNoEntry: false })) {
    fs.rmSync(aside, { recursive: true, force: true });
    removed.push(aside);
  }
  if (link) {
    // Out of the way in one step first. The locks that keep an open session from
    // starting a server are in here: deleted in place, they can go before the
    // folder does, and a server that starts in between brings the folder back.
    let doomed = home;
    if (!link.isSymbolicLink()) {
      try {
        fs.renameSync(home, aside);
        doomed = aside;
      } catch { /* Windows, with a file in it open: delete it where it is */ }
    }
    fs.rmSync(doomed, { recursive: true, force: true });
    removed.push(home);
  }
  return { removed, running, linkedTo, hooksUnknown, hooksLeft };
}
