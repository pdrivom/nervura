/** `nervura uninstall` must leave the computer as it was before Nervura. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { execFileSync, spawn, spawnSync, type ChildProcess } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { installGitSyncHook } from '../src/sync/git-hooks';

const BIN = path.resolve(__dirname, '../dist/bin/codegraph.js');

/** Every path below `dir`. */
function tree(dir: string): string[] {
  return fs.readdirSync(dir, { recursive: true }).map(String).sort();
}

describe.runIf(process.platform !== 'win32')('nervura uninstall', () => {
  let base: string, home: string, temp: string, project: string, env: NodeJS.ProcessEnv;
  let sessions: ChildProcess[];

  beforeEach(() => {
    base = fs.realpathSync(fs.mkdtempSync('/tmp/nv-un-')); // short: a socket's path has a limit
    [home, temp, project] = ['home', 'tmp', 'project'].map((name) => path.join(base, name)) as [string, string, string];
    for (const dir of [home, temp, project]) fs.mkdirSync(dir);
    env = { ...process.env, HOME: home, TMPDIR: temp };
    delete env.NODE_COMPILE_CACHE;
    delete env.CODEGRAPH_NO_DAEMON;
    sessions = [];
    fs.writeFileSync(path.join(project, 'a.ts'), 'export function here() {}\n');
    execFileSync('git', ['init', '-q', project]);
  });
  afterEach(() => {
    for (const session of sessions) session.kill('SIGKILL');
    fs.rmSync(base, { recursive: true, force: true });
  });

  const run = (...args: string[]) => spawnSync(process.execPath, [BIN, ...args], { env, encoding: 'utf8', timeout: 60_000 });

  /** An open agent session, and a way to call its tool. */
  async function session(extra: NodeJS.ProcessEnv = {}): Promise<() => Promise<string>> {
    const child = spawn(process.execPath, [BIN, 'serve', '--mcp', '--path', project], { env: { ...env, ...extra }, stdio: ['pipe', 'pipe', 'ignore'] });
    sessions.push(child);
    child.stdin!.on('error', () => { /* the server was stopped */ });
    let output = '';
    let id = 0;
    child.stdout!.on('data', (chunk) => { output += chunk; });
    const call = async (method: string, params: object): Promise<string> => {
      const mine = ++id;
      child.stdin!.write(JSON.stringify({ jsonrpc: '2.0', id: mine, method, params }) + '\n');
      for (let i = 0; i < 300; i++) {
        const line = output.split('\n').find((text) => text.includes(`"id":${mine}`) && text.endsWith('}'));
        if (line) return line;
        if (child.exitCode !== null || child.signalCode !== null) return 'stopped';
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      throw new Error(`no answer to ${method}`);
    };
    await call('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
    child.stdin!.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n');
    return () => call('tools/call', { name: 'nervura_explore', arguments: { query: 'here' } });
  }

  it.each([['the shared server', {}], ['a server of its own', { CODEGRAPH_NO_DAEMON: '1' }]])(
    'leaves nothing behind, with a session open on %s',
    async (_name, extra) => {
      const before = [tree(home), tree(temp), tree(project)];
      expect(run('init', '--yes', project).status).toBe(0);
      installGitSyncHook(project);
      // A project renamed since: its block names the old path.
      const hook = path.join(project, '.git', 'hooks', 'post-commit');
      fs.writeFileSync(hook, fs.readFileSync(hook, 'utf8').replaceAll(project, `${project}-old`));
      const ask = await session(extra);
      expect(await ask()).toContain('function here');
      const servers = () => execFileSync('ps', ['-axww', '-o', 'args='], { encoding: 'utf8' })
        .split('\n').filter((line) => line.includes('--mcp') && line.includes(project));
      const index = path.join(home, '.nervura', 'indexes', fs.readdirSync(path.join(home, '.nervura', 'indexes'))[0]!);
      expect(fs.existsSync(path.join(index, 'daemon.pid'))).toBe(!('CODEGRAPH_NO_DAEMON' in extra));
      // What a killed server leaves.
      const socket = path.join(temp, 'nervura-0123456789abcdef.sock');
      spawnSync(process.execPath, ['-e', `require('net').createServer().listen(${JSON.stringify(socket)}, () => process.kill(process.pid, 'SIGKILL'))`]);
      expect(fs.existsSync(socket)).toBe(true);

      const done = run('uninstall', '--yes');
      expect(done.status, done.stderr).toBe(0);
      expect(done.stdout).toContain('claude plugin uninstall nervura');
      // The session is still open, and must not bring anything back.
      const after = await ask();
      if (!('CODEGRAPH_NO_DAEMON' in extra)) {
        expect(after).toContain('No Nervura project is loaded');
        expect(after).not.toContain('"error"');
      }
      await new Promise((resolve) => setTimeout(resolve, 10_000));
      expect([tree(home), tree(temp), tree(project)]).toEqual(before);
      for (const child of sessions) child.stdin!.end(); // the host closes
      for (let i = 0; i < 100 && servers().length > 0; i++) await new Promise((resolve) => setTimeout(resolve, 100));
      expect(servers()).toEqual([]);
      expect([tree(home), tree(temp), tree(project)]).toEqual(before);
    },
  );

  it.each([false, true])('removes nothing while a server is stuck, and names it (project moved: %s)', async (moved) => {
    // A path ps escapes when the terminal has no language set.
    project = path.join(base, 'A\u00e7\u00e3o');
    fs.mkdirSync(project);
    fs.writeFileSync(path.join(project, 'a.ts'), 'export function here() {}\n');
    for (const name of ['LANG', 'LC_ALL', 'LC_CTYPE']) delete env[name];
    run('init', '--yes', project);
    await (await session())();
    const index = path.join(home, '.nervura', 'indexes', fs.readdirSync(path.join(home, '.nervura', 'indexes'))[0]!);
    const { pid } = JSON.parse(fs.readFileSync(path.join(index, 'daemon.pid'), 'utf8')) as { pid: number };
    process.kill(pid, 'SIGSTOP');
    if (moved) {
      fs.renameSync(project, `${project}-moved`);
      fs.symlinkSync(`${project}-moved`, project);
    }
    try {
      const refused = run('uninstall', '--yes');
      expect(refused.status).toBe(1);
      expect(refused.stderr).toContain(String(pid));
      expect(fs.existsSync(path.join(index, 'codegraph.db'))).toBe(true);
    } finally {
      process.kill(pid, 'SIGKILL');
    }
    expect(run('uninstall', '--yes').status).toBe(0);
    expect(tree(home)).toEqual([]);
  });

  it('leaves no server running when it takes so long that the session starts another', async () => {
    run('init', '--yes', project);
    const ask = await session();
    await ask();
    // A git that takes longer than a session waits before it tries again.
    const bin = path.join(base, 'bin');
    fs.mkdirSync(bin);
    const git = execFileSync('which', ['git'], { encoding: 'utf8' }).trim();
    fs.writeFileSync(path.join(bin, 'git'), `#!/bin/sh\nsleep 7\nexec ${git} "$@"\n`, { mode: 0o755 });
    const slow = spawn(process.execPath, [BIN, 'uninstall', '--yes'], { env: { ...env, PATH: `${bin}:${env.PATH}` }, stdio: 'ignore' });
    const exit = new Promise((resolve) => slow.on('exit', resolve));
    while (slow.exitCode === null) {
      await ask();
      await new Promise((resolve) => setTimeout(resolve, 300));
    }
    expect(await exit).toBe(0);
    for (const child of sessions) child.stdin!.end();
    const servers = () => execFileSync('ps', ['-axww', '-o', 'args='], { encoding: 'utf8' }).split('\n').filter((line) => line.includes('--mcp') && line.includes(project));
    for (let i = 0; i < 100 && servers().length > 0; i++) await new Promise((resolve) => setTimeout(resolve, 100));
    expect(servers()).toEqual([]);
    expect(tree(home)).toEqual([]);
  });

  it('lets no server start while it deletes the index', async () => {
    run('init', '--yes', project);
    const index = path.join(home, '.nervura', 'indexes', fs.readdirSync(path.join(home, '.nervura', 'indexes'))[0]!);
    // Enough files that the delete takes a while, wherever in it the lock goes.
    for (let i = 0; i < 5000; i++) fs.writeFileSync(path.join(index, `filler-${i}`), '');
    // Git is asked for the hooks after the servers are stopped, right before the delete.
    const bin = path.join(base, 'bin');
    const reached = path.join(base, 'reached');
    fs.mkdirSync(bin);
    const git = execFileSync('which', ['git'], { encoding: 'utf8' }).trim();
    fs.writeFileSync(path.join(bin, 'git'), `#!/bin/sh\ntouch ${reached}\nsleep 1\nexec ${git} "$@"\n`, { mode: 0o755 });
    // What the server a session launches does, over and over until the index is gone.
    const starter = spawn(process.execPath, ['-e', `
      const fs = require('fs');
      const [dist, project, index, reached] = process.argv.slice(1);
      const { Daemon, tryAcquireDaemonLock } = require(dist + '/mcp/daemon.js');
      (async () => {
        while (!fs.existsSync(reached)) await new Promise((resolve) => setTimeout(resolve, 5));
        let refused = 0;
        while (fs.existsSync(index)) {
          try {
            if (tryAcquireDaemonLock(project).kind !== 'acquired') continue;
            await new Daemon(project).start();
            console.log('started');
            return;
          } catch {
            refused++;
            fs.rmSync(index + '/daemon.pid', { force: true });
          }
        }
        console.log(refused > 0 ? 'refused' : 'never tried');
        process.exit(0);
      })();
    `, path.dirname(path.dirname(BIN)), project, index, reached], { env, stdio: ['ignore', 'pipe', 'ignore'] });
    sessions.push(starter);
    let outcome = '';
    starter.stdout!.on('data', (chunk) => { outcome += chunk; });
    const done = spawn(process.execPath, [BIN, 'uninstall', '--yes'], { env: { ...env, PATH: `${bin}:${env.PATH}` }, stdio: ['ignore', 'ignore', 'pipe'] });
    let errors = '';
    done.stderr!.on('data', (chunk) => { errors += chunk; });
    const status = await new Promise((resolve) => done.on('close', resolve));
    for (let i = 0; i < 100 && !outcome; i++) await new Promise((resolve) => setTimeout(resolve, 100));
    expect({ status, errors, outcome }).toEqual({ status: 0, errors: '', outcome: 'refused\n' });
    expect(tree(home)).toEqual([]);
  });

  it('is not undone by a command that was starting when the folder went', () => {
    const store = path.join(home, '.nervura');
    const cache = path.join(store, 'compile-cache');
    // The folder goes right after the command has seen it.
    const preload = path.join(base, 'preload.js');
    fs.writeFileSync(preload, `
      const fs = require('fs');
      const exists = fs.existsSync;
      fs.existsSync = (file) => {
        const found = exists(file);
        if (file === ${JSON.stringify(store)} && found && process.env.GOES) fs.renameSync(file, ${JSON.stringify(path.join(base, 'gone'))});
        return found;
      };
    `);
    const version = (extra: NodeJS.ProcessEnv) => spawnSync(process.execPath, [BIN, 'version'], { env: { ...env, NODE_OPTIONS: `--require ${preload}`, ...extra }, encoding: 'utf8' });
    run('init', '--yes', project);
    expect(version({}).status).toBe(0);
    expect(fs.readdirSync(cache)).not.toEqual([]); // the cache still works
    expect(version({ GOES: '1' }).status).toBe(0);
    expect(fs.existsSync(path.join(base, 'gone', 'indexes'))).toBe(true);
    expect(tree(home)).toEqual([]);
  });

  it.each([true, false])('removes what an uninstall cut off during the delete left (set up again since: %s)', (again) => {
    run('init', '--yes', project);
    fs.renameSync(path.join(home, '.nervura'), path.join(home, '.nervura-removing'));
    if (again) run('init', '--yes', project);
    const done = run('uninstall', '--yes');
    expect(done.status, done.stderr).toBe(0);
    expect(done.stdout).toContain('Nervura is removed.');
    expect(tree(home)).toEqual([]);
  });

  it('finishes when it is run again after an interruption', async () => {
    run('init', '--yes', project);
    installGitSyncHook(project);
    const bin = path.join(base, 'bin');
    fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin, 'git'), '#!/bin/sh\nsleep 3\n', { mode: 0o755 });
    const cut = spawn(process.execPath, [BIN, 'uninstall', '--yes'], { env: { ...env, PATH: `${bin}:${env.PATH}` }, stdio: 'ignore', detached: true });
    const exit = new Promise((resolve) => cut.on('exit', resolve));
    await new Promise((resolve) => setTimeout(resolve, 1500));
    process.kill(-cut.pid!, 'SIGKILL'); // the command runs in a child of its own
    await exit;
    expect(run('uninstall', '--yes').status).toBe(0);
    expect(tree(home)).toEqual([]);
    expect(fs.readdirSync(path.join(project, '.git', 'hooks')).filter((hook) => !hook.endsWith('.sample'))).toEqual([]);
  });

  it('lets an open session answer again as soon as the project is indexed again', async () => {
    run('init', '--yes', project);
    const ask = await session();
    await ask();
    expect(run('uninstall', '--yes').status).toBe(0);
    for (let i = 0; i < 3; i++) await ask();
    run('init', '--yes', project);
    expect(await ask()).toContain('function here');
  });

  it('removes nothing while a project is being indexed', () => {
    run('init', '--yes', project);
    const index = path.join(home, '.nervura', 'indexes', fs.readdirSync(path.join(home, '.nervura', 'indexes'))[0]!);
    fs.writeFileSync(path.join(index, 'rebuild.pid'), JSON.stringify({ pid: process.pid, mode: 'rebuild', startedAt: Date.now(), ready: false }));
    const refused = run('uninstall', '--yes');
    expect(refused.status).toBe(1);
    expect(refused.stderr).toContain('is being indexed');
    expect(refused.stderr).toContain(`process ${process.pid}`);
    expect(fs.existsSync(path.join(index, 'codegraph.db'))).toBe(true);
  });

  it('removes the index of a project that was moved, with a link left in its place', async () => {
    run('init', '--yes', project);
    installGitSyncHook(project);
    await (await session())();
    const moved = path.join(base, 'moved');
    fs.renameSync(project, moved);
    fs.symlinkSync(moved, project);
    const done = run('uninstall', '--yes');
    expect(done.status, done.stderr).toBe(0);
    expect(tree(home)).toEqual([]);
    expect(fs.readdirSync(path.join(moved, '.git', 'hooks')).filter((hook) => !hook.endsWith('.sample'))).toEqual([]);
  });

  it('names a project whose git hooks it could not change', () => {
    run('init', '--yes', project);
    const hook = path.join(project, '.git', 'hooks', 'post-commit');
    fs.mkdirSync(path.dirname(hook), { recursive: true });
    fs.writeFileSync(hook, '#!/bin/sh\necho mine\n');
    installGitSyncHook(project);
    fs.chmodSync(hook, 0o444);
    const done = run('uninstall', '--yes');
    expect(done.stdout + done.stderr).toContain(`The git hooks of ${project} could not be checked or changed`);
    expect(tree(home)).toEqual([]);
  });

  it('names a project whose git hooks it could not look for, because git is missing', () => {
    run('init', '--yes', project);
    installGitSyncHook(project);
    const done = spawnSync(process.execPath, [BIN, 'uninstall', '--yes'], { env: { ...env, PATH: base }, encoding: 'utf8', timeout: 60_000 });
    expect(done.stdout + done.stderr).toContain(`The git hooks of ${project} could not be checked or changed`);
    expect(tree(home)).toEqual([]);
  });

  it('names a project that is gone, and prints no control character from its name', () => {
    const odd = path.join(base, 'odd\u001b[2K');
    fs.mkdirSync(odd);
    fs.writeFileSync(path.join(odd, 'a.ts'), 'export function a() {}\n');
    run('init', '--yes', odd);
    fs.renameSync(odd, path.join(base, 'elsewhere'));
    const done = run('uninstall', '--yes');
    expect(done.stdout + done.stderr).toContain(`The git hooks of ${fs.realpathSync(base)}/odd?[2K could not be checked or changed`);
    expect(done.stdout + done.stderr).not.toContain('odd\u001b');
    expect(tree(home)).toEqual([]);
  });

  it('asks first, and removes nothing without an answer', () => {
    run('init', '--yes', project);
    expect(run('uninstall').stdout).not.toContain('note');
    expect(run('note', 'add', 'here', 'Says where.', '--path', project).status).toBe(0);
    expect(run('note', 'add', '--project', 'Use pnpm.', '--path', project).status).toBe(0);
    const refused = run('uninstall');
    expect(refused.status).toBe(1);
    expect(refused.stdout).toContain(project);
    expect(refused.stdout).toContain('2 notes');
    expect(fs.existsSync(path.join(home, '.nervura', 'indexes'))).toBe(true);
    expect(run('note', 'list', '--path', project).stdout.trim().split('\n')).toHaveLength(2);
    expect(run('uninstall', '--yes').status).toBe(0);
    expect(tree(home)).toEqual([]);
  });

  it('leaves the notes when only the index goes, and still lists and removes them', () => {
    run('init', '--yes', project);
    // Written right after an edit the index has not seen.
    const file = path.join(project, fs.readdirSync(project).find((name) => name.endsWith('.ts'))!);
    fs.writeFileSync(file, `// one\n// two\n${fs.readFileSync(file, 'utf8')}`);
    expect(run('note', 'add', 'here', 'Says where.', '--path', project).status).toBe(0);
    run('sync', project);
    expect(run('note', 'list', '--path', project).stdout).not.toContain('check again');
    expect(run('uninit', '--force', project).stdout).toContain('1 note stays');
    expect(run('note', 'add', '--project', 'Use pnpm.', '--path', project).status).toBe(0);
    const listed = run('note', 'list', '--path', project).stdout;
    expect(listed).toMatch(/Use pnpm[^]*Says where[^]*no index here/);
    for (const [, id] of listed.matchAll(/note ([0-9a-f]{8})/g)) expect(run('note', 'remove', id!, '--path', project).status).toBe(0);
    expect(run('note', 'list', '--path', project).stdout).toBe('No notes.\n');
  });

  it('keeps the folder a link of the user led to, and says where it is', () => {
    const elsewhere = path.join(base, 'elsewhere');
    const photo = path.join(elsewhere, 'indexes', 'photos', 'v');
    fs.mkdirSync(path.dirname(photo), { recursive: true });
    fs.writeFileSync(photo, 'mine');
    fs.symlinkSync(elsewhere, path.join(home, '.nervura'));
    run('init', '--yes', project);
    const done = run('uninstall', '--yes');
    expect(done.stdout + done.stderr).toContain(elsewhere);
    expect(tree(home)).toEqual([]);
    expect(fs.readFileSync(photo, 'utf8')).toBe('mine');
  });

  it('works without a temp folder', () => {
    run('init', '--yes', project);
    fs.rmSync(temp, { recursive: true });
    expect(run('uninstall', '--yes').status).toBe(0);
    expect(tree(home)).toEqual([]);
  });

  it('has nothing to do twice', () => {
    run('init', '--yes', project);
    expect(run('uninstall', '--yes').status).toBe(0);
    expect(run('uninstall', '--yes').stdout).toContain('nothing to remove');
    expect(tree(home)).toEqual([]);
  });
});
