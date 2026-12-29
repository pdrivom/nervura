import * as fs from 'node:fs';
import { git } from '../git';

/** Startup only. Never put repository-controlled names or Git output into the prompt. */
export function cleanupReminder(cwd: string, source: unknown): string | null {
  const mode = process.env.NERVURA_CLEANUP_REMINDER;
  if (mode === 'off' || (source !== 'startup' && source !== 'resume' && source !== undefined)) return null;
  const signals: string[] = [];
  try {
    const disk = fs.statfsSync(cwd);
    const free = disk.bavail * disk.bsize / 1e9;
    if (free < 5) signals.push(free.toFixed(1) + ' GB free');
  } catch { /* An unavailable volume must not suppress session context. */ }
  try {
    const list = git(['worktree', 'list', '--porcelain', '-z'], {
      cwd, timeout: 350, maxBuffer: 256 * 1024, stdio: ['ignore', 'pipe', 'ignore'],
    });
    const linked = list.split('\0\0').filter(Boolean).length - 1;
    if (linked >= 3) signals.push(linked + ' linked worktrees');
  } catch { /* No Git or over budget. */ }
  if (!signals.length && mode !== 'always') return null;
  const detail = signals.length ? ' (' + signals.join(', ') + ')' : '';
  return 'Nervura cleanup reminder' + detail + '. At handoff, review disk usage, finished worktrees and open or draft PRs. Preview with the plugin’s `bin/nervura cleanup` or `nervura cleanup` on PATH. Ask before deleting anything or closing a PR.';
}
