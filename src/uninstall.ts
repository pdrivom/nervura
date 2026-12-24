/** Remove everything Nervura has put on this computer, for `nervura uninstall`. */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { indexedProjects, isPrivateFolder, nervuraHome } from './directory';
import { decodeLockInfo, getDaemonPidPath } from './mcp/daemon-paths';
import { stopAllDaemons } from './mcp/daemon-registry';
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
function leftoverSockets(projects: string[]): string[] {
  const files = new Set<string>();
  try {
    for (const name of fs.readdirSync(os.tmpdir())) files.add(path.join(os.tmpdir(), name));
  } catch { /* no temp folder */ }
  for (const project of projects) {
    try {
      files.add(decodeLockInfo(fs.readFileSync(getDaemonPidPath(project), 'utf8'))!.socketPath);
    } catch { /* no server was running */ }
  }
  return [...files].filter((file) => {
    if (!/^nervura-[0-9a-f]{16}\.sock$/.test(path.basename(file))) return false;
    const stat = fs.lstatSync(file, { throwIfNoEntry: false });
    return stat?.isSocket() && stat.uid === process.getuid?.();
  });
}

export async function uninstall(): Promise<UninstallResult> {
  const home = nervuraHome();
  const link = fs.lstatSync(home, { throwIfNoEntry: false });
  const uid = process.getuid?.();
  if (link && uid !== undefined && link.uid !== uid) throw new Error(`${home} belongs to another account.`);

  const removed: string[] = [];
  const hooksUnknown = fs.existsSync(path.join(home, 'indexes')) && !isPrivateFolder('indexes');
  const projects = indexedProjects().map(({ project }) => project);
  const sockets = leftoverSockets(projects);
  // A session that serves itself is left alone: with its index gone it writes nothing.
  const running = (await stopAllDaemons()).filter((stop) => stop.outcome === 'still-running').map((stop) => stop.pid!);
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

  // The program itself can be in here, so this is last.
  const linkedTo = link?.isSymbolicLink() ? path.resolve(path.dirname(home), fs.readlinkSync(home)) : null;
  if (link) {
    fs.rmSync(home, { recursive: true, force: true });
    removed.push(home);
  }
  return { removed, running, linkedTo, hooksUnknown };
}
