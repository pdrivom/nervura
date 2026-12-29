import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { expect, it, vi } from 'vitest';
import { cleanupReminder } from '../src/mcp/cleanup-reminder';
import { cleanupReport } from '../src/cleanup';
import { makeIndexFolder } from '../src/directory';

it('reviews linked checkouts and only prunes orphaned indexes on request', () => {
  const temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cleanup-')));
  const main = path.join(temp, 'main');
  const tree = path.join(temp, 'finished task');
  const run = (cwd: string, ...args: string[]) => execFileSync('git', [
    '-c', 'user.email=t@example.invalid', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...args,
  ], { cwd, stdio: 'pipe' });
  const report = (dir = main) => cleanupReport(dir, { base: 'main', sizes: true });
  const home = process.env.HOME;
  const profile = process.env.USERPROFILE;
  try {
    process.env.HOME = process.env.USERPROFILE = temp;
    fs.mkdirSync(main);
    run(main, 'init', '-q', '-b', 'main');
    fs.writeFileSync(path.join(main, '.gitignore'), 'private.env\n');
    run(main, 'add', '.gitignore');
    run(main, 'commit', '-qm', 'init');
    run(main, 'worktree', 'add', '-q', '-b', 'task', tree);
    expect(report().worktrees[1]).toMatchObject({ dir: tree, merged: true, reason: 'review before removal', bytes: fs.statSync(path.join(tree, '.gitignore')).size });
    expect(report(tree).worktrees[1]?.reason).toBe('current checkout');
    run(main, 'worktree', 'lock', tree);
    expect(report().worktrees[1]?.reason).toBe('locked');
    run(main, 'worktree', 'unlock', tree);
    fs.writeFileSync(path.join(tree, 'private.env'), 'keep');
    expect(report().worktrees[1]).toMatchObject({ merged: true, reason: 'ignored files', ignored: ['private.env'] });
    fs.unlinkSync(path.join(tree, 'private.env'));
    fs.writeFileSync(path.join(tree, 'new'), 'work');
    expect(report().worktrees[1]?.reason).toBe('local changes');
    run(tree, 'add', 'new');
    run(tree, 'commit', '-qm', 'unmerged');
    expect(report().worktrees[1]?.reason).toBe('merge unconfirmed');
    run(main, 'worktree', 'add', '-q', '--detach', path.join(temp, 'another tree'));
    run(main, 'worktree', 'add', '-q', '--detach', path.join(temp, 'last tree'));
    try {
      vi.stubEnv('NERVURA_CLEANUP_REMINDER', '');
      const reminder = cleanupReminder(main, 'startup');
      expect(reminder).toContain('3 linked worktrees');
      expect(reminder).toContain('open or draft PRs');
      expect(reminder).toContain('bin/nervura cleanup');
      expect(reminder).not.toContain('finished task');
      expect(cleanupReminder(main, 'compact')).toBeNull();
      vi.stubEnv('NERVURA_CLEANUP_REMINDER', 'off');
      expect(cleanupReminder(main, 'resume')).toBeNull();
    } finally { vi.unstubAllEnvs(); }

    const live = makeIndexFolder(main);
    const gone = makeIndexFolder(tree);
    run(main, 'worktree', 'remove', tree);
    expect(report().indexes.find(row => row.project === tree)?.orphaned).toBe(true);
    expect(fs.existsSync(gone)).toBe(true);
    const lock = path.join(gone, 'codegraph.lock');
    fs.writeFileSync(lock, 'busy');
    const prune = () => cleanupReport(main, { base: 'main', pruneIndexes: true }).removed;
    expect(prune()).toEqual([]);
    fs.unlinkSync(lock);
    expect(prune()).toEqual([tree]);
    expect(fs.existsSync(gone)).toBe(false);
    expect(fs.existsSync(live)).toBe(true);
    expect(fs.existsSync(main)).toBe(true);
  } finally {
    if (home === undefined) delete process.env.HOME; else process.env.HOME = home;
    if (profile === undefined) delete process.env.USERPROFILE; else process.env.USERPROFILE = profile;
    fs.rmSync(temp, { recursive: true, force: true });
  }
}, 120_000);
