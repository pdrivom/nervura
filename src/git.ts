/**
 * The one way Nervura runs git.
 *
 * A repository's own configuration can name programs for git to run, and a
 * project that arrives as an archive brings that configuration with it. Opening
 * a project must not run them, so every call here only reads, and turns off
 * each way a reading command starts a program or uses the network:
 *   - `core.fsmonitor`, which status, ls-files and check-ignore run;
 *   - content filters, which status runs (see {@link gitStatus});
 *   - fetching what a partial clone lacks, through the transport it names.
 */
import { execFile, execFileSync, type ExecFileSyncOptions } from 'child_process';

/** Always with a timeout: a stuck git would hang the server's main thread (#1139). */
type GitOptions = Omit<ExecFileSyncOptions, 'env'> & { timeout: number };

/**
 * `GIT_OPTIONAL_LOCKS=0`: `git status` otherwise writes refreshed stat info back
 * to the index under `.git/index.lock`, and the user's own `git add` started in
 * that window fails with "index.lock: File exists" (#3295). A variable rather
 * than `--no-optional-locks`, which git older than 2.15 rejects.
 */
export function git(args: string[], options: GitOptions): string {
  return execFileSync('git', [...safeArgs, ...args], { ...options, windowsHide: true, encoding: 'utf8', env: gitEnv() });
}

const safeArgs = ['-c', 'core.fsmonitor=', '-c', 'fetch.bundleURI='];
const gitEnv = () => ({ ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: '' });

/**
 * `git status` with every content filter off. A file that only a filter makes
 * equal to its committed form then reads as modified, and is hashed again.
 * Submodules are not entered: their filters are theirs, not listed here.
 */
function statusArgs(args: string[], config: string): string[] {
  // Listed whole and matched here: git's own matching skips names its locale cannot read.
  const names = config.split('\0');
  const off = names.filter((name) => /^filter\..*\.(clean|process|required)$/s.test(name)).flatMap((name) => {
    // A filter `-c` cannot name would stay on: it ends the name at the first
    // `=`, and U+FFFD stands for bytes that were not UTF-8.
    if (/[=\uFFFD]/.test(name)) throw new Error(`git filter that cannot be turned off: ${JSON.stringify(name)}`);
    return ['-c', name.endsWith('.required') ? `${name}=false` : `${name}=`];
  });
  return [...off, 'status', '--ignore-submodules=dirty', ...args];
}

const filterConfig = ['config', '-z', '--name-only', '--list'];

export function gitStatus(args: string[], options: GitOptions): string {
  return git(statusArgs(args, git(filterConfig, options)), options);
}

export async function gitStatusAsync(args: string[], options: GitOptions): Promise<string> {
  return gitAsync(statusArgs(args, await gitAsync(filterConfig, options)), options);
}

export function gitAsync(args: string[], options: GitOptions): Promise<string> {
  const argv = [...safeArgs, ...args];
  return new Promise((resolve, reject) => {
    execFile('git', argv, {
      cwd: options.cwd, timeout: options.timeout, maxBuffer: options.maxBuffer,
      windowsHide: true, encoding: 'utf8', env: gitEnv(),
    }, (error, output) => error ? reject(error) : resolve(output));
  });
}

/** HEAD's commit sha, or null in a non-git repo or one with no commits yet. */
export function getGitHeadSha(rootDir: string): string | null {
  try {
    return git(['rev-parse', 'HEAD'], {
      cwd: rootDir, encoding: 'utf-8', timeout: 5000, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true,
    }).trim() || null;
  } catch {
    return null;
  }
}

export const changeArgs = (prefix: string) => ['--porcelain', '--no-renames', '-z', '-uall', ...(prefix ? ['--', '.'] : [])];
export const statusOptions = (cwd: string) => ({ cwd, timeout: 10000, maxBuffer: 50 * 1024 * 1024, stdio: 'pipe' as const });

export interface GitSnapshot {
  head: string;
  status: Promise<string | null>;
}

/** Start the root checkout snapshot before loading the indexing engine.
 * Read HEAD first so a concurrent commit remains visible to the next sync. */
export function startGitSnapshot(root: string): GitSnapshot | undefined {
  try {
    const head = getGitHeadSha(root) ?? '';
    const options = statusOptions(root);
    const args = statusArgs(changeArgs(''), git(filterConfig, options));
    return { head, status: gitAsync(args, options).catch(() => null) };
  } catch {
    return undefined;
  }
}
