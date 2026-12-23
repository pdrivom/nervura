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

  describe.runIf(process.platform !== 'win32')('with an index folder that holds a link', () => {
    it.each(['.gitignore', 'daemon.log', 'codegraph.db', 'errors.log'])('writes nothing through %s', async (name) => {
      await indexMain();
      const dir = getCodeGraphDir(tree);
      const outside = path.join(temp, 'outside');
      fs.mkdirSync(dir);
      fs.symlinkSync(outside, path.join(dir, name));
      expect(seedWorktreeIndex(tree)).toBeNull();
      await expect(CodeGraph.init(tree, { index: true })).rejects.toThrow('symbolic link');
      expect(fs.existsSync(outside)).toBe(false);
      expect(fs.readdirSync(dir)).toEqual([name]);
    });

    it('does not open an index a checkout has put a link into', async () => {
      await indexMain();
      fs.symlinkSync(path.join(temp, 'outside'), path.join(getCodeGraphDir(main), 'daemon.log'));
      expect(isInitialized(main)).toBe(false);
      await expect(CodeGraph.open(main)).rejects.toThrow('not initialized');
    });

    it('does not use the index of another project through a linked folder', async () => {
      await indexMain();
      fs.symlinkSync(getCodeGraphDir(main), getCodeGraphDir(tree));
      expect(isInitialized(tree)).toBe(false);
    });
  });

  it.each(['', '/worktrees/feature'])('does not copy the index of a project whose git folder%s a .git file points at', async (inside) => {
    await indexMain();
    const claimed = path.join(temp, 'claimed');
    fs.mkdirSync(claimed);
    fs.writeFileSync(path.join(claimed, '.git'), `gitdir: ${main}/.git${inside}\n`);
    expect(git(claimed, 'rev-parse', '--git-common-dir').trim()).toContain(main);
    expect(seedWorktreeIndex(claimed)).toBeNull();
  });

  it.runIf(process.platform !== 'win32')('does not copy the index of a project whose .git file it links to', async () => {
    await indexMain();
    const claimed = path.join(temp, 'claimed');
    fs.mkdirSync(claimed);
    fs.symlinkSync(path.join(tree, '.git'), path.join(claimed, '.git'));
    expect(git(claimed, 'rev-parse', '--git-common-dir').trim()).toContain(main);
    expect(seedWorktreeIndex(claimed)).toBeNull();
  });

  it('does not copy the index of a project the .git file only claims', async () => {
    await indexMain();
    const fake = path.join(temp, 'fake');
    const gitDir = path.join(fake, 'repo');
    git(temp, 'init', '-q', '--bare', gitDir);
    for (const [id, target] of [['own', path.join(fake, 'tree')], ['victim', main]] as const) {
      fs.mkdirSync(path.join(gitDir, 'worktrees', id), { recursive: true });
      fs.writeFileSync(path.join(gitDir, 'worktrees', id, 'gitdir'), `${target}/.git\n`);
      fs.writeFileSync(path.join(gitDir, 'worktrees', id, 'commondir'), '../..\n');
      fs.writeFileSync(path.join(gitDir, 'worktrees', id, 'HEAD'), 'ref: refs/heads/x\n');
    }
    const claimed = path.join(fake, 'tree');
    fs.mkdirSync(claimed);
    fs.writeFileSync(path.join(claimed, '.git'), `gitdir: ${gitDir}/worktrees/own\n`);
    expect(git(claimed, 'worktree', 'list')).toContain(main);
    expect(seedWorktreeIndex(claimed)).toBeNull();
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
