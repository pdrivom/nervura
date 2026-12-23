/**
 * Start a new git worktree from the index of another worktree of the same
 * repository. Building an index costs in proportion to the repository; bringing
 * a copy up to date costs in proportion to what the two branches differ by.
 *
 * Indexing a project stays the user's decision. They made it for this
 * repository when they indexed the worktree the copy is taken from.
 */
import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { loadNodeSqlite } from '../db/node-sqlite';
import { findNearestCodeGraphRoot, getCodeGraphDir, isInitialized, plantedInIndexFolder, LOCAL_ONLY_GITIGNORE_CONTENT } from '../directory';
import { git } from '../git';
import { sensitiveDirectoryRefusal } from '../utils';
import { gitCommonDir } from './worktree';

/**
 * Give the linked worktree holding `startPath` an index of its own, copied from
 * a sibling, when it has none. The caller syncs it like any index it opens.
 * Returns the worktree the copy came from, or null when nothing was copied.
 *
 * shortcut: only an index at the worktree's root is copied, not one a monorepo
 * keeps in a sub-project. Extend it when such a repository asks for it.
 */
export function seedWorktreeIndex(startPath: string): string | null {
  try {
    const root = linkedWorktreeRoot(startPath);
    if (!root || sensitiveDirectoryRefusal(root) || plantedInIndexFolder(getCodeGraphDir(root))) return null;
    const nearest = findNearestCodeGraphRoot(startPath);
    if (nearest && !path.relative(root, nearest).startsWith('..')) return null;
    const source = siblingWorktrees(root).find((sibling) => isInitialized(sibling));
    return source && copyIndex(source, root) ? source : null;
  } catch {
    return null; // The worktree stays without an index, as it was.
  }
}

/** A linked worktree has a `.git` file where a main checkout has a directory. */
function linkedWorktreeRoot(startPath: string): string | null {
  for (let dir = path.resolve(startPath); ; dir = path.dirname(dir)) {
    const entry = fs.lstatSync(path.join(dir, '.git'), { throwIfNoEntry: false });
    if (entry) return entry.isFile() ? dir : null;
    if (dir === path.dirname(dir)) return null;
  }
}

/**
 * The repository's other worktrees, the main checkout first. Each must name the
 * same repository itself: the list is this folder's claim, and a `.git` file can
 * claim any project on the machine.
 */
function siblingWorktrees(root: string): string[] {
  const list = git(['worktree', 'list', '--porcelain'], {
    cwd: root,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
    windowsHide: true,
    timeout: 5000,
  });
  const own = fs.realpathSync(root);
  const repository = gitCommonDir(root);
  if (!repository || !isRegisteredWorktree(root, repository)) return [];
  return list
    .split(/\r?\n/)
    .filter((line) => line.startsWith('worktree '))
    .map((line) => line.slice('worktree '.length))
    .filter((dir) => fs.existsSync(dir) && fs.realpathSync(dir) !== own && gitCommonDir(dir) === repository);
}

/** Whether `repository` names `root` as a worktree of its own, not only the reverse. */
function isRegisteredWorktree(root: string, repository: string): boolean {
  const gitDir = fs.realpathSync(
    git(['rev-parse', '--absolute-git-dir'], { cwd: root, stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000 }).trim(),
  );
  if (path.dirname(gitDir) !== path.join(repository, 'worktrees')) return false;
  // The folder is compared, not the `.git` file, which could be a link to another worktree's.
  const back = path.resolve(gitDir, fs.readFileSync(path.join(gitDir, 'gitdir'), 'utf8').trim());
  return path.basename(back) === '.git' && fs.realpathSync(path.dirname(back)) === fs.realpathSync(root);
}

function copyIndex(sourceRoot: string, root: string): boolean {
  const { DatabaseSync } = loadNodeSqlite();
  const from = path.join(getCodeGraphDir(sourceRoot), 'codegraph.db');
  const dir = getCodeGraphDir(root);
  const to = path.join(dir, 'codegraph.db');

  fs.mkdirSync(dir, { recursive: true });
  const draftDir = fs.mkdtempSync(path.join(dir, 'seed-'));
  const draft = path.join(draftDir, 'codegraph.db');
  try {
    // Holding the write lock keeps the source's WAL from being reset between the
    // two copies, so together they are one consistent state even while another
    // process checkpoints. VACUUM INTO would renumber the rowids the text index
    // points at.
    const source = new DatabaseSync(from);
    try {
      source.exec('PRAGMA busy_timeout = 2000; BEGIN IMMEDIATE');
      cloneFile(from, draft);
      if (fs.existsSync(`${from}-wal`)) cloneFile(`${from}-wal`, `${draft}-wal`);
    } finally {
      source.close();
    }

    const copy = new DatabaseSync(draft);
    try {
      const state = copy.prepare("SELECT value FROM project_metadata WHERE key = 'index_state'").get();
      if (state?.value !== 'complete') return false;
      copy.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    } finally {
      copy.close();
    }

    try {
      fs.writeFileSync(path.join(dir, '.gitignore'), LOCAL_ONLY_GITIGNORE_CONTENT, { flag: 'wx' });
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
    }
    // Fails if another process put an index here first, which then stands.
    fs.linkSync(draft, to);
    return true;
  } finally {
    fs.rmSync(draftDir, { recursive: true, force: true });
  }
}

/**
 * Copy a file as a clone where the file system has them, so it costs almost no
 * disk. Not `fs.copyFile` on POSIX: Node cannot clone on macOS, and closing the
 * file in this process would drop every lock SQLite holds on it here.
 */
function cloneFile(from: string, to: string): void {
  if (process.platform === 'win32') return fs.copyFileSync(from, to);
  const clone = process.platform === 'darwin' ? '-c' : '--reflink=auto';
  execFileSync('cp', [clone, from, to], { stdio: 'ignore', windowsHide: true, timeout: 60_000 });
}
