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
  'src/box.ts': 'export class Box {\n  constructor(private size: number) {}\n  open(key: string) {\n    return key + this.size;\n  }\n}\n',
  'src/usesBox.ts': "import { Box } from './box';\nexport function pack() {\n  const box = new Box(1);\n  return box.open('k');\n}\n",
  'py/store.py': 'def save(root, deep=False):\n    return root\n',
  'py/app.py': 'from store import save\n\n\ndef main():\n    save("a", deep=True)\n    save("a, b")\n',
  'go/store.go': 'package shop\n\nfunc Save(root string) string {\n\treturn root\n}\n',
  'go/app.go': 'package shop\n\nfunc Main() {\n\tSave("a")\n}\n',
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

/** Make the edit on disk, then say it as Claude Code does. */
const edit = (file: string, old_string: string, new_string: string, extra: object = {}) => {
  const full = path.join(project, file);
  const originalFile = fs.readFileSync(full, 'utf8');
  expect(originalFile).toContain(old_string);
  fs.writeFileSync(full, originalFile.replace(old_string, () => new_string));
  return { tool_name: 'Edit', tool_input: { file_path: full, old_string, new_string }, tool_response: { filePath: full, originalFile, ...extra } };
};
const prompt = (text = 'go on') => ({ hook_event_name: 'UserPromptSubmit', prompt: text });
const FORCED = 'Nervura: `sync(root)` is now `sync(root, force)`. 5 of 5 calls do not fit it yet: __tests__/sync.test.ts:2, src/a.ts:3 (run), src/a.ts:6 (again), src/b.ts:4 (start), src/sync.ts:7. Tests: sync.test.ts.';
const force = () => edit('src/sync.ts', 'root: string)', 'root: string, force: boolean)');

describe('after an edit', () => {
  it('names the calls that no longer fit, whatever the host tells of the text before', () => {
    expect(say(force(), 'edit')).toBe(FORCED);
    beforeEachAgain();
    expect(say({ ...force(), tool_response: {} }, 'edit')).toBe(FORCED);
    beforeEachAgain();
    // Nothing to undo: the index still holds the earlier version.
    expect(say({ ...force(), tool_response: {}, tool_input: { file_path: path.join(project, 'src/sync.ts'), old_string: 'x', new_string: '' } }, 'edit')).toBe(FORCED);
    beforeEachAgain();
    force();
    expect(say({ tool_name: 'apply_patch', tool_input: { command: '*** Begin Patch\n*** Update File: src/sync.ts\n@@\n-export function sync(root: string) {\n+export function sync(root: string, force: boolean) {\n*** End Patch' }, tool_response: 'Done!' }, 'edit')).toBe(FORCED);
  });

  it('counts only what is still behind, and says it once', () => {
    put('src/a.ts', FILES['src/a.ts']!.replace("sync('a')", "sync('a', true)").replace("sync('b')", 'sync(...args)'));
    expect(say(force(), 'edit')).toBe('Nervura: `sync(root)` is now `sync(root, force)`. 3 of 5 calls do not fit it yet: __tests__/sync.test.ts:2, src/b.ts:4 (start), src/sync.ts:7. 1 more call to check: src/a.ts:6. Tests: sync.test.ts.');
    expect(say(edit('src/sync.ts', 'root.trim()', 'root.trimEnd()'), 'edit')).toBe('');
    expect(say(edit('src/b.ts', "sync('c')", "sync('c', false)"), 'edit')).toBe('');
  });

  it('says nothing of a body, an optional input, a new function, a function nobody calls, or with the switch', () => {
    expect(say(edit('src/sync.ts', 'root.trim()', 'root.trimEnd()'), 'edit')).toBe('');
    expect(say(edit('src/sync.ts', 'root: string)', 'root: string, force?: boolean)'), 'edit')).toBe('');
    expect(say(edit('src/sync.ts', 'export function second', 'export function fresh(a: number) {}\nexport function second'), 'edit')).toBe('');
    expect(say(edit('src/sync.ts', 'onlyHere()', 'onlyHere(a: number)'), 'edit')).toBe('');
    beforeEachAgain();
    expect(say(force(), 'edit', { NERVURA_NO_IMPACT: '1' })).toBe('');
  });

  it('lists the calls of a function that was removed or renamed', () => {
    expect(say(edit('src/sync.ts', 'export function second(n', 'export function later(n'), 'edit')).toBe('Nervura: `second` is no longer in src/sync.ts. 1 call still uses it: src/b.ts:3 (start).');
    fs.rmSync(path.join(project, 'src/many.ts'));
    const gone = say({ tool_name: 'apply_patch', tool_input: { command: '*** Begin Patch\n*** Delete File: src/many.ts\n*** End Patch' }, tool_response: 'Done!' }, 'edit');
    expect(gone.split('\n')).toHaveLength(6);
    expect(gone).toContain('- `many2` is no longer in src/many.ts. 3 calls still use it: src/usesMany.ts:3 (all), src/usesMany.ts:4 (all), src/usesMany.ts:6 (all).');
  });

  it('asks to check a changed type or order', () => {
    expect(say(edit('src/sync.ts', 'root: string)', 'root: number)'), 'edit')).toContain('`sync(root)` takes other types now. 5 calls to check: ');
  });

  it('knows a constructor by its class, a method, and other languages', () => {
    expect(say(edit('src/box.ts', 'size: number)', 'size: number, lid: boolean)'), 'edit')).toBe('Nervura: `Box(size)` is now `Box(size, lid)`. 1 of 1 call does not fit it yet: src/usesBox.ts:3 (pack).');
    expect(say(edit('src/box.ts', 'open(key: string)', 'open(key: string, twice: boolean)'), 'edit')).toBe('Nervura: `open(key)` is now `open(key, twice)`. 1 of 1 call does not fit it yet: src/usesBox.ts:4 (pack).');
    expect(say(edit('py/store.py', 'deep=False', 'force=False'), 'edit')).toBe('Nervura: `save(root, deep?)` is now `save(root, force?)`. 1 of 2 calls does not fit it yet: py/app.py:5 (main).');
    expect(say(edit('go/store.go', 'root string)', 'root string, force bool)'), 'edit')).toBe('Nervura: `Save(root)` is now `Save(root, force)`. 1 of 1 call does not fit it yet: go/app.go:4 (Main).');
  });

  it('waits while the file does not parse, and compares with the first version', () => {
    expect(say(edit('src/sync.ts', 'export function sync(root: string) {', 'export function sync(root: string, force: boolean'), 'edit')).toBe('');
    expect(say(prompt(), 'prompt')).toBe('');
    expect(say(edit('src/sync.ts', 'force: boolean', 'force: boolean) {'), 'edit')).toBe(FORCED);
  });

  it('forgets a change that is taken back, and speaks again of a different one', () => {
    expect(say(force(), 'edit')).toBe(FORCED);
    expect(say(edit('src/sync.ts', ', force: boolean)', ')'), 'edit')).toBe('');
    expect(say(prompt(), 'prompt')).toBe('');
    expect(say(edit('src/sync.ts', 'root: string)', 'root: string, mode: string)'), 'edit')).toContain('`sync(root, mode)`. 5 of 5');
  });

  it('reminds once, at the next message of the user, of what still does not fit', () => {
    say(force(), 'edit');
    put('src/a.ts', FILES['src/a.ts']!.replace("sync('a')", "sync('a', true)").replace("sync('b')", "sync('b', true)"));
    expect(say(prompt('<task-notification>\n<task-id>1</task-id>\n</task-notification>'), 'prompt')).toBe('');
    expect(say(prompt(), 'prompt')).toBe('Nervura: calls left behind by earlier edits in this session.\n- `sync(root)` is now `sync(root, force)`. 3 of 5 calls do not fit it yet: __tests__/sync.test.ts:2, src/b.ts:4 (start), src/sync.ts:7. Tests: sync.test.ts.');
    expect(say(prompt(), 'prompt')).toBe('');
  });

  it('keeps names and types of its own session in a private file, and no code', () => {
    say(force(), 'edit');
    const folder = path.join(nervuraHome(), 'edits');
    const [name, ...others] = fs.readdirSync(folder);
    expect(others).toEqual([]);
    expect(name).toMatch(/^[0-9a-f]{32}\.json$/);
    expect(fs.statSync(path.join(folder, name!)).mode & 0o077).toBe(0);
    expect(fs.readFileSync(path.join(folder, name!), 'utf8')).not.toContain('trim');
    expect(say({ ...prompt(), session_id: '../../other' }, 'prompt')).toBe('');
    const old = path.join(folder, 'old.json');
    fs.writeFileSync(old, '{}');
    fs.utimesSync(old, new Date(0), new Date(0));
    say(edit('src/sync.ts', 'n: number)', 'n: number, m: number)'), 'edit');
    expect(fs.existsSync(old)).toBe(false);
  });

  it('holds after the index has read the new text', async () => {
    const removed = edit('src/sync.ts', 'export function second(n', 'export function later(n');
    const cg = CodeGraph.openSync(project);
    await cg.sync();
    cg.close();
    expect(say(removed, 'edit')).toContain('`second` is no longer in src/sync.ts. ');
    expect(say(force(), 'edit')).toContain('5 of 5 calls do not fit it yet');
    for (const [file, text] of Object.entries(FILES)) put(file, text);
    const back = CodeGraph.openSync(project);
    await back.sync();
    back.close();
  });
});
function beforeEachAgain(): void {
  fs.rmSync(transcript, { force: true });
  fs.rmSync(path.join(nervuraHome(), 'edits'), { recursive: true, force: true });
  for (const [file, text] of Object.entries(FILES)) put(file, text);
}
