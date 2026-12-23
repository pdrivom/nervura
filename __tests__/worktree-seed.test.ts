/**
 * A new linked worktree starts from a copy of a sibling's index, then syncs.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execFileSync } from 'child_process';
import CodeGraph from '../src/index';
import { getCodeGraphDir, isInitialized } from '../src/directory';
import { __setLoadCodeGraphForTests, ToolHandler } from '../src/mcp/tools';
import { seedWorktreeIndex } from '../src/sync/worktree-seed';

function git(cwd: string, ...args: string[]): string {
  return execFileSync(
    'git',
    ['-c', 'user.email=t@example.invalid', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...args],
    { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] },
  );
}

describe('seeding a worktree index', () => {
  let temp: string;
  let main: string;
  let tree: string;

  beforeEach(async () => {
    temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'nervura-seed-')));
    main = path.join(temp, 'main');
    tree = path.join(temp, 'feature');
    fs.mkdirSync(main);
    fs.writeFileSync(path.join(main, 'base.ts'), 'export function baseFn() { return 1; }\n');
    fs.writeFileSync(path.join(main, 'old.ts'), "import { baseFn } from './base';\nexport function oldCaller() { return baseFn(); }\n");
    git(main, 'init', '-q');
    git(main, 'add', '-A');
    git(main, 'commit', '-qm', 'one');
    git(main, 'worktree', 'add', '-q', tree);
  });

  afterEach(() => {
    fs.rmSync(temp, { recursive: true, force: true });
  });

  async function indexMain(): Promise<void> {
    const cg = await CodeGraph.init(main, { index: true });
    cg.close();
  }

  it('copies the index, and a sync makes it describe the worktree', async () => {
    await indexMain();
    fs.rmSync(path.join(tree, 'old.ts'));
    fs.writeFileSync(path.join(tree, 'new.ts'), "import { baseFn } from './base';\nexport function newCaller() { return baseFn(); }\n");

    expect(seedWorktreeIndex(path.join(tree))).toBe(main);

    const cg = await CodeGraph.open(tree, { sync: true });
    try {
      const base = cg.getNodesByName('baseFn')[0]!;
      const callers = cg.getCallers(base.id).map((c) => c.node.name);
      expect(callers).toContain('newCaller');
      expect(callers).not.toContain('oldCaller');
    } finally {
      cg.close();
    }
    expect(git(tree, 'status', '--porcelain')).not.toContain(path.basename(getCodeGraphDir(tree)));
    expect(fs.readdirSync(getCodeGraphDir(tree)).filter((f) => f.startsWith('seed-'))).toEqual([]);
  });

  it('answers a tool call for a worktree nobody indexed', async () => {
    await indexMain();
    __setLoadCodeGraphForTests(CodeGraph);
    const handler = new ToolHandler(null);
    try {
      const result = await handler.execute('nervura_explore', { query: 'baseFn', projectPath: tree });
      expect(result.content[0]!.text).toContain('oldCaller');
    } finally {
      await handler.closeAll();
      __setLoadCodeGraphForTests(null);
    }
  });

  it.runIf(process.platform !== 'win32')('writes nothing through links the repository carries', async () => {
    await indexMain();
    const dir = getCodeGraphDir(tree);
    const outside = path.join(temp, 'outside');
    fs.mkdirSync(dir);
    fs.symlinkSync(outside, path.join(dir, '.gitignore'));
    fs.symlinkSync(outside, path.join(dir, `seed-${process.pid}.db`));
    expect(seedWorktreeIndex(tree)).toBe(main);
    expect(fs.existsSync(outside)).toBe(false);
    expect(fs.readdirSync(dir).filter((name) => fs.lstatSync(path.join(dir, name)).isDirectory())).toEqual([]);
  });

  it('leaves a repository nobody indexed alone', () => {
    expect(seedWorktreeIndex(tree)).toBeNull();
    expect(fs.existsSync(getCodeGraphDir(tree))).toBe(false);
  });

  it('never copies an unfinished index, nor into a main checkout', async () => {
    const cg = await CodeGraph.init(main, { index: false });
    cg.close();
    expect(seedWorktreeIndex(tree)).toBeNull();
    expect(isInitialized(tree)).toBe(false);

    fs.rmSync(getCodeGraphDir(main), { recursive: true });
    const own = await CodeGraph.init(tree, { index: true });
    own.close();
    expect(seedWorktreeIndex(main)).toBeNull();
  });

  it('keeps the index a worktree already has', async () => {
    await indexMain();
    const own = await CodeGraph.init(tree, { index: true });
    own.close();
    const before = fs.statSync(path.join(getCodeGraphDir(tree), 'codegraph.db')).ino;
    expect(seedWorktreeIndex(tree)).toBeNull();
    expect(fs.statSync(path.join(getCodeGraphDir(tree), 'codegraph.db')).ino).toBe(before);
  });
});
