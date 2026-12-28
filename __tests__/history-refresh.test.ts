/**
 * A turn one agent finished is there for the other one, through the commands both plugin manifests
 * run and the plugin's own launcher, and comes back by itself after whatever kept it out.
 * This runs the hooks directly. Whether a host has approved them is not something a test can show.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execFileSync, spawn } from 'child_process';
import { WASM_RUNTIME_FLAGS } from '../src/extraction/wasm-runtime-flags';
import { createDatabase } from '../src/db/sqlite-adapter';
import { shortHash } from '../src/sessions';

type Agent = 'claude' | 'codex';
const ROOT = path.resolve(__dirname, '..');
const PLUGIN = path.join(ROOT, 'plugin');
const EXCERPTS = 'Nervura history excerpts';
const other = (agent: Agent): Agent => (agent === 'claude' ? 'codex' : 'claude');
let home: string;

beforeEach(() => {
  home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'refresh-')));
  const { version } = JSON.parse(fs.readFileSync(path.join(PLUGIN, 'plugin.json'), 'utf8'));
  const name = `nervura-${process.platform}-${process.arch}`;
  const bin = path.join(home, '.nervura/runtime', version, name, 'bin');
  fs.mkdirSync(bin, { recursive: true, mode: 0o700 });
  const program = [process.execPath, ...WASM_RUNTIME_FLAGS, path.join(ROOT, 'dist/bin/codegraph.js')];
  fs.writeFileSync(path.join(bin, 'nervura'), `#!/bin/sh\nexec ${program.map((part) => `'${part}'`).join(' ')} "$@"\n`, { mode: 0o700 });
});
afterEach(() => fs.rmSync(home, { recursive: true, force: true }));

const environment = (extra: Record<string, string> = {}) => ({ ...process.env, HOME: home, USERPROFILE: home, ...extra });

function repository(name: string): string {
  const cwd = path.join(home, 'work', name);
  fs.mkdirSync(cwd, { recursive: true });
  execFileSync('git', ['init', '-q'], { cwd, env: environment() });
  return cwd;
}
function cli(cwd: string, args: string[], extra?: Record<string, string>) {
  return execFileSync(process.execPath, [...WASM_RUNTIME_FLAGS, path.join(ROOT, 'dist/bin/codegraph.js'), ...args], {
    cwd, env: environment(extra), encoding: 'utf8', stdio: 'pipe',
  });
}
const history = (cwd: string, ...args: string[]) => JSON.parse(cli(cwd, ['history', ...args, '--json']));
const status = (cwd: string) => history(cwd, 'auto', 'status');
function enabled(name: string): string {
  const cwd = repository(name);
  history(cwd, 'index');
  history(cwd, 'auto', 'on');
  return cwd;
}

/** The command a host runs for this event, read from its manifest and started as the host starts it. */
function start(agent: Agent, event: string, input: object, extra: Record<string, string> = {}) {
  const manifest = JSON.parse(fs.readFileSync(path.join(PLUGIN, 'hooks', agent === 'codex' ? 'codex.json' : 'hooks.json'), 'utf8'));
  const { command, args } = manifest.hooks[event][0].hooks[0] as { command: string; args?: string[] };
  const place = (text: string) => text.replaceAll('${CLAUDE_PLUGIN_ROOT}', PLUGIN).replaceAll('${PLUGIN_ROOT}', PLUGIN);
  const child = args
    ? spawn(place(command), args.map(place), { env: environment(extra), detached: true })
    : spawn('/bin/sh', ['-c', place(command)], { env: environment(extra), detached: true });
  let out = '';
  child.stdout.on('data', (chunk) => { out += chunk; });
  child.stdin.on('error', () => { /* it ended before it read this */ });
  child.stdin.end(JSON.stringify({ hook_event_name: event, ...input }));
  const done = new Promise<string>((resolve, reject) => child.on('close', (code, signal) => {
    if (signal === 'SIGKILL') return resolve('killed');
    return code === 0 ? resolve(out) : reject(new Error(`${event} ended with ${code}`));
  }));
  return { done, kill: () => process.kill(-child.pid!, 'SIGKILL') };
}
const hook = (agent: Agent, event: string, input: object, extra?: Record<string, string>) => start(agent, event, input, extra).done;
const ask = (agent: Agent, cwd: string, prompt: string, extra?: Record<string, string>) =>
  hook(agent, 'UserPromptSubmit', { cwd, prompt, session_id: `${agent}-asks` }, extra);

const at = '2026-01-02T03:04:05.000Z';
function records(agent: Agent, cwd: string, id: string, turns: [role: 'user' | 'assistant', text: string][]): object[] {
  if (agent === 'claude') return turns.map(([role, content]) => ({ type: role, cwd, sessionId: id, timestamp: at, message: { role, content } }));
  return [
    { type: 'session_meta', timestamp: at, payload: { cwd, id } },
    ...turns.map(([role, text]) => (role === 'user'
      ? { type: 'event_msg', timestamp: at, payload: { type: 'user_message', message: text } }
      : { type: 'response_item', timestamp: at, payload: { type: 'message', role, content: [{ type: 'output_text', text }] } })),
  ];
}
const transcriptOf = (agent: Agent, id: string) => path.join(home, agent === 'claude' ? '.claude/projects/demo' : '.codex/sessions/2026/01/02', `${id}.jsonl`);
function write(agent: Agent, cwd: string, id: string, ...turns: [role: 'user' | 'assistant', text: string][]): string {
  const file = transcriptOf(agent, id);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, records(agent, cwd, id, turns).map((r) => JSON.stringify(r) + '\n').join(''));
  return file;
}
const append = (file: string, agent: Agent, cwd: string, id: string, role: 'user' | 'assistant', text: string) =>
  fs.appendFileSync(file, JSON.stringify(records(agent, cwd, id, [[role, text]]).at(-1)) + '\n');
const stop = (agent: Agent, cwd: string, file: string | null, extra: object = {}, env?: Record<string, string>) =>
  hook(agent, 'Stop', { cwd, transcript_path: file, session_id: file ? path.basename(file, '.jsonl') : 'none', ...extra }, env);

const databaseOf = (cwd: string) => path.join(home, '.nervura/history', shortHash(cwd) + '.sqlite');
const pendingIn = (cwd: string): string[] => {
  const dir = databaseOf(cwd).replace(/\.sqlite$/, '.refresh');
  return fs.existsSync(dir) ? fs.readdirSync(dir).filter((name) => name.startsWith('pending-')).map((name) => path.join(dir, name)) : [];
};
function rows(cwd: string): { rowid: number; source: string; line: number; text: string; date: string }[] {
  const { db } = createDatabase(databaseOf(cwd), { readOnly: true });
  db.pragma('busy_timeout = 5000');
  try { return db.prepare('SELECT rowid,source,line,text,date FROM turns ORDER BY rowid').all(); } finally { db.close(); }
}
function change(cwd: string, to: object) {
  const [file] = pendingIn(cwd);
  fs.writeFileSync(file!, JSON.stringify({ ...JSON.parse(fs.readFileSync(file!, 'utf8')), ...to }));
}
const age = (cwd: string, ms: number) => change(cwd, { since: new Date(Date.now() - ms).toISOString() });
/** The history lock, as a live process holds it. */
function hold(cwd: string): () => void {
  const lock = databaseOf(cwd) + '.lock';
  fs.writeFileSync(lock, String(process.pid), { flag: 'wx' });
  return () => fs.unlinkSync(lock);
}
/** On a busy computer a hook can reach its own time limit. Then it is run again, and its limit stays what it is. */
async function repeat(run: () => Promise<string>, enough: (out: string) => boolean): Promise<string> {
  for (let tries = 1; ; tries++) {
    const out = await run();
    if (enough(out) || tries === 5) return out;
  }
}
async function until(check: () => boolean) {
  for (const end = Date.now() + 10_000; !check();) {
    if (Date.now() > end) throw new Error('It never came');
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

describe.runIf(process.platform !== 'win32')('a finished turn reaches the other agent', () => {
  it('in 14 repositories and both directions, and never another repository', async () => {
    const plain = Array.from({ length: 12 }, (_, i) => repository(`repo${i}`));
    const main = repository('main');
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'x'], { cwd: main, env: environment() });
    const linked = path.join(home, 'work/linked');
    execFileSync('git', ['worktree', 'add', '-q', linked], { cwd: main, env: environment() });
    const nested = repository('workspace/child'); // the folder around it is no repository
    // Written in one place, asked for in the other.
    const places = [...plain.map((cwd) => [cwd, cwd]), [linked, main], [nested, nested]] as [string, string][];
    const cases = places.flatMap(([from, to], i) => (['claude', 'codex'] as const).map((agent) => ({ from, to, agent, term: `zebra${agent}${i}quux` })));
    expect(cases).toHaveLength(28);
    for (const [, to] of places) { history(to, 'index'); history(to, 'auto', 'on'); }

    const queue = [...cases];
    await Promise.all(Array.from({ length: 4 }, async () => {
      for (let one = queue.shift(); one; one = queue.shift()) {
        const { from, to, agent, term } = one;
        const id = `session-${term}`;
        const file = write(agent, from, id, ['user', `Where does ${term} belong?`]);
        expect(await ask(other(agent), to, term)).not.toContain(EXCERPTS);
        expect(await repeat(() => stop(agent, from, file), () => rows(to).some((row) => row.text.includes(term)))).toBe('');
        expect(rows(to).filter((row) => row.text.includes(term))).toMatchObject([{ source: path.relative(home, file), line: agent === 'codex' ? 2 : 1 }]);
        const answer = await repeat(() => ask(other(agent), to, term), (out) => out.includes(EXCERPTS));
        expect(answer).toContain(EXCERPTS);
        expect(answer).toContain(`${agent} ${shortHash(id)}#${agent === 'codex' ? 2 : 1} user`);
        // The other agent's turn here may be on its way in at this moment, so only this one's is asked about.
        const own = `pending-${shortHash(`${agent}:${path.relative(home, file)}`)}-`;
        expect(pendingIn(to).filter((one) => path.basename(one).startsWith(own))).toEqual([]);
      }
    }));
    for (const { to, term } of cases) {
      for (const [, cwd] of places) if (cwd !== to) expect(JSON.stringify(rows(cwd))).not.toContain(term);
    }
    // A conversation held in the folder around a repository is not that repository's.
    const around = path.dirname(nested);
    await stop('claude', around, write('claude', around, 'around', ['user', 'ostrich parade']));
    expect(await ask('codex', nested, 'ostrich parade')).not.toContain(EXCERPTS);
  }, 180_000);

  it('only with consent, and with the hook on', async () => {
    const cwd = repository('quiet');
    const file = write('codex', cwd, 'one', ['user', 'walrus ledger']);
    await stop('codex', cwd, file);
    expect(fs.existsSync(path.join(home, '.nervura/history'))).toBe(false);
    fs.rmSync(file);
    history(cwd, 'index');
    write('codex', cwd, 'one', ['user', 'walrus ledger']);
    const release = hold(cwd);
    await stop('codex', cwd, file); // auto off: nothing is written down for later either
    release();
    expect(pendingIn(cwd)).toEqual([]);
    history(cwd, 'auto', 'on');
    await stop('codex', cwd, file, {}, { NERVURA_NO_CAPTURE: '1' });
    await stop('codex', cwd, file, {}, { CODEGRAPH_NO_GREP_HOOK: '1' });
    expect(rows(cwd)).toEqual([]);
    expect(status(cwd).agents.codex).toMatchObject({ hook: 'unknown', lastStop: null });
  }, 60_000);
});

describe.runIf(process.platform !== 'win32')('a turn that could not be imported', () => {
  for (const agent of ['claude', 'codex'] as const) {
    it(`by ${agent} because of a held lock comes with the other agent's next stop`, async () => {
      const cwd = enabled('app');
      const before = status(cwd).lastFullScan;
      const missed = write(agent, cwd, 'missed', ['user', 'crimson lantern']);
      const release = hold(cwd);
      expect(await stop(agent, cwd, missed)).toBe('');
      expect(pendingIn(cwd)).toHaveLength(1);
      expect(fs.statSync(pendingIn(cwd)[0]!).mode & 0o077).toBe(0);
      expect(fs.readFileSync(pendingIn(cwd)[0]!, 'utf8')).not.toMatch(/crimson|"cwd"|"session/i);
      const told = status(cwd); // answers while the lock is held
      expect(told).toMatchObject({ autoRecall: true, pending: { count: 1, reasons: { 'lock-contention': 1 } } });
      expect(told.agents[agent]).toMatchObject({ hook: 'observed', lastResult: 'lock-contention', lastRefresh: null });
      expect(told.agents[other(agent)]).toMatchObject({ hook: 'unknown', lastStop: null });
      expect(JSON.stringify(told)).not.toMatch(/missed|jsonl|refresh-/);
      release();

      const next = write(other(agent), cwd, 'next', ['user', 'silver compass']);
      await stop(other(agent), cwd, next);
      await stop(other(agent), cwd, next);
      expect(rows(cwd).map((row) => row.text).sort()).toEqual(['crimson lantern', 'silver compass']);
      expect(pendingIn(cwd)).toEqual([]);
      expect(await ask(other(agent), cwd, 'crimson lantern')).toContain(EXCERPTS);
      expect(status(cwd)).toMatchObject({ lastFullScan: before, pending: { count: 0 } });
      expect(status(cwd).agents[agent]).toMatchObject({ lastResult: 'imported' });
    }, 60_000);
  }

  it('comes at the next session start, never with a prompt', async () => {
    const cwd = enabled('app');
    const release = hold(cwd);
    await stop('codex', cwd, write('codex', cwd, 'missed', ['user', 'crimson lantern']));
    release();
    const bytes = fs.readFileSync(databaseOf(cwd));
    await ask('claude', cwd, 'crimson lantern');
    expect(fs.readFileSync(databaseOf(cwd)).equals(bytes)).toBe(true);
    expect(pendingIn(cwd)).toHaveLength(1);
    await hook('claude', 'SessionStart', { cwd, source: 'startup', session_id: 'x' }, { NERVURA_NO_CAPTURE: '1' });
    expect(pendingIn(cwd)).toHaveLength(1);
    await hook('claude', 'SessionStart', { cwd, source: 'startup', session_id: 'x' });
    expect(pendingIn(cwd)).toEqual([]);
    expect(await ask('claude', cwd, 'crimson lantern')).toContain(EXCERPTS);
  }, 60_000);

  it('comes with a full scan, also when it stopped during that scan', async () => {
    const cwd = enabled('app');
    const release = hold(cwd);
    const file = write('codex', cwd, 'missed', ['user', 'crimson lantern']);
    await stop('codex', cwd, file);
    release();
    history(cwd, 'index');
    expect(rows(cwd)).toHaveLength(1);
    expect(pendingIn(cwd)).toEqual([]);

    write('claude', cwd, 'long', ...Array.from({ length: 60_000 }, (_, i) => ['user', `filler ${i}`] as ['user', string]));
    const scan = spawn(process.execPath, [...WASM_RUNTIME_FLAGS, path.join(ROOT, 'dist/bin/codegraph.js'), 'history', 'index', '--json'], { cwd, env: environment() });
    const scanned = new Promise((resolve) => scan.on('close', resolve));
    await until(() => fs.existsSync(databaseOf(cwd) + '-journal'));
    append(file, 'codex', cwd, 'missed', 'assistant', 'silver compass');
    await stop('codex', cwd, file);
    expect(await scanned).toBe(0);
    expect(rows(cwd).filter((row) => row.source.includes('missed')).map((row) => row.text)).toEqual(['crimson lantern', 'silver compass']);
    expect(pendingIn(cwd)).toEqual([]);
  }, 60_000);

  it('because it was killed is kept and imported later', async () => {
    const cwd = enabled('app');
    const release = hold(cwd);
    const run = start('claude', 'Stop', { cwd, transcript_path: write('claude', cwd, 'killed', ['user', 'crimson lantern']), session_id: 'killed' });
    await until(() => pendingIn(cwd).length > 0);
    run.kill();
    await run.done;
    expect(status(cwd).pending).toMatchObject({ count: 1, reasons: { interrupted: 1 } });
    release();
    await hook('codex', 'SessionStart', { cwd, source: 'startup', session_id: 'x' });
    expect(rows(cwd)).toHaveLength(1);
  }, 60_000);

  it('because a reader kept the database busy is waited for, then kept', async () => {
    const cwd = enabled('app');
    const file = write('claude', cwd, 'busy', ['user', 'crimson lantern']);
    const { db } = createDatabase(databaseOf(cwd), { readOnly: true });
    db.exec('BEGIN');
    db.prepare('SELECT count(*) FROM turns').get();
    const first = stop('claude', cwd, file);
    await until(() => fs.existsSync(databaseOf(cwd) + '-journal'));
    await new Promise((resolve) => setTimeout(resolve, 100));
    db.exec('COMMIT');
    await first;
    expect(rows(cwd)).toHaveLength(1); // a short read costs a wait, not the turn

    append(file, 'claude', cwd, 'busy', 'assistant', 'silver compass');
    db.exec('BEGIN');
    db.prepare('SELECT count(*) FROM turns').get();
    await stop('claude', cwd, file);
    db.exec('COMMIT');
    db.close();
    expect(status(cwd).pending).toMatchObject({ count: 1, reasons: { 'database-busy': 1 } });
    await hook('codex', 'SessionStart', { cwd, source: 'startup', session_id: 'x' });
    expect(rows(cwd).map((row) => row.text)).toEqual(['crimson lantern', 'silver compass']);
  }, 60_000);

  it.each(['claude', 'codex'] as const)('because %s wrote the last message after the stop comes with the next opportunity', async (agent) => {
    const cwd = enabled('app');
    const file = write(agent, cwd, 'late', ['user', 'crimson lantern']);
    await stop(agent, cwd, file, { last_assistant_message: 'silver compass' });
    expect(rows(cwd)).toHaveLength(1);
    expect(status(cwd).pending).toMatchObject({ count: 1, reasons: { 'late-write': 1 } });
    const line = JSON.stringify(records(agent, cwd, 'late', [['assistant', 'silver compass']]).at(-1));
    fs.appendFileSync(file, line.slice(0, 40)); // half a line is no turn
    await hook(other(agent), 'SessionStart', { cwd, source: 'startup', session_id: 'x' });
    expect(rows(cwd)).toHaveLength(1);
    fs.appendFileSync(file, line.slice(40) + '\n');
    await hook(other(agent), 'SessionStart', { cwd, source: 'startup', session_id: 'x' });
    expect(rows(cwd)).toMatchObject([{ text: 'crimson lantern' }, { line: agent === 'codex' ? 3 : 2, text: 'silver compass' }]);
    expect(pendingIn(cwd)).toEqual([]);
    await stop(agent, cwd, file, { last_assistant_message: null });
    expect(pendingIn(cwd)).toEqual([]);
  }, 60_000);

  it('is given up after a week', async () => {
    const cwd = enabled('app');
    const release = hold(cwd);
    await stop('codex', cwd, write('codex', cwd, 'old', ['user', 'crimson lantern']));
    release();
    age(cwd, 8 * 86_400_000);
    await hook('claude', 'SessionStart', { cwd, source: 'startup', session_id: 'x' });
    expect(pendingIn(cwd)).toEqual([]);
    expect(rows(cwd)).toEqual([]);
    expect(status(cwd).agents.codex.lastResult).toBe('expired');
  }, 60_000);

  it.each(['a last message', 'a whole transcript'])('because %s came late is imported however long the next opportunity takes', async (what) => {
    const cwd = enabled('app');
    const file = transcriptOf('claude', 'late');
    if (what === 'a last message') write('claude', cwd, 'late', ['user', 'crimson lantern']);
    await stop('claude', cwd, file, { last_assistant_message: 'silver compass' });
    expect(status(cwd).pending.count).toBe(1);
    age(cwd, 2 * 3_600_000);
    write('claude', cwd, 'late', ['user', 'crimson lantern'], ['assistant', 'silver compass']);
    await hook('codex', 'SessionStart', { cwd, source: 'startup', session_id: 'x' });
    expect(rows(cwd).map((row) => row.text)).toEqual(['crimson lantern', 'silver compass']);
    expect(pendingIn(cwd)).toEqual([]);

    fs.rmSync(file); // one that never comes is not waited for as long
    await stop('claude', cwd, file);
    age(cwd, 2 * 3_600_000);
    await hook('codex', 'SessionStart', { cwd, source: 'startup', session_id: 'x' });
    expect(pendingIn(cwd)).toEqual([]);
  }, 60_000);

  it('and that another process settled meanwhile is still checked for its reply', async () => {
    const cwd = enabled('app');
    const file = write('claude', cwd, 'shared', ['user', 'crimson lantern']);
    const release = hold(cwd);
    const waiting = stop('claude', cwd, file, { last_assistant_message: 'silver compass' });
    await until(() => pendingIn(cwd).length > 0);
    fs.rmSync(pendingIn(cwd)[0]!); // as whoever has the lock does after importing it
    release();
    await waiting;
    expect(status(cwd).pending).toMatchObject({ count: 1, reasons: { 'late-write': 1 } });
  }, 60_000);

  it('is not imported on the word of a folder an older version left', async () => {
    const cwd = enabled('app');
    const { db } = createDatabase(databaseOf(cwd));
    db.exec('UPDATE history_settings SET enabled=0'); // `auto off` there knows of no folder
    db.exec('BEGIN EXCLUSIVE'); // nor can the setting be read now
    const stopped = stop('claude', cwd, write('claude', cwd, 'no', ['user', 'crimson lantern']));
    await until(() => pendingIn(cwd).length > 0);
    await new Promise((resolve) => setTimeout(resolve, 250));
    db.exec('COMMIT');
    db.close();
    await stopped;
    expect(rows(cwd)).toEqual([]);
    expect(pendingIn(cwd)).toEqual([]);
  }, 60_000);

  it('too often is imported by a full scan, which says so', async () => {
    const cwd = enabled('app');
    const release = hold(cwd);
    await stop('codex', cwd, write('codex', cwd, 'big', ['user', 'crimson lantern']));
    release();
    change(cwd, { attempts: 5 });
    const draft = path.join(path.dirname(pendingIn(cwd)[0]!), 'draft-left');
    fs.writeFileSync(draft, 'by a killed process');
    fs.utimesSync(draft, new Date('2026-01-01'), new Date('2026-01-01'));
    cli(cwd, ['history', 'index', '--json'], { NERVURA_NO_CAPTURE: '1' });
    expect(status(cwd)).toMatchObject({ pending: { count: 0 }, agents: { codex: { lastResult: 'unchanged' } } });
    await stop('codex', cwd, transcriptOf('codex', 'big'));
    expect(fs.existsSync(draft)).toBe(false);
  }, 60_000);

  for (const how of ['off', 'clear', 'uninstall'] as const) {
    it(`does not come back after ${how}`, async () => {
      const cwd = enabled('app');
      const release = hold(cwd);
      await stop('codex', cwd, write('codex', cwd, 'missed', ['user', 'crimson lantern']));
      release();
      expect(pendingIn(cwd)).toHaveLength(1);
      if (how === 'off') history(cwd, 'auto', 'off');
      if (how === 'clear') {
        fs.writeFileSync(databaseOf(cwd) + '-journal', 'left by a killed writer', { mode: 0o600 });
        history(cwd, 'clear', '--yes');
        expect(fs.readdirSync(path.join(home, '.nervura/history'))).toEqual([]);
      }
      if (how === 'uninstall') cli(cwd, ['uninstall', '--yes']);
      expect(pendingIn(cwd)).toEqual([]);
      if (how !== 'off') fs.rmSync(transcriptOf('codex', 'missed'));
      if (how !== 'off') history(cwd, 'index');
      history(cwd, 'auto', 'on');
      if (how !== 'uninstall') await hook('claude', 'SessionStart', { cwd, source: 'startup', session_id: 'x' });
      expect(rows(cwd)).toEqual([]);
    }, 60_000);
  }
});

describe.runIf(process.platform !== 'win32')('a transcript that changed under the index', () => {
  it('loses its turns when emptied, and no other source does', async () => {
    const cwd = enabled('app');
    const gone = write('claude', cwd, 'gone', ['user', 'crimson lantern']);
    await stop('claude', cwd, gone);
    await stop('codex', cwd, write('codex', cwd, 'kept', ['user', 'silver compass']));
    const [, kept] = rows(cwd);
    fs.truncateSync(gone);
    await stop('claude', cwd, gone);
    expect(rows(cwd)).toEqual([kept]);
    expect(status(cwd).agents.claude.lastResult).toBe('no-matching-dialogue');
  }, 60_000);

  it('keeps the rows and dates of turns without a timestamp', async () => {
    const cwd = enabled('app');
    const file = transcriptOf('claude', 'undated');
    const line = (content: string) => JSON.stringify({ type: 'user', cwd, sessionId: 'undated', message: { content } }) + '\n';
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, line('crimson lantern'));
    fs.utimesSync(file, new Date('2026-01-01'), new Date('2026-01-01'));
    await repeat(() => stop('claude', cwd, file), () => rows(cwd).length === 1);
    const [first] = rows(cwd);
    fs.appendFileSync(file, line('silver compass'));
    await repeat(() => stop('claude', cwd, file), () => rows(cwd).length === 2);
    expect(rows(cwd)).toHaveLength(2);
    expect(rows(cwd)[0]).toEqual(first);
  }, 60_000);

  it('is reported when it is missing, elsewhere or open to others', async () => {
    const cwd = enabled('app');
    const last = () => status(cwd).agents.codex.lastResult;
    await stop('codex', cwd, null);
    expect(last()).toBe('source-missing');
    const elsewhere = path.join(home, 'elsewhere.jsonl');
    fs.writeFileSync(elsewhere, '');
    await stop('codex', cwd, elsewhere);
    expect(last()).toBe('unsupported-location');
    const open = write('codex', cwd, 'open', ['user', 'crimson lantern']);
    fs.chmodSync(open, 0o666);
    await stop('codex', cwd, open);
    expect(last()).toBe('unsafe-input');
    expect(rows(cwd)).toEqual([]);
    expect(pendingIn(cwd)).toEqual([]);
  }, 60_000);
});
