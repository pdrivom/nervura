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
      await ask();
      await new Promise((resolve) => setTimeout(resolve, 10_000));
      expect([tree(home), tree(temp), tree(project)]).toEqual(before);
      for (const child of sessions) child.stdin!.end(); // the host closes
      for (let i = 0; i < 100 && servers().length > 0; i++) await new Promise((resolve) => setTimeout(resolve, 100));
      expect(servers()).toEqual([]);
      expect([tree(home), tree(temp), tree(project)]).toEqual(before);
    },
  );

  it('asks first, and removes nothing without an answer', () => {
    run('init', '--yes', project);
    const refused = run('uninstall');
    expect(refused.status).toBe(1);
    expect(refused.stdout).toContain(project);
    expect(fs.existsSync(path.join(home, '.nervura', 'indexes'))).toBe(true);
  });

  it('keeps the folder a link of the user led to, and says where it is', () => {
    const elsewhere = path.join(base, 'elsewhere');
    fs.mkdirSync(elsewhere);
    fs.symlinkSync(elsewhere, path.join(home, '.nervura'));
    run('init', '--yes', project);
    const done = run('uninstall', '--yes');
    expect(done.stdout + done.stderr).toContain(elsewhere);
    expect(tree(home)).toEqual([]);
    expect(fs.existsSync(elsewhere)).toBe(true);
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
