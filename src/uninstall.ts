/** Remove everything Nervura has put on this computer, for `nervura uninstall`. */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { indexedProjects, isPrivateFolder, nervuraHome } from './directory';
import { decodeLockInfo, getDaemonPidPath, type DaemonLockInfo } from './mcp/daemon-paths';
import { stopAllDaemons } from './mcp/daemon-registry';
import { describeProcess, isCodeGraphServerCommandLine } from './mcp/process-identity';
import { releaseWriterLock, tryAcquireWriterLock } from './mcp/writer-lock';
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
}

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
function recordedServers(projects: string[]): { project: string; lock: DaemonLockInfo }[] {
  return projects.flatMap((project) => {
    try {
      const lock = decodeLockInfo(fs.readFileSync(getDaemonPidPath(project), 'utf8'));
      return lock ? [{ project, lock }] : [];
    } catch {
      return []; // no server was running
    }
  });
}

/** Stop every shared server. The ones left are returned, also a stuck one that can't answer. */
async function stopServers(projects: string[]): Promise<number[]> {
  const recorded = recordedServers(projects);
  const running = new Set((await stopAllDaemons()).filter((stop) => stop.outcome === 'still-running').map((stop) => stop.pid!));
  for (const { project, lock } of recorded) {
    const { commandLine } = await describeProcess(lock.pid);
    if (commandLine && isCodeGraphServerCommandLine(commandLine) && commandLine.includes(project)) running.add(lock.pid);
  }
  return [...running];
}

export async function uninstall(): Promise<UninstallResult> {
  const projects = indexedProjects().map(({ project }) => project);
  try {
    // While this process holds a project's rebuild lock, no open session can start a server for it.
    for (const project of projects) {
      let lock;
      try {
        lock = tryAcquireWriterLock(project, 'uninstall', 'rebuild.pid');
      } catch {
        continue; // the project moved or the disk is full: that must not keep Nervura on the computer
      }
      if (lock.kind === 'taken') {
        throw new Error(`${project} is being indexed, or another uninstall is running (process ${lock.existing?.pid}). Run this again when that is done, or delete ${lock.pidPath} if that process is not Nervura.`);
      }
    }
    return await removeAll(projects);
  } finally {
    for (const project of projects) releaseWriterLock(project, 'rebuild.pid');
  }
}

async function removeAll(projects: string[]): Promise<UninstallResult> {
  const home = nervuraHome();
  const link = fs.lstatSync(home, { throwIfNoEntry: false });
  const uid = process.getuid?.();
  if (link && uid !== undefined && link.uid !== uid) throw new Error(`${home} belongs to another account.`);

  const removed: string[] = [];
  const hooksUnknown = fs.existsSync(path.join(home, 'indexes')) && !isPrivateFolder('indexes');
  const sockets = leftoverSockets(recordedServers(projects).map(({ lock }) => lock.socketPath));
  // A session that serves itself is left alone: with its index gone it writes nothing.
  const running = await stopServers(projects);
  if (running.length > 0) return { removed, running, linkedTo: null, hooksUnknown };

  for (const project of projects) {
    try {
      // Every block of ours, also one that names the project by an older path.
      const { installed, hooksDir } = removeGitSyncHook(project, undefined, () => true);
      removed.push(...installed.map((hook) => `the sync lines in ${path.join(hooksDir!, hook)}`));
    } catch { /* the project is gone or can't be written to; its index still goes */ }
  }
  for (const socket of sockets) {
    if (!fs.existsSync(socket)) continue; // its server removed it when it stopped
    fs.rmSync(socket, { force: true });
    removed.push(socket);
  }

  // The list of projects goes only now, so an interrupted uninstall can be run
  // again. The program itself can be in here too.
  const linkedTo = link?.isSymbolicLink() ? path.resolve(path.dirname(home), fs.readlinkSync(home)) : null;
  if (link) {
    fs.rmSync(home, { recursive: true, force: true });
    removed.push(home);
  }
  return { removed, running, linkedTo, hooksUnknown };
}
