import * as fs from 'node:fs';
import * as path from 'node:path';
import { folderBytes, indexedProjects, orphanedIndex, removeIndexesOfGoneProjects } from './directory';
import { git, gitStatus } from './git';
import { gitCommonDir, gitWorktreeRoot } from './sync/worktree';
import { isRegisteredWorktree } from './sync/worktree-seed';
import { sensitiveDirectoryRefusal } from './utils';

const options = (cwd: string) => ({
  cwd, timeout: 15_000, maxBuffer: 16 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] as ['ignore', 'pipe', 'ignore'],
});

function size(dir: string, topLevel?: Map<string, number>) {
  try { return folderBytes(dir, topLevel); } catch { return null; }
}

function review(root: string, base: string, sizes: boolean) {
  const repository = gitCommonDir(root);
  if (!repository) throw new Error('Cannot verify Git repository');
  if (fs.lstatSync(path.join(root, '.git')).isFile() && !isRegisteredWorktree(root, repository)) {
    throw new Error('Unregistered linked checkout');
  }
  const opts = options(root);
  let commit = '';
  try {
    commit = git(['rev-parse', '--verify', '--end-of-options', base + '^{commit}'], opts).trim();
  } catch { /* No local base means no merge recommendation. */ }
  const records = git(['worktree', 'list', '--porcelain', '-z'], opts).split('\0\0').filter(Boolean);
  return records.map((record, i) => {
    const fields = record.split('\0');
    const field = (name: string) => fields.find(x => x.startsWith(name + ' '))?.slice(name.length + 1);
    const dir = field('worktree') ?? '';
    const head = field('HEAD') ?? '';
    const branch = field('branch')?.replace(/^refs\/heads\//, '');
    const row = {
      dir, branch, head, merged: null as boolean | null, bytes: null as number | null,
      largest: [] as Array<[string, number]>, ignored: [] as string[],
    };
    const keep = (reason: string) => ({ ...row, reason });
    if (i === 0) return keep('main checkout');
    if (fields.some(x => /^locked( |$)/.test(x))) return keep('locked');
    if (fields.some(x => /^prunable( |$)/.test(x))) return keep('stale registration, inspect with git worktree prune --dry-run --verbose');
    try {
      if (!path.isAbsolute(dir) || dir.includes('\uFFFD') || sensitiveDirectoryRefusal(dir)
        || !fs.lstatSync(dir).isDirectory() || gitCommonDir(dir) !== repository || !isRegisteredWorktree(dir, repository)) {
        return keep('unverified');
      }
      const real = fs.realpathSync(dir);
      if ([root, fs.realpathSync('.')].some(p => p === real || p.startsWith(real + path.sep))) return keep('current checkout');
      if (sizes) {
        const folders = new Map<string, number>();
        row.bytes = size(dir, folders);
        if (row.bytes !== null) row.largest = [...folders].sort((a, b) => b[1] - a[1]).slice(0, 3);
      }
      if (!branch) return keep('detached');
      if (!commit) return keep('base unavailable');
      if (branch === base || 'refs/heads/' + branch === base) return keep('base branch');
      if (!/^[a-f0-9]{40,64}$/.test(head)) return keep('unknown commit');
      try {
        git(['--no-replace-objects', 'merge-base', '--is-ancestor', head, commit], opts);
        row.merged = true;
      } catch (error) {
        if ((error as { status?: number }).status === 1) row.merged = false;
      }
      const local = options(dir);
      const status = gitStatus(['--porcelain', '-z', '--ignored=matching', '-uall'], local);
      const entries = status.split('\0').filter(Boolean);
      row.ignored = entries.filter(s => s.startsWith('!! ')).slice(0, 5).map(s => s.slice(3));
      if (entries.some(s => !s.startsWith('!! '))) return keep('local changes');
      if (row.ignored.length) return keep('ignored files');
      if (git(['ls-files', '-v', '-s', '-z'], local).split('\0').some(x => x && (!x.startsWith('H ') || x.startsWith('H 160000 ')))) {
        return keep('hidden changes or submodules');
      }
      return keep(row.merged ? 'review before removal' : 'merge unconfirmed');
    } catch { return keep('inspection failed'); }
  });
}

export function cleanupReport(dir: string, settings: { base: string; sizes?: boolean; pruneIndexes?: boolean }) {
  const root = gitWorktreeRoot(dir);
  const worktrees = root ? review(root, settings.base, !!settings.sizes) : [];
  const indexes = indexedProjects().map(({ dir, project }) => ({
    project, bytes: size(dir), orphaned: orphanedIndex(dir, project),
  })).sort((a, b) => (b.bytes ?? 0) - (a.bytes ?? 0));
  const removed = settings.pruneIndexes ? removeIndexesOfGoneProjects() : [];
  const orphanBytes = indexes.reduce((sum, index) => sum + (index.orphaned ? index.bytes ?? 0 : 0), 0);
  return { root, base: settings.base, worktrees, indexes, orphanBytes, removed };
}

export function formatCleanup(report: ReturnType<typeof cleanupReport>): string {
  const mb = (n: number | null) => n === null ? 'unmeasured' : (n / 1e6).toFixed(2) + ' MB';
  const lines = [report.root ? 'Git worktrees compared with ' + report.base : 'No Git checkout found'];
  for (const w of report.worktrees) {
    const merge = w.merged === null ? '' : w.merged ? 'merged' : 'unmerged';
    lines.push([merge, w.reason, w.branch, w.dir, w.bytes === null ? '' : mb(w.bytes)].filter(Boolean).join('  '));
    if (w.ignored.length) lines.push('  Ignored examples  ' + w.ignored.join(', '));
    for (const [name, bytes] of w.largest) lines.push('  ' + mb(bytes) + '  ' + name);
  }
  lines.push('Nervura indexes across all projects');
  for (const index of report.indexes) {
    const state = report.removed.includes(index.project) ? 'removed' : index.orphaned ? 'orphaned' : 'keep';
    lines.push([state, mb(index.bytes), index.project].join('  '));
  }
  lines.push('Measured orphaned index size before cleanup  ' + mb(report.orphanBytes));
  lines.push('Worktrees are never deleted. Review with git worktree list and remove only finished checkouts with git worktree remove <path>.',
    'Use nervura cleanup --prune-indexes to clear orphaned indexes.');
  return lines.join('\n');
}
