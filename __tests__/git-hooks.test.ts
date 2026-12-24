/**
 * Git Sync Hooks Tests
 *
 * Covers installing/removing the opt-in commit/merge/checkout hooks that
 * keep the index fresh when the live watcher is disabled (issue #199).
 * Exercises real git repos in temp dirs — no mocking.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { execFileSync, spawnSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { offerWatchFallback } from '../src/sync/watch-fallback';
import {
  installGitSyncHook,
  removeGitSyncHook,
  isSyncHookInstalled,
  isGitRepo,
  DEFAULT_SYNC_HOOKS,
} from '../src/sync/git-hooks';

function gitInit(dir: string): void {
  execFileSync('git', ['init', '-q'], { cwd: dir, stdio: 'ignore' });
}

function isExecutable(file: string): boolean {
  if (process.platform === 'win32') return true; // mode bits not meaningful
  return (fs.statSync(file).mode & 0o111) !== 0;
}

describe('git sync hooks', () => {
  let repo: string;

  beforeEach(() => {
    repo = fs.mkdtempSync(path.join(os.tmpdir(), 'nervura-githooks-'));
  });

  afterEach(() => {
    if (fs.existsSync(repo)) fs.rmSync(repo, { recursive: true, force: true });
  });

  it('installs all default hooks, executable, invoking nervura sync', () => {
    gitInit(repo);
    const result = installGitSyncHook(repo);

    expect(result.installed.sort()).toEqual([...DEFAULT_SYNC_HOOKS].sort());
    expect(result.skipped).toBeUndefined();

    for (const hook of DEFAULT_SYNC_HOOKS) {
      const file = path.join(repo, '.git', 'hooks', hook);
      expect(fs.existsSync(file)).toBe(true);
      const body = fs.readFileSync(file, 'utf8');
      expect(body).toContain('nervura sync');
      expect(body).toContain('command -v nervura'); // no-op when not on PATH
      expect(isExecutable(file)).toBe(true);
    }
    expect(isSyncHookInstalled(repo)).toBe(true);
  });

  it('is idempotent — re-install does not duplicate the block', () => {
    gitInit(repo);
    installGitSyncHook(repo);
    installGitSyncHook(repo);

    const body = fs.readFileSync(path.join(repo, '.git', 'hooks', 'post-commit'), 'utf8');
    const occurrences = body.split('# >>> nervura sync hook >>>').length - 1;
    expect(occurrences).toBe(1);
  });

  it('preserves a pre-existing user hook and appends our block', () => {
    gitInit(repo);
    const file = path.join(repo, '.git', 'hooks', 'post-commit');
    fs.writeFileSync(file, '#!/bin/sh\necho "my custom hook"\n', { mode: 0o755 });

    installGitSyncHook(repo, ['post-commit']);

    const body = fs.readFileSync(file, 'utf8');
    expect(body).toContain('echo "my custom hook"');
    expect(body).toContain('nervura sync');
  });

  it('remove strips our block; deletes a hook that was only ours', () => {
    gitInit(repo);
    installGitSyncHook(repo, ['post-commit']);
    const file = path.join(repo, '.git', 'hooks', 'post-commit');
    expect(fs.existsSync(file)).toBe(true);

    const result = removeGitSyncHook(repo, ['post-commit']);
    expect(result.installed).toEqual(['post-commit']);
    expect(fs.existsSync(file)).toBe(false); // was ours-only → deleted
    expect(isSyncHookInstalled(repo)).toBe(false);
  });

  it('remove keeps the mode of the hook, and what follows a block that was never closed', () => {
    gitInit(repo);
    installGitSyncHook(repo);
    const file = path.join(repo, '.git', 'hooks', 'post-commit');
    const open = fs.readFileSync(file, 'utf8').split('\n').find((line) => line.includes('>>>'))!;
    fs.appendFileSync(file, `${open}\necho mine\n`);
    fs.chmodSync(file, 0o700);
    removeGitSyncHook(repo);
    const left = fs.readFileSync(file, 'utf8');
    expect(left).toContain('echo mine');
    expect(left).not.toContain('command -v nervura');
    if (process.platform !== 'win32') expect(fs.statSync(file).mode & 0o777).toBe(0o700);
  });

  it.runIf(process.platform !== 'win32')('a disk that fills up costs the user none of their hook', () => {
    gitInit(repo);
    const hooks = path.join(repo, '.git', 'hooks');
    const file = path.join(hooks, 'post-commit');
    fs.writeFileSync(file, `#!/bin/sh\n${'echo mine\n'.repeat(500)}`);
    installGitSyncHook(repo, ['post-commit']);
    const before = fs.readFileSync(file, 'utf8');
    const listed = fs.readdirSync(hooks);
    // A file-size limit stops the write part way, as a full disk does.
    const script = `process.on('SIGXFSZ', () => {}); require(${JSON.stringify(path.resolve('dist/sync/git-hooks.js'))}).removeGitSyncHook(process.argv[1], ['post-commit'])`;
    const done = spawnSync('sh', ['-c', 'ulimit -f 2; exec "$0" -e "$1" "$2"', process.execPath, script, repo], { encoding: 'utf8' });
    expect(done.status, done.stderr).not.toBe(0);
    expect(done.stderr).toContain('EFBIG');
    expect(fs.readFileSync(file, 'utf8')).toBe(before);
    expect(fs.readdirSync(hooks)).toEqual(listed);
  });

  it.runIf(process.platform !== 'win32')('a hook keeps its group and its permissions', (ctx) => {
    gitInit(repo);
    const file = path.join(repo, '.git', 'hooks', 'post-commit');
    fs.writeFileSync(file, '#!/bin/sh\necho mine\n');
    const other = process.getgroups!().find((gid) => gid !== fs.statSync(file).gid);
    if (other === undefined) return ctx.skip();
    installGitSyncHook(repo, ['post-commit']);
    fs.chownSync(file, process.getuid!(), other);
    fs.chmodSync(file, 0o770);
    removeGitSyncHook(repo, ['post-commit']);
    expect(fs.statSync(file).gid).toBe(other);
    expect(fs.statSync(file).mode & 0o777).toBe(0o770);
  });

  it.runIf(process.platform !== 'win32')('a hook that is a link stays one', () => {
    gitInit(repo);
    const real = path.join(repo, 'my-hook.sh');
    const file = path.join(repo, '.git', 'hooks', 'post-commit');
    fs.writeFileSync(real, '#!/bin/sh\necho mine\n', { mode: 0o755 });
    fs.symlinkSync(real, file);
    installGitSyncHook(repo, ['post-commit']);
    expect(fs.readFileSync(real, 'utf8')).toContain('nervura sync');
    removeGitSyncHook(repo, ['post-commit']);
    expect(fs.lstatSync(file).isSymbolicLink()).toBe(true);
    expect(fs.readFileSync(real, 'utf8')).toBe('#!/bin/sh\necho mine\n');
  });

  it('remove keeps user content when the hook is shared', () => {
    gitInit(repo);
    const file = path.join(repo, '.git', 'hooks', 'post-commit');
    fs.writeFileSync(file, '#!/bin/sh\necho "keep me"\n', { mode: 0o755 });
    installGitSyncHook(repo, ['post-commit']);

    removeGitSyncHook(repo, ['post-commit']);

    expect(fs.existsSync(file)).toBe(true);
    const body = fs.readFileSync(file, 'utf8');
    expect(body).toContain('echo "keep me"');
    expect(body).not.toContain('nervura sync');
  });

  it('honors core.hooksPath', () => {
    gitInit(repo);
    const customHooks = path.join(repo, '.husky');
    fs.mkdirSync(customHooks);
    execFileSync('git', ['config', 'core.hooksPath', '.husky'], { cwd: repo, stdio: 'ignore' });

    const result = installGitSyncHook(repo, ['post-commit']);
    expect(result.hooksDir).toBe(customHooks);
    expect(fs.existsSync(path.join(customHooks, 'post-commit'))).toBe(true);
    // The default .git/hooks dir should NOT have received the hook.
    expect(fs.existsSync(path.join(repo, '.git', 'hooks', 'post-commit'))).toBe(false);
  });

  it('skips cleanly when not a git repository', () => {
    expect(isGitRepo(repo)).toBe(false);
    const result = installGitSyncHook(repo);
    expect(result.installed).toEqual([]);
    expect(result.hooksDir).toBeNull();
    expect(result.skipped).toMatch(/not a git repository/);
    expect(isSyncHookInstalled(repo)).toBe(false);
  });
});

/**
 * Run a hook the way git does, with a fake `codegraph` first on PATH that
 * records its argv and cwd. The hook backgrounds the call, so poll for the log.
 */
function runHookWithFakeCodegraph(hookFile: string, cwd: string): string[] {
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'nervura-fakebin-'));
  const log = path.join(bin, 'calls.log');
  try {
    fs.writeFileSync(
      path.join(bin, 'nervura'),
      `#!/bin/sh\necho "cwd=$(pwd) args=$*" >> '${log}'\n`,
      { mode: 0o755 },
    );
    try {
      execFileSync(hookFile, [], {
        cwd,
        stdio: 'ignore',
        env: { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH ?? ''}` },
      });
    } catch {
      /* a hook that exits non-zero still ran; the log says what it did */
    }
    const deadline = Date.now() + 3000;
    while (!fs.existsSync(log) && Date.now() < deadline) {
      execFileSync('sleep', ['0.05']);
    }
    return fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n') : [];
  } finally {
    fs.rmSync(bin, { recursive: true, force: true });
  }
}

describe('git sync hooks — project roots and existing hooks', () => {
  let repo: string;

  beforeEach(() => {
    repo = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'nervura-githooks-')));
    gitInit(repo);
  });

  afterEach(() => {
    if (fs.existsSync(repo)) fs.rmSync(repo, { recursive: true, force: true });
  });

  const hookFile = (): string => path.join(repo, '.git', 'hooks', 'post-commit');

  it.runIf(process.platform !== 'win32')('syncs the sub-project it was installed for, not the repo top level', () => {
    const sub = path.join(repo, 'packages', 'app');
    fs.mkdirSync(sub, { recursive: true });

    installGitSyncHook(sub, ['post-commit']);

    // git runs hooks from the top of the work tree
    const calls = runHookWithFakeCodegraph(hookFile(), repo);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain(`args=sync ${sub}`);
  });

  it('keeps one block per project root, and removes only its own', () => {
    const a = path.join(repo, 'a');
    const b = path.join(repo, 'b');
    fs.mkdirSync(a);
    fs.mkdirSync(b);

    installGitSyncHook(a, ['post-commit']);
    installGitSyncHook(b, ['post-commit']);
    installGitSyncHook(a, ['post-commit']); // re-install stays idempotent per root

    const body = fs.readFileSync(hookFile(), 'utf8');
    expect(body.split('# >>> nervura sync hook >>>').length - 1).toBe(2);
    expect(isSyncHookInstalled(a, ['post-commit'])).toBe(true);
    expect(isSyncHookInstalled(b, ['post-commit'])).toBe(true);

    removeGitSyncHook(a, ['post-commit']);
    expect(isSyncHookInstalled(a, ['post-commit'])).toBe(false);
    expect(isSyncHookInstalled(b, ['post-commit'])).toBe(true);
  });

  it('does not report a hook installed for another project root', () => {
    const a = path.join(repo, 'a');
    const b = path.join(repo, 'b');
    fs.mkdirSync(a);
    fs.mkdirSync(b);

    installGitSyncHook(a, ['post-commit']);
    expect(isSyncHookInstalled(b, ['post-commit'])).toBe(false);
  });

  it('treats a block from an older install as the top-level project\'s', () => {
    const legacy = [
      '#!/bin/sh',
      '# >>> nervura sync hook >>>',
      'if command -v nervura >/dev/null 2>&1; then',
      '  ( nervura sync >/dev/null 2>&1 & ) >/dev/null 2>&1',
      'fi',
      '# <<< nervura sync hook <<<',
      '',
    ].join('\n');
    fs.writeFileSync(hookFile(), legacy, { mode: 0o755 });
    const sub = path.join(repo, 'sub');
    fs.mkdirSync(sub);

    expect(isSyncHookInstalled(repo, ['post-commit'])).toBe(true);
    expect(isSyncHookInstalled(sub, ['post-commit'])).toBe(false);

    // Re-installing for the top level replaces the old block rather than adding one.
    installGitSyncHook(repo, ['post-commit']);
    const body = fs.readFileSync(hookFile(), 'utf8');
    expect(body.split('# >>> nervura sync hook >>>').length - 1).toBe(1);
  });

  it('leaves a hook written in another language untouched', () => {
    const python = '#!/usr/bin/env python3\nprint("my hook")\n';
    fs.writeFileSync(hookFile(), python, { mode: 0o755 });

    const result = installGitSyncHook(repo, ['post-commit']);

    expect(fs.readFileSync(hookFile(), 'utf8')).toBe(python);
    expect(result.installed).toEqual([]);
    expect(result.unsupported).toEqual(['post-commit']);
    expect(isSyncHookInstalled(repo, ['post-commit'])).toBe(false);
  });

  it('installs nothing for a project path with a line break, which would end the root comment', () => {
    const result = installGitSyncHook(path.join(repo, 'app\ntouch pwned'), ['post-commit']);

    expect(result.installed).toEqual([]);
    expect(result.skipped).toBe('the project path contains a line break');
    expect(fs.existsSync(hookFile())).toBe(false);
  });

  it.runIf(process.platform !== 'win32')('still syncs when the existing shell hook ends with exit', () => {
    fs.writeFileSync(hookFile(), '#!/bin/sh\necho "my hook"\nexit 0\n', { mode: 0o755 });

    installGitSyncHook(repo, ['post-commit']);

    const body = fs.readFileSync(hookFile(), 'utf8');
    expect(body).toContain('echo "my hook"');
    expect(body.startsWith('#!/bin/sh\n')).toBe(true);
    expect(runHookWithFakeCodegraph(hookFile(), repo)).toHaveLength(1);
  });
});

describe('init --yes with the watcher off', () => {
  let temp: string;
  let project: string;
  let elsewhere: string;
  const clack = { log: { warn() {}, info() {}, success() {} } } as unknown as typeof import('@clack/prompts');

  beforeEach(() => {
    process.env.CODEGRAPH_NO_WATCH = '1';
    temp = fs.mkdtempSync(path.join(os.tmpdir(), 'nervura-yes-'));
    project = path.join(temp, 'project');
    elsewhere = path.join(temp, 'elsewhere');
    fs.mkdirSync(project);
    fs.mkdirSync(elsewhere);
    gitInit(project);
  });
  afterEach(() => {
    delete process.env.CODEGRAPH_NO_WATCH;
    fs.rmSync(temp, { recursive: true, force: true });
  });

  it('installs hooks in the project', async () => {
    await offerWatchFallback(clack, project, { yes: true });
    expect(isSyncHookInstalled(project)).toBe(true);
  });

  it('writes nothing where the repository points its hooks elsewhere', async () => {
    execFileSync('git', ['config', 'core.hooksPath', path.join(elsewhere, 'hooks')], { cwd: project });
    await offerWatchFallback(clack, project, { yes: true });
    expect(fs.readdirSync(elsewhere)).toEqual([]);
  });

  it.runIf(process.platform !== 'win32')('makes no folder outside through a link and `..`', async () => {
    fs.mkdirSync(path.join(elsewhere, 'inner'));
    fs.symlinkSync(path.join(elsewhere, 'inner'), path.join(project, 'l'));
    execFileSync('git', ['config', 'core.hooksPath', `${project}/l/../made`], { cwd: project });
    await offerWatchFallback(clack, project, { yes: true });
    expect(fs.readdirSync(elsewhere)).toEqual(['inner']);
  });

  it.runIf(process.platform !== 'win32')('writes nothing through a hook that is a link', async () => {
    fs.mkdirSync(path.join(project, '.git', 'hooks'), { recursive: true });
    for (const [name, content] of [['full', '# mine\n'], ['missing', null]] as const) {
      const target = path.join(elsewhere, name);
      if (content !== null) fs.writeFileSync(target, content);
      const hook = path.join(project, '.git', 'hooks', 'post-merge');
      fs.rmSync(hook, { force: true });
      fs.symlinkSync(target, hook);
      await offerWatchFallback(clack, project, { yes: true });
      expect(fs.existsSync(target) ? fs.readFileSync(target, 'utf8') : null).toBe(content);
    }
  });
});
