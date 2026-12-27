import { afterEach, beforeEach, expect, it } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execFileSync } from 'child_process';
import { WASM_RUNTIME_FLAGS } from '../src/extraction/wasm-runtime-flags';

let home: string, cwd: string;
beforeEach(() => {
  home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'history-')));
  cwd = path.join(home, 'work');
  fs.mkdirSync(cwd);
  fs.mkdirSync(path.join(cwd, '.git'));
});
afterEach(() => fs.rmSync(home, { recursive: true, force: true }));
function cli(...args: string[]) {
  return execFileSync(
    process.execPath,
    [...WASM_RUNTIME_FLAGS, path.resolve('dist/bin/codegraph.js'), 'history', ...args, '--json'],
    { cwd, env: { ...process.env, HOME: home, USERPROFILE: home }, encoding: 'utf8' },
  );
}
function write(file: string, ...records: unknown[]) {
  const name = path.join(home, file);
  fs.mkdirSync(path.dirname(name), { recursive: true });
  fs.writeFileSync(name, records.map((r) => JSON.stringify(r)).join('\n'));
  return name;
}

it('indexes only the target repository, finds real messages, redacts and refreshes without duplicates', () => {
  const file = write(
    '.claude/projects/demo/a.jsonl',
    { cwd, type: 'user', sessionId: 'A', message: { content: 'Investigate constellation' } },
    {
      cwd,
      type: 'assistant',
      sessionId: 'A',
      message: { content: 'Resolved constellation by resetting PASSWORD=neverstoreme' },
    },
  );
  write(
    '.codex/sessions/month/b.jsonl',
    { type: 'session_meta', payload: { id: 'B', cwd } },
    { type: 'event_msg', payload: { type: 'user_message', message: 'constellation' } },
    { type: 'response_item', payload: { type: 'reasoning', summary: 'constellation hidden' } },
    {
      type: 'response_item',
      payload: {
        type: 'function_call',
        name: 'exec_command',
        arguments: JSON.stringify({ cmd: 'npm test constellation' }),
      },
    },
  );
  write('.claude/projects/other/c.jsonl', {
    cwd: home,
    type: 'user',
    sessionId: 'C',
    message: { content: 'constellation foreign' },
  });
  expect(JSON.parse(cli('index')).sessions).toBe(2);
  cli('index');
  const results = cli('search', 'constellation');
  expect(results).not.toMatch(/hidden|foreign|neverstoreme/);
  const hits = JSON.parse(results).hits;
  expect(hits).toHaveLength(4);
  expect(cli('how', 'constellation')).toContain('npm test');
  expect(cli('search', 'constellation', '--agent', 'claude')).not.toContain('codex');
  const id = hits.find((r: any) => r.agent === 'claude').id;
  expect(JSON.parse(cli('show', id)).hits).toHaveLength(2);
  expect(JSON.parse(cli('show', id, '--offset', '1', '--source')).hits[0]).toMatchObject({
    line: 2,
    source: '.claude/projects/demo/a.jsonl',
  });
  expect(results).not.toContain('a.jsonl');
  expect(() => cli('clear', '--yes', '--agent', 'claude')).toThrow();
  fs.unlinkSync(file);
  cli('index');
  expect(cli('search', 'constellation')).not.toContain('claude');
  cli('clear', '--yes');
  expect(JSON.parse(cli('search', 'constellation')).hits).toEqual([]);
});

it('reads compressed rollouts, traces files and commits, and shows the command after a failure', () => {
  const file = write(
    '.codex/archived_sessions/old.jsonl',
    { type: 'session_meta', payload: { id: 'Z', cwd } },
    {
      type: 'response_item',
      payload: {
        type: 'message',
        role: 'user',
        content: [{ type: 'input_text', text: 'Diagnose missing locale' }],
      },
    },
    {
      type: 'response_item',
      payload: {
        type: 'function_call_output',
        output: 'Exit code: 1\nError: missing locale\nother output must not leak',
      },
    },
    {
      type: 'response_item',
      payload: { type: 'function_call', name: 'exec_command', arguments: '{"cmd":"npm run translate"}' },
    },
    {
      type: 'response_item',
      payload: { type: 'custom_tool_call', name: 'apply_patch', input: '*** Update File: lang.ts\n+code' },
    },
    { type: 'response_item', payload: { type: 'function_call_output', output: '[main abc1234] Add locale' } },
  );
  fs.writeFileSync(file + '.zst', require('node:zlib').zstdCompressSync(fs.readFileSync(file)));
  fs.unlinkSync(file);
  write('.grok/sessions/one/summary.json', { git_root_dir: cwd });
  write(
    '.grok/sessions/one/chat_history.jsonl',
    { type: 'user', content: [{ type: 'text', text: 'Diagnose missing locale' }] },
    { type: 'assistant', content: 'Rebuilt the language cache.' },
  );
  write('.codex/sessions/broken.jsonl.zst', {});
  expect(JSON.parse(cli('index'))).toMatchObject({ sessions: 2, skippedFiles: 1 });
  expect(cli('fix', 'missing locale')).toContain('npm run translate');
  expect(cli('search', 'other output')).not.toContain('must not leak');
  expect(cli('origin', 'abc1234abcdef')).toContain('commit');
  expect(cli('files', 'lang.ts')).not.toContain('+code');
  expect(cli('trail', 'lang.ts')).toContain('lang.ts');
  expect(cli('search', 'Diagnose', '--agent', 'codex')).toContain('missing locale');
  expect(cli('handoff', '--agent', 'grok')).toContain('language cache');
  expect(JSON.parse(cli('search', 'locale', '--limit', '1')).capped).toBe(true);
});

it.runIf(process.platform !== 'win32')(
  'does not follow a transcript symlink or a redirected history directory',
  () => {
    const file = write('foreign.jsonl', { cwd, type: 'user', message: { content: 'unrelated' } });
    const dir = path.join(home, '.claude/projects');
    fs.mkdirSync(dir, { recursive: true });
    fs.symlinkSync(file, path.join(dir, 'link.jsonl'));
    expect(JSON.parse(cli('index')).sessions).toBe(0);
    const target = path.join(home, '.nervura/history');
    fs.renameSync(target, target + '.old');
    fs.symlinkSync(dir, target);
    expect(() => cli('index')).toThrow();
    expect(fs.readdirSync(dir)).toEqual(['link.jsonl']);
  },
);

it('accepts portable agent exports, connects commits to requests and groups recurring failures', () => {
  for (const id of ['one', 'two']) {
    write(
      '.local/share/nervura/transcripts/' + id + '.jsonl',
      { agent: 'editor', cwd, sessionId: id, type: 'user', content: 'Ship the parser fix' },
      { agent: 'editor', cwd, sessionId: id, type: 'command', content: 'npm test parser' },
      { agent: 'editor', cwd, sessionId: id, type: 'error', content: 'Error: missing locale' },
      { agent: 'editor', cwd, sessionId: id, type: 'commit', content: 'feed456' },
      { agent: 'editor', cwd, sessionId: id, type: 'reasoning', content: 'private thoughts' },
    );
  }
  expect(JSON.parse(cli('index')).sessions).toBe(2);
  expect(cli('search', 'private')).not.toContain('thoughts');
  expect(cli('origin', 'feed456')).toContain('Ship the parser fix');
  expect(cli('tests', '--agent', 'editor')).toContain('npm test parser');
  expect(JSON.parse(cli('friction')).hits).toHaveLength(2);
  expect(JSON.parse(cli('last')).hits).toHaveLength(2);
});

it('keeps the user correction with the proposal and lets an agent open the cited lines', () => {
  const turns = [
    ['user', 'How should we store upload retries?'],
    ['assistant', 'Store upload retries in Redis.'],
    ['command', 'npm test'],
    ['user', 'No, keep them in Postgres so they commit with the invoice.'],
    ['assistant', 'Agreed. Use the existing transaction.'],
  ];
  write(
    '.local/share/nervura/transcripts/decision.jsonl',
    ...turns.map(([type, content]) => ({ agent: 'editor', sessionId: 'decision', cwd, type, content })),
  );
  cli('index');
  const top = JSON.parse(cli('search', 'upload retries', '--limit', '1')).hits[0];
  expect(JSON.stringify(top)).toContain('No, keep them in Postgres');
  const recall = JSON.parse(cli('recall', 'upload retries Postgres'));
  expect(recall.hits.length).toBeGreaterThan(0);
  expect(JSON.stringify(recall.hits[0])).toContain('Postgres');
  expect(JSON.parse(cli('show', top.id, '--from', '2', '--to', '4')).hits.map((h: any) => h.line)).toEqual([
    2, 3, 4,
  ]);
  expect(() => cli('show', top.id, '--from', '4', '--to', '2')).toThrow();
});

it('reuses unchanged sources and removes stale records on replacement or deletion', () => {
  const record = (content: string) => ({ cwd, type: 'user', sessionId: 'a', message: { content } });
  const file = write('.claude/projects/demo/a.jsonl', record('before'));
  expect(JSON.parse(cli('index'))).toMatchObject({ updatedFiles: 1, reusedFiles: 0, turns: 1 });
  expect(JSON.parse(cli('index'))).toMatchObject({ updatedFiles: 0, reusedFiles: 1 });
  fs.appendFileSync(file, '\n' + JSON.stringify(record('after')));
  expect(JSON.parse(cli('index'))).toMatchObject({ updatedFiles: 1, turns: 2 });
  write('.claude/projects/demo/a.jsonl', record('replacement'));
  cli('index');
  expect(JSON.parse(cli('search', 'before')).hits).toHaveLength(0);
  fs.unlinkSync(file);
  expect(JSON.parse(cli('index')).turns).toBe(0);
});

it('ranks whole terms before newer substring matches, keeps literal punctuation and limits context', () => {
  const turn = (type: string, content: string, day: number) => ({
    agent: 'editor',
    sessionId: 'a',
    cwd,
    type,
    content,
    timestamp: '2026-01-0' + day + 'T00:00:00Z',
  });
  write(
    '.local/share/nervura/transcripts/rank.jsonl',
    turn('user', 'Earlier discussion', 1),
    turn('assistant', 'Parser accepted.', 2),
    turn('user', 'Try ParserFactory instead.', 3),
    turn('assistant', 'Look in src/a+b.ts.', 4),
  );
  cli('index');
  const hits = JSON.parse(cli('search', 'parser')).hits;
  expect(hits.map((h: any) => h.line)).toEqual([2, 3]);
  expect(cli('search', 'parser', '--role', 'assistant')).not.toContain('ParserFactory');
  expect(cli('search', 'parser', '--since', '2026-01-02')).not.toContain('Earlier discussion');
  expect(JSON.parse(cli('search', 'src/a+b.ts')).hits[0].line).toBe(4);
  expect(JSON.parse(cli('search', '" OR *')).hits).toEqual([]);
  expect(JSON.parse(cli('search', 'parser', '--limit', '1', '--offset', '1')).hits[0].line).toBe(3);
  expect(cli('handoff', '--limit', '1')).toContain('ParserFactory');
});

it('can read an old snapshot before migrating it and drops a source if it becomes unsafe', () => {
  const file = write('.claude/projects/demo/old.jsonl', {
    cwd,
    type: 'user',
    sessionId: 'a',
    message: { content: 'previous' },
  });
  cli('index');
  const dir = path.join(home, '.nervura/history');
  const dbPath = path.join(dir, fs.readdirSync(dir).find((f) => f.endsWith('.sqlite'))!);
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(dbPath);
  db.exec(
    'DROP TRIGGER history_insert; DROP TRIGGER history_delete; DROP TABLE history_fts; DROP TABLE imported',
  );
  db.close();
  expect(cli('search', 'previous')).toContain('previous');
  expect(JSON.parse(cli('index')).turns).toBe(1);
  fs.chmodSync(file, 0o666);
  expect(JSON.parse(cli('index'))).toMatchObject({ skippedFiles: 1, turns: 0 });
  expect(JSON.parse(cli('search', 'previous')).hits).toEqual([]);
});
