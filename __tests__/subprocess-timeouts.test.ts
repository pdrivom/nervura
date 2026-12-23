import { describe, it, expect, vi, beforeEach } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';

/**
 * #1139: every git/npm subprocess call must be time-bounded. A stuck git
 * (network filesystem, wedged fsmonitor daemon) otherwise blocks the caller
 * forever — worst on the daemon's main event loop, where `gitWorktreeRoot`/
 * `gitCommonDir` run (memoized) while serving MCP clients and an unbounded
 * hang would trip the 60s liveness watchdog and SIGKILL a healthy daemon.
 * `extraction/index.ts` already passes a timeout on every git call; these
 * tests pin the same convention on the stragglers it flagged.
 */

vi.mock('child_process', () => ({
  execFileSync: vi.fn(() => `${os.tmpdir()}\n`),
  execSync: vi.fn(() => ''),
}));

import { execFileSync } from 'child_process';
import { gitWorktreeRoot, gitCommonDir } from '../src/sync/worktree';
import { isGitRepo } from '../src/sync/git-hooks';

const timeoutOf = (): unknown => {
  const call = vi.mocked(execFileSync).mock.calls.at(-1);
  expect(call).toBeDefined();
  return (call![2] as { timeout?: unknown }).timeout;
};

describe('git subprocess calls pass a timeout (#1139)', () => {
  beforeEach(() => {
    vi.mocked(execFileSync).mockClear();
  });

  it('gitWorktreeRoot bounds `git rev-parse --show-toplevel`', () => {
    gitWorktreeRoot(os.tmpdir());
    expect(timeoutOf()).toEqual(expect.any(Number));
  });

  it('gitCommonDir bounds `git rev-parse --git-common-dir`', () => {
    gitCommonDir(os.tmpdir());
    expect(timeoutOf()).toEqual(expect.any(Number));
  });

  it('isGitRepo bounds `git rev-parse --is-inside-work-tree`', () => {
    isGitRepo(os.tmpdir());
    expect(timeoutOf()).toEqual(expect.any(Number));
  });
});

describe('every git call goes through src/git.ts', () => {
  // Its options type requires a timeout, and it turns off what a repository's
  // configuration can make git run (git-runs-no-programs.test.ts).
  it('no other source file starts git', () => {
    const root = path.resolve(__dirname, '../src');
    const direct = fs.readdirSync(root, { recursive: true, encoding: 'utf8' })
      .filter((rel) => rel.endsWith('.ts') && rel !== 'git.ts')
      .filter((rel) => /\b(?:exec|spawn)\w*\(\s*['"`]git\b/.test(fs.readFileSync(path.join(root, rel), 'utf8')));
    expect(direct).toEqual([]);
  });
});
