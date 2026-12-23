/**
 * What Nervura leaves on a machine: only `~/.nervura` and the git hooks `init`
 * says it installs. A CodeGraph install beside it, and an index folder that
 * came with the repository, are neither read nor changed.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { execFileSync, spawn } from 'child_process';
import { once } from 'events';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const BIN = path.resolve(__dirname, '../dist/bin/codegraph.js');
// Spelled once, and marked so scripts/rebrand.mjs cannot turn it into our own.
const UPSTREAM = '.codegraph'; // rebrand-keep
const UPSTREAM_HOOK = [
  '#!/bin/sh',
  '# >>> codegraph sync hook >>>', // rebrand-keep
  '( codegraph sync >/dev/null 2>&1 & )', // rebrand-keep
  '# <<< codegraph sync hook <<<', // rebrand-keep
  '',
].join('\n');

/** Every path under `root`, with a hash of each file's bytes. */
function snapshot(root: string, rel = ''): Map<string, string> {
  const seen = new Map<string, string>();
  for (const entry of fs.readdirSync(path.join(root, rel), { withFileTypes: true })) {
    const name = path.join(rel, entry.name);
    if (entry.isDirectory()) {
      seen.set(name, 'dir');
      for (const [k, v] of snapshot(root, name)) seen.set(k, v);
    } else if (!entry.isFile()) {
      seen.set(name, 'socket or link');
    } else {
      seen.set(name, crypto.createHash('sha256').update(fs.readFileSync(path.join(root, name))).digest('hex'));
    }
  }
  return seen;
}

describe('beside a CodeGraph install', () => { // rebrand-keep
  let sandbox: string;

  beforeEach(() => {
    // A short path: the daemon's socket has to fit the system's limit of about 100 characters.
    sandbox = fs.mkdtempSync(path.join(process.platform === 'win32' ? os.tmpdir() : '/tmp', 'nv-'));
  });

  afterEach(() => {
    fs.rmSync(sandbox, { recursive: true, force: true });
  });

  it('init, callers, status and the daemon leave nothing in the project and change nothing of CodeGraph\'s', async () => { // rebrand-keep
    const files: Record<string, string> = {
      [`home/${UPSTREAM}/daemons/abc.json`]: '{"pid":1}',
      [`home/${UPSTREAM}/daemon.key`]: 'key',
      [`project/${UPSTREAM}/codegraph.db`]: 'not ours',
      // In a git repo the index's own ignore file is what hides it from the scan.
      [`project/${UPSTREAM}/.gitignore`]: '*\n',
      [`project/${UPSTREAM}/decoy.ts`]: 'export function ghost() { return hello(); }\n',
      // An index folder the repository brings: nothing of it is used or written through.
      'project/.nervura/codegraph.db': 'not a database',
      'outside.txt': 'not to be written',
      'project/a.ts': 'export function greet() { return hello(); }\nexport function hello() { return 1; }\n',
    };
    for (const [name, content] of Object.entries(files)) {
      fs.mkdirSync(path.join(sandbox, path.dirname(name)), { recursive: true });
      fs.writeFileSync(path.join(sandbox, name), content);
    }
    fs.mkdirSync(path.join(sandbox, 'tmp'));
    if (process.platform !== 'win32') {
      for (const name of ['errors.log', 'codegraph.lock', 'daemon.log', 'writer.pid']) {
        fs.symlinkSync(path.join(sandbox, 'outside.txt'), path.join(sandbox, 'project/.nervura', name));
      }
      // Fails to index, so its name goes in errors.log.
      fs.symlinkSync('/dev/null', path.join(sandbox, 'project/x\necho chosen #.ts'));
    }
    const project = path.join(sandbox, 'project');
    execFileSync('git', ['init', '-q'], { cwd: project });
    fs.writeFileSync(path.join(project, '.git', 'hooks', 'post-commit'), UPSTREAM_HOOK, { mode: 0o755 });
    const before = snapshot(sandbox);

    const env: NodeJS.ProcessEnv = {
      ...process.env,
      HOME: path.join(sandbox, 'home'),
      USERPROFILE: path.join(sandbox, 'home'),
      TMPDIR: path.join(sandbox, 'tmp'),
      TEMP: path.join(sandbox, 'tmp'),
      TMP: path.join(sandbox, 'tmp'),
      // Node's own cache of compiled code goes in the temp folder, not ours.
      NODE_DISABLE_COMPILE_CACHE: '1',
      // No watcher, so init also installs the git sync hooks.
      CODEGRAPH_NO_WATCH: '1',
      CODEGRAPH_DAEMON_IDLE_TIMEOUT_MS: '500',
    };
    delete env.CODEGRAPH_NO_DAEMON;
    const run = (...args: string[]): string =>
      execFileSync(process.execPath, [BIN, ...args], {
        cwd: project,
        env,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: 60_000,
      });

    run('init', '--yes');
    const indexes = path.join(sandbox, 'home/.nervura/indexes');
    const index = path.join(indexes, fs.readdirSync(indexes)[0]!);
    if (process.platform !== 'win32') {
      expect(fs.readFileSync(path.join(index, 'errors.log'), 'utf8')).toContain('x\\x0aecho chosen #.ts');
    }
    const callers = run('callers', 'hello');
    expect(callers).toContain('greet');
    expect(callers).not.toContain('ghost');
    expect(run('status')).toContain('Nervura');
    expect(fs.readFileSync(path.join(project, '.git', 'hooks', 'post-commit'), 'utf8')).toContain('nervura sync');

    const server = spawn(process.execPath, [BIN, 'serve', '--mcp'], { cwd: project, env });
    let output = '';
    server.stderr.resume();
    server.stdout.on('data', (chunk) => { output += chunk; });
    const send = (message: object): boolean => server.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
    const until = async (done: () => boolean): Promise<void> => {
      for (let waited = 0; !done(); waited += 25) {
        if (waited > 30_000) throw new Error(`timed out; server said: ${output}`);
        await new Promise((r) => setTimeout(r, 25));
      }
    };
    const daemonLock = path.join(index, 'daemon.pid');
    send({ id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05', capabilities: {}, rootUri: `file://${project}` } });
    await until(() => output.includes('"id":1') && fs.existsSync(daemonLock));
    send({ id: 2, method: 'tools/call', params: { name: 'nervura_explore', arguments: { query: 'greet hello' } } });
    await until(() => output.includes('"id":2'));
    const exited = once(server, 'exit');
    server.stdin.end();
    await exited;
    await until(() => !fs.existsSync(daemonLock));

    const after = snapshot(sandbox);
    for (const [name, hash] of before) {
      // The one shared file: our block goes in beside CodeGraph's, until uninit.
      if (!name.endsWith('post-commit')) expect(after.get(name), name).toBe(hash);
    }
    const own = [path.join('home', '.nervura'), path.join('project', '.git', 'hooks')];
    const stray = [...after.keys()].filter(
      (name) => !before.has(name) && !own.some((dir) => name === dir || name.startsWith(dir + path.sep)),
    );
    expect(stray).toEqual([]);

    run('uninit', '--force');
    const removed = snapshot(sandbox);
    for (const [name, hash] of before) expect(removed.get(name), name).toBe(hash);
    expect(fs.readFileSync(path.join(project, '.git', 'hooks', 'post-commit'), 'utf8')).toBe(UPSTREAM_HOOK);
    expect([...removed.keys()].filter((name) => !before.has(name) && !name.startsWith(path.join('home', '.nervura')))).toEqual([]);
  }, 90_000);
});
