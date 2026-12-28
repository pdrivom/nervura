/**
 * The plugin folder: one version everywhere, and a launcher that runs only the
 * release it is pinned to.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { createHash } from 'crypto';
import { execFileSync, spawn, spawnSync } from 'child_process';

const ROOT = path.join(__dirname, '..');
const json = (file: string) => JSON.parse(fs.readFileSync(path.join(ROOT, file), 'utf8'));

describe('plugin manifests', () => {
  it('carry the package version and the plugin folder', () => {
    const { version } = json('package.json');
    for (const file of ['plugin/plugin.json', 'plugin/.claude-plugin/plugin.json', 'plugin/.codex-plugin/plugin.json']) {
      expect(json(file)).toMatchObject({ name: 'nervura', version });
    }
    expect(json('.claude-plugin/marketplace.json').plugins[0].source).toBe('./plugin');
    expect(json('.agents/plugins/marketplace.json').plugins[0].source.path).toBe('./plugin');
  });

  it('ships the same leaf in both clients and a working setup entry point', () => {
    const codex = json('plugin/.codex-plugin/plugin.json');
    const claude = json('plugin/.claude-plugin/plugin.json');
    const listing = json('.claude-plugin/marketplace.json').plugins[0];
    expect(listing.author).toEqual(claude.author);
    expect(json('plugin/plugin.json').author).toEqual(claude.author);
    expect(listing).not.toHaveProperty('icon');
    expect(codex.interface.logo).toBe(claude.icon);
    expect(codex.interface.composerIcon).toBe(claude.icon);
    expect(fs.readFileSync(path.join(ROOT, 'plugin', claude.icon))).toEqual(fs.readFileSync(path.join(ROOT, 'assets/brand/icon.png')));
    const setup = path.join(ROOT, 'plugin', codex.onboardingSkill);
    expect(fs.existsSync(setup)).toBe(true);
    for (const skill of [path.dirname(setup), path.join(ROOT, 'plugin/skills/history')]) {
      expect(fs.readFileSync(path.join(skill, 'SKILL.md'), 'utf8')).toContain('disable-model-invocation: true');
      const ui = fs.readFileSync(path.join(skill, 'agents/openai.yaml'), 'utf8');
      expect(ui).toContain('allow_implicit_invocation: false');
      for (const field of ['icon_small', 'icon_large']) {
        expect(ui).toContain(`${field}: "./assets/icon.png"`);
      }
      expect(fs.readFileSync(path.join(skill, 'assets/icon.png'))).toEqual(fs.readFileSync(path.join(ROOT, 'plugin', claude.icon)));
    }
    expect(json('plugin/mcp.json').mcpServers.nervura.command).toBe('./bin/nervura');
  });

  it('register the tool and session hooks for Claude Code and Codex', () => {
    const claude = json('plugin/hooks/hooks.json').hooks;
    // Codex would read hooks/hooks.json as well, but its manifest names a file of its own: it has no `if` and no `args`.
    expect(json('plugin/.codex-plugin/plugin.json').hooks).toBe('./hooks/codex.json');
    const codex = json('plugin/hooks/codex.json').hooks;
    expect(Object.keys(claude)).toEqual(['PostToolUse', 'SessionStart', 'UserPromptSubmit', 'Stop']);
    expect(Object.keys(codex)).toEqual(['PostToolUse', 'SessionStart', 'UserPromptSubmit', 'Stop']);
    expect(codex.Stop).toEqual([{ hooks: [{ type: 'command', command: '"${PLUGIN_ROOT}/bin/nervura" grep-hook stop codex', timeout: 5 }] }]);
    const handlers = [...claude.PostToolUse, ...claude.SessionStart, ...claude.UserPromptSubmit, ...claude.Stop].flatMap((group: { matcher?: string; hooks: object[] }) => group.hooks.map((hook) => ({ matcher: group.matcher, ...hook })));
    expect(handlers.map((hook: { matcher?: string; if?: string; args: string[] }) => [hook.matcher, hook.if, ...hook.args])).toEqual([
      ['Bash', 'Bash(grep *)', 'grep-hook', 'grep'],
      ['Bash', 'Bash(rg *)', 'grep-hook', 'rg'],
      ['Bash', 'Bash(git grep *)', 'grep-hook', 'git'],
      ['Bash', 'Bash(cat *)', 'grep-hook', 'cat'],
      ['Bash', 'Bash(nl *)', 'grep-hook', 'nl'],
      ['Bash', 'Bash(sed *)', 'grep-hook', 'sed'],
      ['Bash', 'Bash(head *)', 'grep-hook', 'head'],
      ['Bash', 'Bash(tail *)', 'grep-hook', 'tail'],
      ['Grep', undefined, 'grep-hook'],
      ['Read', undefined, 'grep-hook', 'read'],
      ['Edit|Write', undefined, 'grep-hook', 'edit'],
      ['startup|resume|clear|compact', undefined, 'grep-hook', 'session'],
      [undefined, undefined, 'grep-hook', 'prompt'],
      [undefined, undefined, 'grep-hook', 'stop'],
    ]);
    for (const hook of handlers) expect(hook).toMatchObject({ type: 'command', command: '${CLAUDE_PLUGIN_ROOT}/bin/nervura', timeout: 5 });
    expect(codex.PostToolUse).toEqual([
      { matcher: '^Bash$', hooks: [{ type: 'command', command: '"${PLUGIN_ROOT}/bin/nervura" grep-hook', timeout: 5 }] },
      { matcher: '^apply_patch$', hooks: [{ type: 'command', command: '"${PLUGIN_ROOT}/bin/nervura" grep-hook edit', timeout: 5 }] },
    ]);
    // Codex puts no plugin on the PATH, so the text names the program by its place.
    expect(codex.SessionStart).toEqual([{ matcher: 'startup|resume|clear|compact', hooks: [{ type: 'command', command: '"${PLUGIN_ROOT}/bin/nervura" grep-hook session "${PLUGIN_ROOT}/bin/nervura"', timeout: 5 }] }]);
    expect(codex.UserPromptSubmit).toEqual([{ hooks: [{ type: 'command', command: '"${PLUGIN_ROOT}/bin/nervura" grep-hook prompt', timeout: 5 }] }]);
  });
});

describe.runIf(process.platform !== 'win32')('plugin launcher', () => {
  const name = `nervura-${process.platform}-${process.arch}`;
  let temp: string;
  let env: NodeJS.ProcessEnv;

  beforeEach(() => {
    temp = fs.mkdtempSync(path.join(os.tmpdir(), 'nervura-plugin-'));
    fs.cpSync(path.join(ROOT, 'plugin'), path.join(temp, 'plugin'), { recursive: true });
    const bin = path.join(temp, 'release', name, 'bin');
    fs.mkdirSync(bin, { recursive: true });
    fs.writeFileSync(path.join(bin, 'nervura'), '#!/bin/sh\necho "ran $*"\n', { mode: 0o755 });
    execFileSync('tar', ['-czf', `${name}.tar.gz`, name], { cwd: path.join(temp, 'release') });
    env = { ...process.env, HOME: path.join(temp, 'home'), NERVURA_DOWNLOAD_BASE: `file://${temp}/release` };
    fs.mkdirSync(env.HOME!);
  });

  afterEach(() => {
    fs.rmSync(temp, { recursive: true, force: true });
  });

  const launcher = () => path.join(temp, 'plugin', 'bin', 'nervura');
  function pin(sha: string): void {
    fs.writeFileSync(path.join(temp, 'plugin', 'runtime.sha256'), `${sha}  ${name}.tar.gz\n`);
  }
  function realSha(): string {
    return createHash('sha256').update(fs.readFileSync(path.join(temp, 'release', `${name}.tar.gz`))).digest('hex');
  }

  it('downloads the pinned release once and passes its arguments on', () => {
    pin(realSha());
    const first = spawnSync(launcher(), ['serve', 'a b'], { env, encoding: 'utf8' });
    expect(first.stdout).toBe('ran serve a b\n');
    const again = spawnSync(launcher(), ['status'], { env: { ...env, NERVURA_DOWNLOAD_BASE: 'file:///nowhere' }, encoding: 'utf8' });
    expect(again.stdout).toBe('ran status\n');
  });

  it('uses the signed-in GitHub CLI only for a missing default release and still checks the pin', () => {
    const shim = path.join(temp, 'shim');
    fs.mkdirSync(shim);
    fs.writeFileSync(path.join(shim, 'curl'), '#!/bin/sh\nprintf 404\nexit 22\n', { mode: 0o755 });
    fs.writeFileSync(path.join(shim, 'gh'), `#!/bin/sh
echo "$@" > "$HOME/request"
cp "$HOME/../release/${name}.tar.gz" "$9"
`, { mode: 0o755 });
    env.PATH = shim + path.delimiter + env.PATH;
    pin('0'.repeat(64));
    const run = () => spawnSync(launcher(), ['status'], { env, encoding: 'utf8' });
    expect(run().status).not.toBe(0);
    expect(fs.existsSync(path.join(env.HOME!, 'request'))).toBe(false);
    delete env.NERVURA_DOWNLOAD_BASE;
    expect(run().stderr).toContain('does not match');
    const request = fs.readFileSync(path.join(env.HOME!, 'request'), 'utf8');
    expect(request).toContain(`release download v${json('package.json').version} --repo github.com/pdrivom/nervura --pattern ${name}.tar.gz --output`);
    pin(realSha());
    expect(run().stdout).toBe('ran status\n');
  });

  it('verifies a bundled archive before running it offline', () => {
    const sha = realSha();
    fs.renameSync(path.join(temp, 'release'), path.join(temp, 'plugin', 'runtime'));
    pin('0'.repeat(64));
    expect(spawnSync(launcher(), ['status'], { env, encoding: 'utf8' }).stderr).toContain('does not match');
    pin(sha);
    expect(execFileSync(launcher(), ['status'], { env, encoding: 'utf8' })).toBe('ran status\n');
  });

  it('starts for a file read or edited only when other files call into it', () => {
    pin(realSha());
    spawnSync(launcher(), ['serve'], { env });
    const hook = (input: object, program?: string, extra: NodeJS.ProcessEnv = {}) =>
      spawnSync(launcher(), ['grep-hook', ...(program ? [program] : [])], { env: { ...env, ...extra }, encoding: 'utf8', input: JSON.stringify(input) }).stdout.trim();
    const read = (file: string, content = '') => ({ cwd: '/work/shop', tool_name: 'Read', tool_input: { file_path: file }, tool_response: { file: { content } } });
    const patch = { cwd: '/work/shop', tool_name: 'apply_patch', tool_input: { command: '*** Begin Patch\n*** Update File: src/a.ts\n' } };
    expect(hook(read('/work/shop/src/a.ts'), 'read')).toBe('');
    const index = path.join(env.HOME!, '.nervura', 'indexes', 'shop-1');
    fs.mkdirSync(index, { recursive: true });
    fs.writeFileSync(path.join(index, 'project'), '/work/shop');
    expect(hook(read('/work/shop/src/a.ts'), 'read')).toBe('');
    fs.writeFileSync(path.join(index, 'called-files'), 'a.ts\n[id].tsx\n');
    expect(hook(read('/work/shop/src/a.ts'), 'read')).toBe('ran grep-hook read');
    expect(hook(read('/work/shop/src/[id].tsx'), 'read')).toBe('ran grep-hook read');
    expect(hook(patch, 'edit')).toBe('ran grep-hook edit');
    const shell = (command: string) => ({ cwd: '/work/shop', tool_name: 'Bash', tool_input: { command }, tool_response: 'x' });
    expect(hook(shell('sed -n 1,9p src/a.ts'), 'sed')).toBe('ran grep-hook sed');
    expect(hook(shell('sed -n 1,9p src/a.ts'))).toBe('ran grep-hook');
    expect(hook(shell('npm test src/a.ts'))).toBe('');
    // Another file, one only named in what was printed, another project, and the switch.
    expect(hook(read('/work/shop/src/data.ts'), 'read')).toBe('');
    expect(hook(read('/work/shop/src/b.ts', 'see a.ts'), 'read')).toBe('');
    expect(hook({ ...read('/work/other/src/a.ts'), cwd: '/work/other' }, 'read')).toBe('');
    expect(hook(read('/work/shop/src/a.ts'), 'read', { NERVURA_NO_IMPACT: '1' })).toBe('');
    expect(hook(patch, 'edit', { NERVURA_NO_IMPACT: '1' })).toBe('');
    // A list that is a link, or in a folder others can write to, is not read.
    fs.renameSync(path.join(index, 'called-files'), path.join(temp, 'list'));
    fs.symlinkSync(path.join(temp, 'list'), path.join(index, 'called-files'));
    expect(hook(patch, 'edit')).toBe('');
    fs.unlinkSync(path.join(index, 'called-files'));
    fs.renameSync(path.join(temp, 'list'), path.join(index, 'called-files'));
    expect(hook(patch, 'edit')).toBe('ran grep-hook edit');
    fs.chmodSync(path.join(env.HOME!, '.nervura', 'indexes'), 0o777);
    expect(hook(patch, 'edit')).toBe('');
  });

  it('never downloads for the hook, and says nothing', () => {
    pin(realSha());
    const hook = (extra: NodeJS.ProcessEnv = {}, input = '{"tool_input":{"command":"grep -rn total src"}}', program = 'grep') => {
      const { status, stdout, stderr } = spawnSync(launcher(), ['grep-hook', program], { env: { ...env, ...extra }, encoding: 'utf8', input });
      return { status, stdout, stderr };
    };
    const silent = { status: 0, stdout: '', stderr: '' };
    expect(hook()).toEqual(silent);
    expect(fs.readdirSync(env.HOME!)).toEqual([]);
    // Whatever else stops the launcher is silent too: here, a system it does not know.
    const shim = path.join(temp, 'shim');
    fs.mkdirSync(shim);
    fs.writeFileSync(path.join(shim, 'uname'), '#!/bin/sh\necho Other\n', { mode: 0o755 });
    expect(hook({ PATH: `${shim}:${env.PATH}` })).toEqual(silent);
    spawnSync(launcher(), ['serve'], { env });
    expect(hook()).toEqual({ ...silent, stdout: 'ran grep-hook grep\n' });
    // A command that searches nothing never starts the program, nor does a hook that is off.
    expect(hook({}, '{"tool_input":{"command":"npm test"}}')).toEqual(silent);
    expect(hook({ CODEGRAPH_NO_GREP_HOOK: '1' })).toEqual(silent);
    // Without a note or session, neither a file read, whatever is in the file, nor a new session, prompt or stop starts it.
    const read = '{"tool_name":"Read","tool_input":{"file_path":"/p/a.ts"},"tool_response":{"file":{"content":"grep x"}}}';
    expect([hook({}, read, 'read'), hook({}, '{}', 'session'), hook({}, '{}', 'prompt'), hook({}, '{}', 'stop')]).toEqual([silent, silent, silent, silent]);
    const history = path.join(env.HOME!, '.nervura', 'history');
    fs.mkdirSync(history);
    expect(hook({}, '{}', 'stop')).toEqual({ ...silent, stdout: 'ran grep-hook stop\n' });
    // A session's start imports what an earlier stop could not.
    expect(hook({}, '{}', 'session')).toEqual({ ...silent, stdout: 'ran grep-hook session\n' });
    fs.rmdirSync(history);
    const notes = path.join(env.HOME!, '.nervura', 'notes');
    fs.mkdirSync(notes);
    fs.writeFileSync(path.join(notes, 'p.jsonl'), '{"id":"1","text":"on the project"}\n');
    expect([hook({}, read, 'read'), hook({}, '{}', 'session'), hook({}, '{}', 'prompt'), hook({}, '{}', 'stop')]).toEqual([silent, { ...silent, stdout: 'ran grep-hook session\n' }, { ...silent, stdout: 'ran grep-hook prompt\n' }, { ...silent, stdout: 'ran grep-hook stop\n' }]);
    fs.writeFileSync(path.join(notes, 'q.jsonl'), '{"id":"2","file":"src/b.ts"}\n{"id":"3","file":"src/a.ts"}\n');
    expect(hook({}, read, 'read')).toEqual({ ...silent, stdout: 'ran grep-hook read\n' });
    expect(hook({}, read.replace('a.ts', 'c.ts'), 'read')).toEqual(silent);
    // A new session is told how to leave a first note, where there is an index.
    fs.rmSync(notes, { recursive: true });
    expect(hook({}, '{}', 'session')).toEqual(silent);
    fs.mkdirSync(path.join(env.HOME!, '.nervura', 'indexes'));
    expect(hook({}, '{}', 'session')).toEqual({ ...silent, stdout: 'ran grep-hook session\n' });
    fs.mkdirSync(notes);
    // A caller of the noted function, in a file of its own.
    fs.writeFileSync(path.join(notes, 'q.jsonl'), '{"id":"2","text":"x","date":"d","name":"parseToken","qualifiedName":"A::parseToken","file":"src/b.ts"}\n');
    expect(hook({}, read.replace('grep x', 'x\\nparseToken(y)'), 'read')).toEqual({ ...silent, stdout: 'ran grep-hook read\n' });
    expect(hook({}, read, 'read')).toEqual(silent);
    // The noted file, read in a part that does not name the function; and a name every call has as a key.
    expect(hook({}, read.replace('a.ts', 'b.ts'), 'read')).toEqual({ ...silent, stdout: 'ran grep-hook read\n' });
    fs.writeFileSync(path.join(notes, 'q.jsonl'), '{"id":"2","text":"x","date":"d","name":"content","qualifiedName":"content","file":"src/b.ts"}\n');
    expect(hook({}, read, 'read')).toEqual(silent);
    // Nor does the program itself fail aloud, such as one too old to know the hook.
    const runtime = path.join(env.HOME!, '.nervura', 'runtime');
    const installed = (fs.readdirSync(runtime, { recursive: true }) as string[]).find((file) => file.endsWith(path.join('bin', 'nervura')))!;
    fs.writeFileSync(path.join(runtime, installed), '#!/bin/sh\necho "error: unknown command" >&2\nexit 1\n');
    expect(hook()).toEqual(silent);
    // A store others can write to is not run, and is left for the server to repair.
    fs.chmodSync(path.join(env.HOME!, '.nervura', 'runtime'), 0o777);
    expect([hook(), hook({}, read, 'read'), hook({}, '{}', 'session')]).toEqual([silent, silent, silent]);
    expect(fs.statSync(path.join(env.HOME!, '.nervura', 'runtime')).mode & 0o777).toBe(0o777);
    fs.chmodSync(path.join(env.HOME!, '.nervura', 'runtime'), 0o700);
    // Writable notes dir or symlink/writable note file is ignored silently without deleting notes.
    fs.writeFileSync(runtime + '/' + installed, '#!/bin/sh\necho "ran $*"\n', { mode: 0o755 });
    const symlinkTarget = path.join(temp, 'outside-notes.jsonl');
    fs.writeFileSync(symlinkTarget, '{"id":"9","text":"x","date":"d","name":"symSecret","qualifiedName":"symSecret","file":"src/secret.ts"}\n');
    fs.symlinkSync(symlinkTarget, path.join(notes, 'sym.jsonl'));
    expect(hook({}, read.replace('a.ts', 'secret.ts'), 'read')).toEqual(silent);
    const writableNote = path.join(notes, 'writable.jsonl');
    fs.writeFileSync(writableNote, '{"id":"10","text":"x","date":"d","name":"symWritable","qualifiedName":"symWritable","file":"src/writable.ts"}\n', { mode: 0o666 });
    fs.chmodSync(writableNote, 0o666);
    expect(hook({}, read.replace('a.ts', 'writable.ts'), 'read')).toEqual(silent);
    fs.chmodSync(notes, 0o777);
    expect(hook({}, read.replace('grep x', 'x\\nparseToken(y)'), 'read')).toEqual(silent);
    expect(fs.existsSync(notes)).toBe(true);
    fs.chmodSync(notes, 0o700);
    // Symlinked notes/ or sessions/ directory is ignored silently for its events.
    const realNotes = path.join(temp, 'real-notes');
    fs.renameSync(notes, realNotes);
    fs.symlinkSync(realNotes, notes);
    expect(hook({}, read.replace('grep x', 'x\\nparseToken(y)'), 'read')).toEqual(silent);
    fs.unlinkSync(notes);
    fs.renameSync(realNotes, notes);
    const sessions = path.join(env.HOME!, '.nervura', 'sessions');
    const realSessions = path.join(temp, 'real-sessions');
    fs.mkdirSync(realSessions);
    fs.symlinkSync(realSessions, sessions);
    expect(hook({}, '{}', 'stop')).toEqual(silent);
    // A tampered sessions/ symlink does not suppress read note hooks.
    fs.writeFileSync(path.join(notes, 'ok.jsonl'), '{"id":"11","text":"x","date":"d","name":"parseToken","qualifiedName":"parseToken","file":"src/b.ts"}\n');
    expect(hook({}, read.replace('grep x', 'x\\nparseToken(y)'), 'read')).toEqual({ ...silent, stdout: 'ran grep-hook read\n' });
    fs.unlinkSync(sessions);
  });

  it('keeps other accounts out of the folders it runs the program from', () => {
    pin(realSha());
    const nervura = path.join(env.HOME!, '.nervura');
    const elsewhere = path.join(temp, 'elsewhere');
    const planted = path.join(elsewhere, json('package.json').version, name, 'bin');
    fs.mkdirSync(planted, { recursive: true });
    fs.mkdirSync(nervura);
    fs.symlinkSync(elsewhere, path.join(nervura, 'runtime'));
    fs.writeFileSync(path.join(planted, 'nervura'), '#!/bin/sh\necho planted\n', { mode: 0o755 });
    fs.chmodSync(nervura, 0o775);
    const run = spawnSync('sh', ['-c', 'umask 002; exec "$0" serve', launcher()], { env, encoding: 'utf8' });
    expect(run.stdout).toBe('ran serve\n');
    const store = path.join(nervura, 'runtime', json('package.json').version);
    expect(fs.existsSync(planted)).toBe(true); // the link went, not what it points to
    for (const dir of [nervura, path.dirname(store), store]) expect(fs.statSync(dir).mode & 0o022).toBe(0);
  });

  it('closes an open runtime folder on the first run', () => {
    pin(realSha());
    const store = path.join(env.HOME!, '.nervura', 'runtime');
    fs.mkdirSync(store, { recursive: true });
    for (const dir of [path.dirname(store), store]) fs.chmodSync(dir, 0o775);
    expect(spawnSync(launcher(), ['serve'], { env, encoding: 'utf8' }).stdout).toBe('ran serve\n');
    for (const dir of [path.dirname(store), store]) expect(fs.statSync(dir).mode & 0o022).toBe(0);
  });

  it('refuses a download that does not match, and one with no pin', () => {
    for (const sha of ['0'.repeat(64), '']) {
      pin(sha);
      const run = spawnSync(launcher(), ['serve'], { env, encoding: 'utf8' });
      expect(run.status).not.toBe(0);
      expect(run.stdout).toBe('');
    }
  });

  it('finishes the download when the host stops waiting for it', async () => {
    pin(realSha());
    const shim = path.join(temp, 'shim');
    fs.mkdirSync(shim);
    fs.writeFileSync(path.join(shim, 'curl'), `#!/bin/sh\ntouch '${temp}/started'\nsleep 1\nexec /usr/bin/curl "$@"\n`, { mode: 0o755 });
    const run = spawn(launcher(), ['serve'], { env: { ...env, PATH: `${shim}:${env.PATH}` }, stdio: 'ignore' });
    await vi.waitUntil(() => fs.existsSync(path.join(temp, 'started')), { timeout: 5000 });
    run.kill('SIGTERM');
    const app = path.join(env.HOME!, '.nervura', 'runtime', json('package.json').version, name, 'bin', 'nervura');
    await vi.waitUntil(() => fs.existsSync(app), { timeout: 10_000 });
  });

  it('leaves one copy when several sessions start at once', async () => {
    pin(realSha());
    const codes = await Promise.all(
      Array.from({ length: 5 }, () => new Promise((resolve) => {
        spawn(launcher(), ['serve'], { env, stdio: 'ignore' }).on('close', resolve);
      })),
    );
    expect(codes).toEqual([0, 0, 0, 0, 0]);
    const store = path.join(env.HOME!, '.nervura', 'runtime', json('package.json').version);
    expect(fs.readdirSync(store).filter((f) => f.startsWith('download.'))).toHaveLength(1);
  });
});
