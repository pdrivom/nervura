/** Remove everything Nervura has put on this computer, for `nervura uninstall`. */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { indexedProjects, nervuraHome } from './directory';
import { classifyLockHolder, describeProcess } from './mcp/process-identity';
import { isProcessAlive, stopAllDaemons } from './mcp/daemon-registry';
import { readWriterLock } from './mcp/writer-lock';
import { removeGitSyncHook } from './sync/git-hooks';

export interface UninstallResult {
  /** Files and folders removed. */
  removed: string[];
  /** Servers that would not stop. Nothing is removed while there is one. */
  running: number[];
  /** Where `~/.nervura` led when it was a link the user made: that folder stays. */
  linkedTo: string | null;
}

export async function uninstall(): Promise<UninstallResult> {
  const home = nervuraHome();
  const removed: string[] = [];
  const link = fs.lstatSync(home, { throwIfNoEntry: false });
  const uid = process.getuid?.();
  if (link && uid !== undefined && link.uid !== uid) throw new Error(`${home} belongs to another account.`);

  const projects = indexedProjects().map(({ project }) => project);
  const running = (await stopAllDaemons()).filter((stop) => stop.outcome === 'still-running').map((stop) => stop.pid!);
  for (const project of projects) {
    // A session without a shared daemon is only known by the lock it holds.
    const pid = readWriterLock(project)?.pid;
    if (!pid || pid === process.pid || !isProcessAlive(pid) || running.includes(pid)) continue;
    if (classifyLockHolder(await describeProcess(pid)) !== 'nervura-server') continue;
    try { process.kill(pid); } catch { /* gone meanwhile, or not ours: looked at next */ }
    for (let i = 0; i < 100 && isProcessAlive(pid); i++) await new Promise((resolve) => setTimeout(resolve, 50));
    if (isProcessAlive(pid)) running.push(pid);
  }
  if (running.length > 0) return { removed, running, linkedTo: null };

  for (const project of projects) {
    try {
      const { installed, hooksDir } = removeGitSyncHook(project);
      removed.push(...installed.map((hook) => `the sync lines in ${path.join(hooksDir!, hook)}`));
    } catch { /* the project is gone or can't be written to; its index still goes */ }
  }

  // A daemon that was killed leaves its socket behind.
  for (const name of fs.readdirSync(os.tmpdir())) {
    if (!/^nervura-[0-9a-f]{16}\.sock$/.test(name)) continue;
    const file = path.join(os.tmpdir(), name);
    const stat = fs.lstatSync(file, { throwIfNoEntry: false });
    if (!stat?.isSocket() || stat.uid !== uid) continue;
    fs.rmSync(file, { force: true });
    removed.push(file);
  }

  // The program itself can be in here, so this is last.
  const linkedTo = link?.isSymbolicLink() ? path.resolve(path.dirname(home), fs.readlinkSync(home)) : null;
  if (link) {
    fs.rmSync(home, { recursive: true, force: true });
    removed.push(home);
  }
  return { removed, running, linkedTo };
}
