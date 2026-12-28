/**
 * What `nervura grep-hook` says about the effect of a change: who relies on the
 * code a read showed, and which calls an edit left behind. Every case runs the
 * built CLI on a real index with what a host sends.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import CodeGraph from '../src/index';
import { nervuraHome } from '../src/directory';
import { WASM_RUNTIME_FLAGS } from '../src/extraction/wasm-runtime-flags';

const BIN = path.resolve(__dirname, '../dist/bin/codegraph.js');
const FILES: Record<string, string> = {
  'src/sync.ts': 'export function sync(root: string) {\n  const target = root.trim();\n  return target;\n}\n\nexport function onlyHere() {\n  return sync("own file");\n}\n\nexport function second(n: number) {\n  return n + 22222;\n}\n',
  'src/a.ts': "import { sync } from './sync';\nexport function run() {\n  return sync('a');\n}\nexport function again() {\n  return sync('b');\n}\n",
  'src/b.ts': "import { sync, second } from './sync';\nexport function start() {\n  second(1);\n  return sync('c');\n}\n",
  'src/many.ts': [1, 2, 3, 4, 5].map((n) => `export function many${n}() {\n  return ${n}${n}${n}${n}${n}${n};\n}\n`).join(''),
  'src/usesMany.ts': `import { many1, many2, many3, many4, many5 } from './many';\nexport function all() {\n  many2();\n  many2();\n${[1, 2, 3, 4, 5].map((n) => `  many${n}();\n`).join('')}}\n`,
  '__tests__/sync.test.ts': "import { sync } from '../src/sync';\nit('syncs', () => { sync('t'); });\n",
};
let temp: string;
let project: string;
let transcript: string;
beforeAll(async () => {
  temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'nervura-impact-hook-')));
  project = path.join(temp, 'project');
  transcript = path.join(temp, 'session.jsonl');
  for (const [file, text] of Object.entries(FILES)) put(file, text);
  (await CodeGraph.init(project, { index: true })).close();
});
afterAll(() => fs.rmSync(temp, { recursive: true, force: true }));
beforeEach(() => {
  fs.rmSync(transcript, { force: true });
  fs.rmSync(path.join(nervuraHome(), 'edits'), { recursive: true, force: true });
  for (const [file, text] of Object.entries(FILES)) put(file, text);
});
function put(file: string, text: string): void {
  fs.mkdirSync(path.dirname(path.join(project, file)), { recursive: true });
  fs.writeFileSync(path.join(project, file), text);
}
function say(input: object, program?: string, env: NodeJS.ProcessEnv = {}): string {
  const once = () => spawnSync(process.execPath, [...WASM_RUNTIME_FLAGS, BIN, 'grep-hook', ...(program ? [program] : [])], {
    input: JSON.stringify({ cwd: project, session_id: 's-1', transcript_path: transcript, hook_event_name: 'PostToolUse', ...input }), encoding: 'utf8', timeout: 20_000, env: { ...process.env, ...env },
  });
  // A busy machine can use up the hook's time, which says nothing about the note.
  let result = once();
  for (let i = 0; i < 5 && result.signal === 'SIGKILL'; i++) result = once();
  expect(result.status, result.stderr).toBe(0);
  if (!result.stdout) return '';
  const text = JSON.parse(result.stdout).hookSpecificOutput.additionalContext;
  fs.appendFileSync(transcript, `${JSON.stringify({ type: 'attachment', attachment: { type: 'hook_additional_context', content: [text] } })}\n`);
  return text;
}
const read = (file: string, from = 1, to = Infinity) => {
  const full = path.join(project, file);
  return { tool_name: 'Read', tool_input: { file_path: full }, tool_response: { type: 'text', file: { filePath: full, content: fs.readFileSync(full, 'utf8').split('\n').slice(from - 1, to).join('\n'), startLine: from } } };
};
const shell = (command: string) => ({ tool_name: 'Bash', tool_input: { command }, tool_response: { stdout: spawnSync('sh', ['-c', command], { cwd: project, encoding: 'utf8' }).stdout } });
const SYNC = 'Nervura: `sync`: called from 4 places in 3 files. Tests: sync.test.ts.';

describe('after a read', () => {
  it('says who relies on a function shown, by the Read tool or a shell', () => {
    expect(say(read('src/sync.ts', 1, 4), 'read')).toBe(SYNC);
    fs.rmSync(transcript);
    expect(say(read('src/sync.ts', 2, 2), 'read')).toBe(SYNC);
    fs.rmSync(transcript);
    expect(say(shell('cd src && sed -n 1,4p sync.ts'), 'sed')).toBe(SYNC);
    fs.rmSync(transcript);
    // Codex: no program, and its output is a string.
    const codex = shell('nl -ba src/sync.ts | head -4');
    expect(say({ ...codex, tool_response: codex.tool_response.stdout })).toBe(SYNC);
  });

  it('says it once in a session, and again after a compaction', () => {
    expect(say(read('src/sync.ts', 1, 4), 'read')).toBe(SYNC);
    expect(say(read('src/sync.ts', 1, 4), 'read')).toBe('');
    // Only what is new.
    expect(say(read('src/sync.ts'), 'read')).toBe('Nervura: `second`: called from 1 place in 1 file. Tests: none found.');
    fs.appendFileSync(transcript, '{"type":"system","subtype":"compact_boundary"}\n');
    expect(say(read('src/sync.ts', 1, 4), 'read')).toBe(SYNC);
  });

  it('names three functions at most, the most called first, and counts the rest', () => {
    expect(say(read('src/many.ts'), 'read')).toBe([
      'Nervura:', '- `many2`: called from 3 places in 1 file. Tests: none found.', '- `many1`: called from 1 place in 1 file. Tests: none found.',
      '- `many3`: called from 1 place in 1 file. Tests: none found.', '+2 more are called from other files.'].join('\n'));
  });

  it('is silent when nothing outside the file relies on it, for a test, a file that changed, and when switched off', () => {
    expect(say(read('src/a.ts'), 'read')).toBe('');
    expect(say(read('src/sync.ts', 6, 8), 'read')).toBe('');
    expect(say(read('__tests__/sync.test.ts'), 'read')).toBe('');
    expect(say(read('src/sync.ts'), 'read', { NERVURA_NO_IMPACT: '1' })).toBe('');
    expect(say(read('src/sync.ts'), 'read', { CODEGRAPH_NO_GREP_HOOK: '1' })).toBe('');
    put('src/sync.ts', `// moved\n${FILES['src/sync.ts']}`);
    expect(say(read('src/sync.ts'), 'read')).toBe('');
  });
});
