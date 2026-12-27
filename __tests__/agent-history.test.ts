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

function run(args: string[], input?: object, extra: Record<string, string> = {}) {
  return execFileSync(
    process.execPath,
    [...WASM_RUNTIME_FLAGS, path.resolve('dist/bin/codegraph.js'), ...args],
    {
      cwd,
      env: { ...process.env, HOME: home, USERPROFILE: home, ...extra },
      encoding: 'utf8',
      input: JSON.stringify(input),
      stdio: 'pipe',
    },
  );
}
function ask(prompt: string, extra?: Record<string, string>) {
  return run(['grep-hook', 'prompt'], { cwd, prompt, hook_event_name: 'UserPromptSubmit' }, extra);
}
function conversation() {
  write(
    '.local/share/nervura/transcripts/decision.jsonl',
    ...[
      ['user', 'How does persistInvoice handle upload retries?'],
      ['command', 'npm test --token privatevalue'],
      ['error', 'Error: invoice failed'],
      ['file', 'billing.js'],
      ['assistant', 'Use Redis for upload retries.'],
      ['user', 'No, use Postgres for upload retries.'],
      ['assistant', 'Use the invoice transaction instead.'],
    ].map(([type, content]) => ({ agent: 'editor', sessionId: 'a', cwd, type, content })),
  );
  cli('index');
}

it('sketches a single session with citable corrections, files and outcomes', () => {
  conversation();
  const id = JSON.parse(cli('last')).hits[0].id;
  const sketch = JSON.parse(cli('sketch', id, '--agent', 'editor'));
  expect(sketch.hits.map((h: any) => h.line)).toEqual([1, 2, 3, 4, 6, 7]);
  expect(JSON.stringify(sketch)).not.toContain('privatevalue');
  expect(() => cli('sketch', 'missing')).toThrow();
});

it('automatically recalls only opted-in dialogue with its correction and honors opt-out', () => {
  conversation();
  expect(ask('upload retries')).toBe('');
  cli('auto', 'on');
  const result = ask('What did we decide about upload retries?');
  expect(result).toContain('Postgres');
  expect(result).not.toContain('npm test');
  expect(ask('unrelated migration')).toBe('');
  expect(ask('upload retries', { NERVURA_NO_RECALL: '1' })).toBe('');
  cli('index');
  expect(ask('upload retries')).toContain('Postgres');
  cli('auto', 'off');
  expect(ask('upload retries')).toBe('');
});

it('links decisions to live callers, hides rejected or superseded advice and flags drift', () => {
  fs.rmSync(path.join(cwd, '.git'), { recursive: true });
  execFileSync('git', ['init', '-q'], { cwd });
  const file = path.join(cwd, 'billing.js');
  fs.writeFileSync(
    file,
    'function persistInvoice(x) { return x; }\nfunction submitBill() { return persistInvoice(2); }\n',
  );
  run(['init', '--yes', cwd]);
  conversation();
  const graph = JSON.parse(cli('graph', 'submitBill'));
  expect(graph.graph.callees).toContain('persistInvoice');
  expect(JSON.stringify(graph.hits)).toContain('persistInvoice');
  const decide = (...args: string[]) => JSON.parse(run(['decision', ...args]));
  const first = decide('propose', 'persistInvoice', 'Keep the invoice atomic');
  expect(ask('Explain persistInvoice')).not.toContain('invoice atomic');
  expect(() => decide('set', first.id, 'implemented', '--evidence', 'test')).toThrow();
  decide('set', first.id, 'accepted', '--evidence', 'Approved in review');
  expect(ask('Explain persistInvoice')).toContain('invoice atomic');
  expect(ask('Explain submitBill')).toContain('invoice atomic');
  expect(ask('Explain submitBill', { NERVURA_NO_RECALL: '1' })).not.toContain('invoice atomic');
  decide('set', first.id, 'implemented', '--evidence', 'abc1234');
  const second = decide('propose', 'persistInvoice', 'Revised policy');
  expect(() => decide('set', first.id, 'superseded', '--by', second.id, '--evidence', 'review')).toThrow();
  decide('set', second.id, 'accepted', '--evidence', 'review');
  decide('set', first.id, 'superseded', '--by', second.id, '--evidence', 'review');
  expect(ask('Explain persistInvoice')).not.toContain('invoice atomic');
  const other = decide('propose', 'persistInvoice', 'Never do this');
  decide('set', other.id, 'rejected', '--evidence', 'declined');
  expect(ask('Explain persistInvoice')).not.toContain('Never do this');
  fs.writeFileSync(file, 'function persistInvoice(x) { return x+1; }\n');
  const all = decide('list');
  expect(all.find((d: any) => d.id === second.id).stale).toBe(true);
  expect(all.find((d: any) => d.id === first.id).events).toHaveLength(4);
  expect(ask('Explain persistInvoice')).toContain('stale');
}, 60000);

it('keeps refresh time separate from consent and never recalls the current session or another repo', () => {
  conversation();
  const indexedAt = JSON.parse(cli('last')).indexedAt;
  expect(JSON.parse(cli('auto', 'status')).autoRecall).toBe(false);
  cli('auto', 'on');
  expect(JSON.parse(cli('last')).indexedAt).toBe(indexedAt);
  expect(run(['grep-hook', 'prompt'], { cwd, prompt: 'upload retries', session_id: 'a' })).toBe('');
  expect(run(['grep-hook', 'prompt'], { cwd: home, prompt: 'upload retries' })).toBe('');
  expect(() => cli('auto', 'on', '--agent', 'editor')).toThrow();
  cli('clear', '--yes');
  conversation();
  expect(ask('upload retries')).toBe('');
});

it('refreshes only the stopped transcript in opted-in repositories and preserves other sources', () => {
  const stop = (file: string, agent: string, extra = {}) =>
    run(['grep-hook', 'stop', agent], { cwd, hook_event_name: 'Stop', transcript_path: file, session_id: agent }, extra);
  const claude = write('.claude/projects/demo/chat.jsonl',
    { type: 'user', cwd, sessionId: 'claude', message: { content: 'violet telescope discovery' } });
  stop(claude, 'claude');
  expect(fs.existsSync(path.join(home, '.nervura/history'))).toBe(false);
  cli('index');
  const codex = write('.codex/sessions/month/chat.jsonl',
    { type: 'session_meta', payload: { cwd, id: 'codex' } },
    { type: 'event_msg', payload: { type: 'user_message', message: 'amber satellite navigation' } });
  stop(codex, 'codex');
  cli('auto', 'on');
  expect(ask('amber satellite')).not.toContain('Nervura history excerpts');
  stop(codex, 'codex', { NERVURA_NO_CAPTURE: '1' });
  expect(ask('amber satellite')).not.toContain('Nervura history excerpts');
  stop(codex, 'codex');
  expect(ask('amber satellite')).toContain('Nervura history excerpts');
  fs.appendFileSync(claude, '\n' + JSON.stringify({
    type: 'assistant', cwd, sessionId: 'claude', message: { content: 'emerald glacier mapping PASSWORD=unpublished' },
  }));
  stop(claude, 'claude');
  stop(claude, 'claude');
  expect(ask('emerald glacier')).toContain('Nervura history excerpts');
  expect(ask('emerald glacier')).not.toContain('unpublished');
  expect(ask('amber satellite')).toContain('Nervura history excerpts');
  expect(JSON.parse(cli('index'))).toMatchObject({ reusedFiles: 2, turns: 3 });
});

it('keeps what it knows of other projects when a stop refreshes one transcript', () => {
  const other = path.join(home, 'other');
  fs.mkdirSync(path.join(other, '.git'), { recursive: true });
  const turn = (dir: string, content: string) => ({ cwd: dir, type: 'user', sessionId: 'a', message: { content } });
  write('.claude/projects/other/a.jsonl', turn(other, 'foreign words'));
  const own = write('.claude/projects/demo/own.jsonl', turn(cwd, 'own words'));
  cli('index');
  cli('auto', 'on');
  const outside = () => {
    const dir = path.join(home, '.nervura/history');
    const { DatabaseSync } = require('node:sqlite');
    const db = new DatabaseSync(path.join(dir, fs.readdirSync(dir).find((f) => f.endsWith('.sqlite'))!));
    const rows = db.prepare('SELECT source FROM outside').all().map((r: any) => r.source);
    db.close();
    return rows;
  };
  const before = outside();
  expect(before).toEqual(['.claude/projects/other/a.jsonl']);
  fs.appendFileSync(own, '\n' + JSON.stringify(turn(cwd, 'later words')));
  run(['grep-hook', 'stop', 'claude'], { cwd, hook_event_name: 'Stop', transcript_path: own, session_id: 'a' });
  expect(cli('search', 'later')).toContain('later words');
  expect(outside()).toEqual(before);
});

it('imports every Codex shell call shape and tool results stored as arrays', () => {
  const call = (name: string, args: object) => ({
    type: 'response_item',
    payload: { type: 'function_call', name, arguments: JSON.stringify(args) },
  });
  write(
    '.codex/sessions/shapes.jsonl',
    { type: 'session_meta', payload: { id: 'S', cwd } },
    call('shell', { command: ['bash', '-lc', 'npm test wrapped'] }),
    call('shell', { command: ['git', 'status'] }),
    call('shell_command', { command: 'npm test plain' }),
    { type: 'response_item', payload: { type: 'local_shell_call', action: { type: 'exec', command: ['ls', 'src'] } } },
    { type: 'response_item', payload: { type: 'custom_tool_call_output', output: 'Error: patch rejected' } },
  );
  const result = (content: unknown) => ({
    cwd,
    type: 'user',
    sessionId: 'T',
    message: { content: [{ type: 'tool_result', content }] },
  });
  write(
    '.claude/projects/demo/shapes.jsonl',
    result([{ type: 'text', text: 'Exit code 1\nError: array failure\nprivate tool output' }]),
    result([{ type: 'image' }, { type: 'text', text: '[main abc1234] Array commit' }]),
  );
  cli('index');
  const texts = (role: string) => JSON.parse(cli('search', '--role', role)).hits.map((h: any) => h.text).sort();
  expect(texts('command')).toEqual(['git status', 'ls src', 'npm test plain', 'npm test wrapped']);
  expect(texts('error')).toEqual(['Error: array failure', 'Error: patch rejected']);
  expect(texts('commit')).toEqual(['abc1234']);
  expect(cli('search', 'private')).not.toContain('private tool output');
});

it('does not reopen unchanged transcripts of other projects, and notices when one starts to matter', () => {
  const other = path.join(home, 'other');
  fs.mkdirSync(path.join(other, '.git'), { recursive: true });
  const turn = (dir: string, content: string) => ({ cwd: dir, type: 'user', sessionId: 'a', message: { content } });
  const foreign = write('.claude/projects/other/a.jsonl', turn(other, 'foreign words'));
  write('.claude/projects/demo/mixed.jsonl', turn(cwd, 'own words'), turn(other, 'foreign words'));
  // Counts the transcripts the CLI really opens.
  const counter = path.join(home, 'count.cjs');
  const log = path.join(home, 'opened');
  fs.writeFileSync(
    counter,
    `const fs = require('fs'); const open = fs.openSync;
     fs.openSync = (file, ...rest) => {
       if (String(file).endsWith('.jsonl')) fs.appendFileSync(${JSON.stringify(log)}, file + '\\n');
       return open(file, ...rest);
     };`,
  );
  const index = () => {
    fs.rmSync(log, { force: true });
    const report = JSON.parse(
      run(['history', 'index', '--json'], undefined, { NODE_OPTIONS: `--require "${counter}"` }),
    );
    const opened = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n') : [];
    return { ...report, opened: opened.map((file) => path.basename(file)).sort() };
  };
  expect(index()).toMatchObject({ opened: ['a.jsonl', 'mixed.jsonl'], updatedFiles: 1, turns: 1 });
  expect(index()).toMatchObject({ opened: [], updatedFiles: 0, reusedFiles: 1, turns: 1 });
  fs.appendFileSync(foreign, '\n' + JSON.stringify(turn(cwd, 'moved here')));
  expect(index()).toMatchObject({ opened: ['a.jsonl'], updatedFiles: 1, reusedFiles: 1, turns: 2 });
  // The other folder becomes part of this repository without its transcripts changing.
  fs.rmSync(path.join(other, '.git'), { recursive: true });
  fs.renameSync(other, other + '.old');
  fs.symlinkSync(cwd, other);
  expect(index()).toMatchObject({ opened: ['a.jsonl', 'mixed.jsonl'], turns: 4 });
  expect(cli('search', 'foreign')).toContain('foreign words');
});

it('keeps the turns of a transcript shared with another project after an older version refreshed it', () => {
  const other = path.join(home, 'other');
  fs.mkdirSync(path.join(other, '.git'), { recursive: true });
  const turn = (dir: string, content: string) => ({ cwd: dir, type: 'user', sessionId: 'a', message: { content } });
  write('.claude/projects/demo/mixed.jsonl', turn(cwd, 'own words'), turn(other, 'foreign words'));
  cli('index');
  const dir = path.join(home, '.nervura/history');
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(path.join(dir, fs.readdirSync(dir).find((f) => f.endsWith('.sqlite'))!));
  // What 0.1.6 writes for a transcript of two projects; it does not know the other table.
  db.exec('UPDATE imported SET stamp=NULL');
  db.close();
  expect(JSON.parse(cli('index'))).toMatchObject({ turns: 1 });
  expect(cli('search', 'own')).toContain('own words');
});

it('masks a password with spaces in a command stored as a list of words', () => {
  const call = (...command: string[]) => ({
    type: 'response_item',
    payload: { type: 'function_call', name: 'shell', arguments: JSON.stringify({ command }) },
  });
  write(
    '.codex/sessions/words.jsonl',
    { type: 'session_meta', payload: { id: 'S', cwd } },
    call('curl', '-u', 'bob:my hidden pass', 'https://x'),
    call('curl', '-ubob:my hidden pass', 'https://x'),
    call('mysql', '-uroot', '-pmy hidden pass'),
    call('deploy', '--password=my hidden pass'),
    call('git', 'commit', '-m', 'two words'),
  );
  cli('index');
  const texts = JSON.parse(cli('search', '--role', 'command')).hits.map((h: any) => h.text);
  expect(texts).toHaveLength(5);
  expect(texts.join('\n')).not.toMatch(/hidden|pass\b/);
  expect(texts).toContain("git commit -m 'two words'");
});

it('reads unchanged transcripts again when an older version imported them', () => {
  const file = write('.claude/projects/demo/a.jsonl', {
    cwd,
    type: 'user',
    sessionId: 'a',
    message: { content: 'current words' },
  });
  cli('index');
  const dir = path.join(home, '.nervura/history');
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(path.join(dir, fs.readdirSync(dir).find((f) => f.endsWith('.sqlite'))!));
  // What 0.1.5 stored: its own reading of the text, and a stamp of the file alone.
  const s = fs.lstatSync(file);
  db.prepare('UPDATE imported SET stamp=?').run([s.dev, s.ino, s.size, s.mtimeMs, s.ctimeMs].join(':'));
  db.exec("UPDATE turns SET text='unmasked secret'");
  db.close();
  expect(JSON.parse(cli('index'))).toMatchObject({ updatedFiles: 1, reusedFiles: 0, turns: 1 });
  expect(cli('search', 'current')).toContain('current words');
  expect(JSON.parse(cli('search', 'unmasked')).hits).toEqual([]);
});
