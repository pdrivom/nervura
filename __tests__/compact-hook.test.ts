import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import CodeGraph from '../src/index';
import { openedBefore } from '../src/mcp/compact-hook';
import { addProjectNote } from '../src/notes';

const CLI = path.resolve(__dirname, '../dist/bin/codegraph.js');
const TOKEN = [
  'export function parseToken(raw: string): string {',
  '  const value = raw.trim();',
  '  return value;',
  '}',
  '',
  'export function tokenAge(ms: number): number {',
  '  return ms / 1000;',
  '}',
  '',
].join('\n');

const MANY = Array.from({ length: 10 }, (_, i) =>
  `export function step${i}Fn(x: number): number {\n  return x + ${i};\n}\n`).join('\n');

const LONG_NAMES = Array.from({ length: 45 }, (_, i) =>
  `export function veryLongFunctionNameForCompactCapTest_${String(i).padStart(2, '0')}_${'x'.repeat(24)}(): number {\n  return ${i};\n}\n`).join('\n');

let temp: string;
let home: string;
let project: string;
let outside: string;
let transcript: string;
let cg: CodeGraph;

const use = (name: string, input: object, cwd = project) => ({
  type: 'assistant',
  cwd,
  message: { content: [{ type: 'tool_use', name, input }] },
});

const resultBlock = (content: unknown) => ({
  type: 'user',
  cwd: project,
  message: { content: [{ type: 'tool_result', content }] },
});

const jsonl = (...entries: object[]) => entries.map((e) => JSON.stringify(e)).join('\n');

function hook(event: object, ...args: string[]): string {
  const out = execFileSync(process.execPath, [CLI, 'grep-hook', ...args], {
    input: JSON.stringify(event),
    env: { ...process.env, HOME: home, CODEGRAPH_NO_DAEMON: '1' },
    encoding: 'utf8',
    timeout: 10_000,
  });
  if (!out) return '';
  return JSON.parse(out).hookSpecificOutput.additionalContext as string;
}

beforeAll(async () => {
  temp = fs.mkdtempSync(path.join(os.tmpdir(), 'nervura-compact-hook-'));
  home = path.join(temp, 'home');
  project = path.join(temp, 'project');
  outside = path.join(temp, 'outside');
  transcript = path.join(temp, 'session.jsonl');
  fs.mkdirSync(path.join(project, 'src'), { recursive: true });
  fs.mkdirSync(outside, { recursive: true });
  fs.writeFileSync(path.join(project, 'src/token.ts'), TOKEN);
  fs.writeFileSync(path.join(project, 'src/login.ts'), 'export function login(): boolean {\n  return true;\n}\n');
  fs.writeFileSync(path.join(project, 'src/many.ts'), MANY);
  fs.writeFileSync(path.join(project, 'src/long.ts'), LONG_NAMES);
  fs.writeFileSync(path.join(project, 'app.properties'), 'db.password=secretValueDoNotLeak\n');
  fs.writeFileSync(path.join(outside, 'ext.ts'), 'export function outsideFn(): number { return 1; }\n');

  const prevHome = process.env.HOME;
  process.env.HOME = home;
  try {
    cg = await CodeGraph.init(project, { index: true });
  } finally {
    process.env.HOME = prevHome;
  }
});

beforeEach(() => {
  fs.rmSync(transcript, { force: true });
  fs.writeFileSync(path.join(project, 'src/token.ts'), TOKEN);
});

afterAll(() => {
  cg?.close();
  fs.rmSync(temp, { recursive: true, force: true });
});

describe('compact-hook openedBefore', () => {
  it('handles Read with and without offset/limit and skips invalid ranges', () => {
    const tokenFile = path.join(project, 'src/token.ts');
    expect(openedBefore(cg, project, jsonl(use('Read', { file_path: tokenFile, offset: 6, limit: 2 }))))
      .toContain('- src/token.ts: tokenAge 6-8');
    const whole = openedBefore(cg, project, jsonl(use('Read', { file_path: tokenFile })));
    expect(whole).toContain('parseToken 1-4');
    expect(whole).toContain('tokenAge 6-8');

    for (const bad of [
      { file_path: tokenFile, offset: 0 },
      { file_path: tokenFile, offset: -5 },
      { file_path: tokenFile, offset: 'NaN' },
      { file_path: tokenFile, offset: 1, limit: 0 },
      { file_path: tokenFile, offset: 1, limit: -3 },
      { file_path: tokenFile, offset: 1, limit: 'nope' },
    ]) {
      expect(openedBefore(cg, project, jsonl(use('Read', bad)))).toBeNull();
    }
  });

  it('parses Bash sed ranges (including cd) and ignores flag-only or reversed ranges', () => {
    expect(openedBefore(cg, project, jsonl(use('Bash', { command: 'cd src && sed -n 2,3p token.ts' }))))
      .toContain('- src/token.ts: parseToken 1-4');
    expect(openedBefore(cg, project, jsonl(use('Bash', { command: 'sed -n 2,3p' })))).toBeNull();
    expect(openedBefore(cg, project, jsonl(use('Bash', { command: 'sed -n 2,3p -i' })))).toBeNull();
    expect(openedBefore(cg, project, jsonl(use('Bash', { command: 'sed -n 5,2p src/token.ts' })))).toBeNull();
    expect(openedBefore(cg, project, jsonl(use('Bash', { command: 'sed -n 0,2p src/token.ts' })))).toBeNull();
  });

  it('reads explore tool_result headers and ignores Called above helpers and null/non-string content', () => {
    const out = [
      'login — src/login.ts:1-3  (called from x)',
      '1\texport function login(): boolean {',
      '',
      'Called above:',
      '',
      'parseToken — src/token.ts:1-4',
      '1\texport function parseToken(raw: string): string {',
    ].join('\n');
    const listed = openedBefore(cg, project, jsonl(resultBlock(out)));
    expect(listed).toContain('- src/login.ts: login 1-3');
    expect(listed).not.toContain('parseToken');

    const arrayListed = openedBefore(cg, project, jsonl(resultBlock([{ type: 'text', text: out }, { type: 'text' }])));
    expect(arrayListed).toContain('- src/login.ts: login 1-3');
    expect(openedBefore(cg, project, jsonl(resultBlock(null)))).toBeNull();
    expect(openedBefore(cg, project, jsonl(resultBlock(12345)))).toBeNull();
  });

  it('orders latest first, deduplicates, enforces MAX_PER_READ=6 and MAX_LIST_CHARS=1500', () => {
    const tokenFile = path.join(project, 'src/token.ts');
    const loginFile = path.join(project, 'src/login.ts');
    const ordered = openedBefore(cg, project, jsonl(
      use('Read', { file_path: tokenFile, offset: 1, limit: 2 }),
      use('Read', { file_path: loginFile, offset: 1, limit: 2 }),
      use('Read', { file_path: tokenFile, offset: 1, limit: 2 }),
    ));
    const lines = ordered!.split('\n').slice(1);
    expect(lines).toEqual(['- src/token.ts: parseToken 1-4', '- src/login.ts: login 1-3']);

    const many = openedBefore(cg, project, jsonl(use('Read', { file_path: path.join(project, 'src/many.ts') })));
    expect(many!.match(/step\dFn/g)).toHaveLength(6);

    const capped = openedBefore(cg, project, jsonl(
      ...Array.from({ length: 10 }, (_, i) =>
        use('Read', { file_path: path.join(project, 'src/long.ts'), offset: i * 12 + 1, limit: 12 })),
    ));
    expect(capped!.length).toBeLessThanOrEqual(1500);
    expect(capped).toContain('veryLongFunctionNameForCompactCapTest_');
  });

  it('skips changed files, outside-root paths, and config files', () => {
    const tokenFile = path.join(project, 'src/token.ts');
    const loginFile = path.join(project, 'src/login.ts');
    const record = jsonl(
      use('Read', { file_path: path.join(outside, 'ext.ts') }),
      use('Read', { file_path: path.join(project, 'app.properties') }),
      use('Read', { file_path: tokenFile, offset: 1, limit: 3 }),
      resultBlock('ext — ../outside/ext.ts:1-1\nlogin — src/login.ts:1-3'),
    );
    fs.writeFileSync(tokenFile, `// shifted\n${TOKEN}`);
    const out = openedBefore(cg, project, record);
    expect(out).toBe([
      'Nervura index: functions this session opened before the compaction, the latest first, with their lines as they are now.',
      '- src/login.ts: login 1-3',
    ].join('\n'));
    expect(out).not.toContain('outsideFn');
    expect(out).not.toContain('app.properties');
    expect(out).not.toContain('secretValueDoNotLeak');
    expect(out).not.toContain('parseToken');
  });
});

describe('grep-hook session compact integration', () => {
  it('returns the compact list only when source is compact, combines with project notes, and fails silently on bad transcripts', () => {
    const prevHome = process.env.HOME;
    process.env.HOME = home;
    try {
      addProjectNote(project, 'Always use UTC timestamps.');
    } finally {
      process.env.HOME = prevHome;
    }

    const tokenFile = path.join(project, 'src/token.ts');
    fs.writeFileSync(transcript, jsonl(
      use('Read', { file_path: tokenFile, offset: 6, limit: 2 }),
      { type: 'system', subtype: 'compact_boundary' },
    ));

    const startup = hook({ hook_event_name: 'SessionStart', source: 'startup', cwd: project, transcript_path: transcript }, 'session');
    expect(startup).not.toContain('tokenAge');
    expect(startup).toContain('Always use UTC timestamps.');

    const compact = hook({ hook_event_name: 'SessionStart', source: 'compact', cwd: project, transcript_path: transcript }, 'session');
    expect(compact).toContain('- src/token.ts: tokenAge 6-8');
    expect(compact).toContain('Always use UTC timestamps.');
    expect(compact.indexOf('Nervura index:')).toBeLessThan(compact.indexOf('Always use UTC timestamps.'));

    // Missing transcript -> still returns project notes cleanly without error.
    expect(hook({ hook_event_name: 'SessionStart', source: 'compact', cwd: project, transcript_path: path.join(temp, 'missing.jsonl') }, 'session'))
      .not.toContain('tokenAge');

    // Directory instead of file -> silent on compact list.
    expect(hook({ hook_event_name: 'SessionStart', source: 'compact', cwd: project, transcript_path: temp }, 'session'))
      .not.toContain('tokenAge');

    // Subagent path-traversal agent_id rejected.
    expect(hook({ hook_event_name: 'SessionStart', source: 'compact', cwd: project, transcript_path: transcript, agent_id: '../../etc/passwd' }, 'session'))
      .not.toContain('tokenAge');
  });
});
