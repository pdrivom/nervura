/** Remove everything Nervura has put on this computer, for `nervura uninstall`. */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { indexedProjects, isPrivateFolder, nervuraHome } from './directory';
import { decodeLockInfo, getDaemonPidPath, type DaemonLockInfo } from './mcp/daemon-paths';
import { stopAllDaemons } from './mcp/daemon-registry';
import { describeProcess, isCodeGraphServerCommandLine } from './mcp/process-identity';
import { removeGitSyncHook } from './sync/git-hooks';

export interface UninstallResult {
  /** Files and folders removed. */
  removed: string[];
  /** Servers that would not stop. Nothing is removed while there is one. */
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

/** Whether `pid` is still the shared server of `project`, also when it is stuck and can't answer. */
async function stillServes(pid: number, project: string): Promise<boolean> {
  const { commandLine } = await describeProcess(pid);
  return commandLine !== null && isCodeGraphServerCommandLine(commandLine) && commandLine.includes(project);
}

export async function uninstall(): Promise<UninstallResult> {
  const home = nervuraHome();
  const link = fs.lstatSync(home, { throwIfNoEntry: false });
  const uid = process.getuid?.();
  if (link && uid !== undefined && link.uid !== uid) throw new Error(`${home} belongs to another account.`);

  const removed: string[] = [];
  const hooksUnknown = fs.existsSync(path.join(home, 'indexes')) && !isPrivateFolder('indexes');
  const projects = indexedProjects().map(({ project }) => project);
  const servers = recordedServers(projects);
  const sockets = leftoverSockets(servers.map(({ lock }) => lock.socketPath));
  // A session that serves itself is left alone: with its index gone it writes nothing.
  // Twice: an open session may have started a new server while the first round waited.
  const stopped = [...await stopAllDaemons(), ...await stopAllDaemons()];
  const running = new Set(stopped.filter((stop) => stop.outcome === 'still-running').map((stop) => stop.pid!));
  for (const { project, lock } of servers) if (await stillServes(lock.pid, project)) running.add(lock.pid);
  if (running.size > 0) return { removed, running: [...running], linkedTo: null, hooksUnknown };
  // Before the hooks, which take a while: no session starts a server without an index.
  if (link) fs.rmSync(path.join(home, 'indexes'), { recursive: true, force: true });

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

  // The program itself can be in here, so this is last.
  const linkedTo = link?.isSymbolicLink() ? path.resolve(path.dirname(home), fs.readlinkSync(home)) : null;
  if (link) {
    fs.rmSync(home, { recursive: true, force: true });
    removed.push(home);
  }
  return { removed, running: [], linkedTo, hooksUnknown };
}
