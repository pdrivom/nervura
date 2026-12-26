/**
 * `codegraph init --yes` (#1578), the non-interactive bootstrap, and the
 * no-argument help, end-to-end against the built binary.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { getCodeGraphDir, makeIndexFolder } from '../src/directory';

const BIN = path.resolve(__dirname, '../dist/bin/codegraph.js');

interface RunResult {
  status: number;
  stdout: string;
  stderr: string;
}

/** Run the CLI with stdin closed — a prompt that blocks would hang / fail here. */
function runCodegraph(args: string[], cwd: string): RunResult {
  try {
    const stdout = execFileSync(process.execPath, [BIN, ...args], {
      cwd,
      encoding: 'utf-8',
      env: {
        ...process.env,
        CODEGRAPH_NO_DAEMON: '1',
        NO_COLOR: '1',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 120_000,
    });
    return { status: 0, stdout, stderr: '' };
  } catch (err) {
    const e = err as { status?: number | null; stdout?: string | Buffer; stderr?: string | Buffer };
    return {
      status: e.status ?? -1,
      stdout: String(e.stdout ?? ''),
      stderr: String(e.stderr ?? ''),
    };
  }
}

describe('nervura init --yes (#1578)', () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nervura-init-'));
    fs.writeFileSync(
      path.join(tempDir, 'a.ts'),
      `export function greet(name: string) { return hello(name); }\n` +
        `export function hello(n: string) { return 'hi ' + n; }\n`,
    );
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('init --yes runs non-interactively with stdin closed and builds the index', () => {
    const r = runCodegraph(['init', '--yes'], tempDir);
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(r.stdout).toContain('Initialized in');
    expect(fs.existsSync(path.join(getCodeGraphDir(tempDir), 'codegraph.db'))).toBe(true);
    expect(fs.existsSync(path.join(getCodeGraphDir(tempDir), 'rebuild.pid'))).toBe(false);
    expect(fs.existsSync(path.join(getCodeGraphDir(tempDir), 'writer.pid'))).toBe(false);
  });

  it('refuses init when rebuild.pid is held by a live process without overwriting it', () => {
    const dir = makeIndexFolder(tempDir);
    const lockPath = path.join(dir, 'rebuild.pid');
    const lock = JSON.stringify({ pid: process.pid, mode: 'rebuild', startedAt: Date.now(), ready: false }) + '\n';
    fs.writeFileSync(lockPath, lock);
    const r = runCodegraph(['init', '--yes'], tempDir);
    expect(r.status).toBe(1);
    expect(r.stdout + r.stderr).toContain('Another index build is already in progress');
    expect(fs.readFileSync(lockPath, 'utf8')).toBe(lock);
    expect(fs.existsSync(path.join(dir, 'codegraph.db'))).toBe(false);
  });

  it('clears a stale rebuild.pid, completes init, and releases both locks', () => {
    const dir = makeIndexFolder(tempDir);
    const lockPath = path.join(dir, 'rebuild.pid');
    fs.writeFileSync(lockPath, JSON.stringify({ pid: 2_147_483_000, mode: 'rebuild', startedAt: 0, ready: false }) + '\n');
    const r = runCodegraph(['init', '--yes'], tempDir);
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(fs.existsSync(path.join(dir, 'codegraph.db'))).toBe(true);
    expect(fs.existsSync(lockPath)).toBe(false);
    expect(fs.existsSync(path.join(dir, 'writer.pid'))).toBe(false);
  });

  it('releases rebuild.pid when writer.pid is held by a live process', () => {
    const dir = makeIndexFolder(tempDir);
    const writerPath = path.join(dir, 'writer.pid');
    const writerLock = JSON.stringify({ pid: process.pid, mode: 'direct', startedAt: Date.now(), ready: true }) + '\n';
    fs.writeFileSync(writerPath, writerLock);
    const r = runCodegraph(['init', '--yes'], tempDir);
    expect(r.status).toBe(1);
    expect(r.stdout + r.stderr).toContain('Nervura writer lock held by');
    expect(fs.readFileSync(writerPath, 'utf8')).toBe(writerLock);
    expect(fs.existsSync(path.join(dir, 'rebuild.pid'))).toBe(false);
    expect(fs.existsSync(path.join(dir, 'codegraph.db'))).toBe(false);
  });

  it('prints help, and installs nothing, when run with no arguments', () => {
    const r = runCodegraph([], tempDir);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('Usage: nervura');
  });

  it('init --yes installs the git sync hooks where live watching is off', () => {
    execFileSync('git', ['init', '-q'], { cwd: tempDir });
    const before = process.env.CODEGRAPH_NO_WATCH;
    process.env.CODEGRAPH_NO_WATCH = '1';
    try {
      const r = runCodegraph(['init', '--yes'], tempDir);
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(r.stdout).toContain('Live file watching is disabled here');
    } finally {
      if (before === undefined) delete process.env.CODEGRAPH_NO_WATCH;
      else process.env.CODEGRAPH_NO_WATCH = before;
    }
    expect(fs.readFileSync(path.join(tempDir, '.git', 'hooks', 'post-commit'), 'utf8')).toContain('nervura sync');
  });

  it('documents --yes in --help', () => {
    expect(runCodegraph(['init', '--help'], tempDir).stdout).toMatch(/-y, --yes\b/);
  });
});

/**
 * A first index that stops partway (killed, out of memory, an error while
 * resolving) leaves `.codegraph/` behind, so a second `init` used to answer
 * "Already initialized" and point at `sync`, as if the setup worked (#3228).
 * It now says how the last run ended, with the words `status` uses, and tells
 * an interrupted run from one another process is running right now.
 */
describe('nervura init on an index whose last run did not finish (#3228)', () => {
  let tempDir: string;
  const USUAL_HINT = 'Use "nervura index" to re-index or "nervura sync" to update';

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nervura-init-unfinished-'));
    fs.writeFileSync(path.join(tempDir, 'a.ts'), 'export function a() { return b(); }\nexport function b() { return 1; }\n');
    expect(runCodegraph(['init', '--yes'], tempDir).status).toBe(0);
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  /** The marker a run leaves in the index when it dies or ends badly. */
  function setIndexState(state: string): void {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { DatabaseSync } = require('node:sqlite');
    const db = new DatabaseSync(path.join(getCodeGraphDir(tempDir), 'codegraph.db'));
    try {
      db.prepare(
        "INSERT INTO project_metadata (key, value, updated_at) VALUES ('index_state', ?, 0) " +
          'ON CONFLICT(key) DO UPDATE SET value = excluded.value'
      ).run(state);
    } finally {
      db.close();
    }
  }

  it.each([
    ['indexing', 'The last index run never finished'],
    ['partial', 'The last index run silently dropped files'],
    ['failed', 'The last index run failed'],
  ])('says an index left %s is incomplete, and how to rebuild it', (state, words) => {
    setIndexState(state);
    const r = runCodegraph(['init', '--yes'], tempDir);
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(r.stdout).toContain('its index is incomplete');
    expect(r.stdout).toContain(words);
    expect(r.stdout).toContain('Re-run "nervura index"');
    expect(r.stdout).not.toContain('Already initialized');
    expect(r.stdout).not.toContain(USUAL_HINT);
  });

  it('keeps the usual answer for a complete index', () => {
    const r = runCodegraph(['init', '--yes'], tempDir);
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(r.stdout).toContain('Already initialized');
    expect(r.stdout).toContain(USUAL_HINT);
    expect(r.stdout).not.toContain('incomplete');
  });

  it('tells a rebuild running in another process from a run that died', () => {
    // What `codegraph index` holds while it rebuilds: its `indexing` marker and
    // the rebuild lock, here naming this (live) test process.
    setIndexState('indexing');
    const lock = JSON.stringify({ pid: process.pid, mode: 'rebuild', startedAt: Date.now(), ready: false });
    fs.writeFileSync(path.join(getCodeGraphDir(tempDir), 'rebuild.pid'), lock);
    const r = runCodegraph(['init', '--yes'], tempDir);
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(r.stdout).toContain('Already initialized');
    expect(r.stdout).toContain('An index rebuild ("nervura index") is running in another process');
    expect(r.stdout).not.toContain('never finished');

    // The same lock left by a process that is gone is no rebuild.
    fs.writeFileSync(path.join(getCodeGraphDir(tempDir), 'rebuild.pid'), JSON.stringify({ pid: 2_147_483_000, mode: 'rebuild', startedAt: 0, ready: false }));
    const dead = runCodegraph(['init', '--yes'], tempDir);
    expect(dead.stdout).toContain('The last index run never finished');
  });
});
