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
import { execFileSync, type ExecFileSyncOptions } from 'child_process';

/** Always with a timeout: a stuck git would hang the server's main thread (#1139). */
type GitOptions = Omit<ExecFileSyncOptions, 'env'> & { timeout: number };

/**
 * `GIT_OPTIONAL_LOCKS=0`: `git status` otherwise writes refreshed stat info back
 * to the index under `.git/index.lock`, and the user's own `git add` started in
 * that window fails with "index.lock: File exists" (#3295). A variable rather
 * than `--no-optional-locks`, which git older than 2.15 rejects.
 */
export function git(args: string[], options: GitOptions): string {
  return execFileSync('git', ['-c', 'core.fsmonitor=', ...args], {
    windowsHide: true,
    ...options,
    encoding: 'utf8',
    env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_ALLOW_PROTOCOL: '' },
  });
}

/**
 * `git status` with every content filter off. A file that only a filter makes
 * equal to its committed form then reads as modified, and is hashed again.
 * Submodules are not entered: their filters are theirs, not listed here.
 */
export function gitStatus(args: string[], options: GitOptions): string {
  let names = '';
  try {
    names = git(['config', '-z', '--name-only', '--get-regexp', '^filter\\..*\\.(clean|process|required)$'], options);
  } catch (err) {
    if ((err as { status?: number }).status !== 1) throw err; // 1: no filter is configured
  }
  const off = names.split('\0').filter(Boolean).flatMap((name) => {
    // `-c` ends the name at its first `=`, so such a filter would stay on.
    if (name.includes('=')) throw new Error(`git filter with "=" in its name: ${JSON.stringify(name)}`);
    return ['-c', name.endsWith('.required') ? `${name}=false` : `${name}=`];
  });
  return git([...off, 'status', '--ignore-submodules=dirty', ...args], options);
}
