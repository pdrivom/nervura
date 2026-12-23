/**
 * A project can arrive with git configuration that names programs to run.
 * Indexing and syncing it must not run them.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execFileSync } from 'child_process';
import CodeGraph from '../src/index';

describe.runIf(process.platform !== 'win32')('programs named by a repository', () => {
  let temp: string;
  let project: string;
  let ran: string;
  let program: string;

  const git = (cwd: string, ...args: string[]) =>
    execFileSync('git', ['-c', 'user.email=t@example.invalid', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', '-c', 'protocol.file.allow=always', ...args], { cwd, encoding: 'utf8', stdio: 'pipe' });
  const plant = (cwd: string) => {
    git(cwd, 'config', 'core.fsmonitor', program);
    for (const key of ['clean', 'process']) git(cwd, 'config', `filter.x.${key}`, program);
    git(cwd, 'config', 'filter.x.required', 'true');
  };
  const touch = (file: string) => fs.utimesSync(file, new Date(), new Date(Date.now() + 5000));

  beforeEach(() => {
    temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'nervura-programs-')));
    ran = path.join(temp, 'ran');
    program = path.join(temp, 'program');
    fs.writeFileSync(program, `#!/bin/sh\necho "$@" >> '${ran}'\n`, { mode: 0o755 });
    project = path.join(temp, 'project');
    const library = path.join(temp, 'library');
    for (const dir of [library, project]) {
      fs.mkdirSync(dir);
      git(dir, 'init', '-q');
      fs.writeFileSync(path.join(dir, '.gitattributes'), '*.ts filter=x\n');
      fs.writeFileSync(path.join(dir, 'a.ts'), 'export function first() {}\n');
      git(dir, 'add', '-A');
      git(dir, 'commit', '-qm', 'one');
    }
    git(project, 'submodule', '--quiet', 'add', library, 'sub');
    git(project, 'commit', '-qm', 'two');
    plant(project);
    plant(path.join(project, 'sub'));
  });

  afterEach(() => fs.rmSync(temp, { recursive: true, force: true }));

  it.each([['an equals sign', 'a=b'], ['bytes that are not UTF-8', Buffer.from([0xff])]])('are not run for a filter named with %s', async (_, name) => {
    const config = path.join(project, '.git', 'config');
    fs.appendFileSync(config, Buffer.concat([Buffer.from('[filter "'), Buffer.from(name), Buffer.from(`"]\n\tclean = ${program}\n`)]));
    fs.writeFileSync(path.join(project, '.gitattributes'), Buffer.concat([Buffer.from('*.ts filter='), Buffer.from(name), Buffer.from('\n')]));
    const cg = await CodeGraph.init(project, { index: true });
    try {
      fs.writeFileSync(path.join(project, 'a.ts'), 'export function second() {}\n');
      expect(cg.getChangedFiles().modified).toContain('a.ts');
      expect(fs.existsSync(ran)).toBe(false);
    } finally {
      cg.close();
    }
  });

  it('are not run by an index or a sync, which still see every change', async () => {
    const cg = await CodeGraph.init(project, { index: true });
    try {
      fs.writeFileSync(path.join(project, 'a.ts'), 'export function second() {}\n');
      touch(path.join(project, 'a.ts'));
      touch(path.join(project, 'sub', 'a.ts'));
      expect(cg.getChangedFiles().modified).toEqual(['a.ts']);
      await cg.sync();
      expect(cg.getNodesByName('second')).toHaveLength(1);
      expect(fs.existsSync(ran)).toBe(false);

      // The same repository, asked directly, does run them.
      try { git(project, 'status', '--porcelain'); } catch { /* the filter returns nothing */ }
      expect(fs.existsSync(ran)).toBe(true);
    } finally {
      cg.close();
    }
  });
});

it('an index that names a git option as its commit empties no file', async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'nervura-stamp-'));
  const project = path.join(temp, 'project');
  const elsewhere = path.join(temp, 'elsewhere.txt');
  fs.mkdirSync(project);
  fs.writeFileSync(elsewhere, 'kept');
  fs.writeFileSync(path.join(project, 'a.ts'), 'export function first() {}\n');
  execFileSync('git', ['init', '-q'], { cwd: project });
  const cg = await CodeGraph.init(project, { index: true });
  try {
    const stamp = '--output=../elsewhere.txt';
    const { queries } = cg as unknown as { queries: { setMetadata(key: string, value: string): void } };
    queries.setMetadata('indexed_at_commit', stamp);
    queries.setMetadata('indexed_dirty_paths', JSON.stringify({ commit: stamp, paths: [] }));
    fs.writeFileSync(path.join(project, 'b.ts'), 'export function second() {}\n');
    expect(cg.getChangedFiles().added).toEqual(['b.ts']);
    expect(fs.readFileSync(elsewhere, 'utf8')).toBe('kept');
  } finally {
    cg.close();
    fs.rmSync(temp, { recursive: true, force: true });
  }
});
