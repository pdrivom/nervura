/**
 * Edits after which `nervura grep-hook` once said something untrue, or left a
 * call out without a word. Each case has its own names in one project, and runs
 * the built CLI on a real index with what a host sends.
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
const fn = (name: string, params = 'root: string') => `export function ${name}(${params}) {\n  return ${params.split(':')[0]};\n}\n`;
const user = (name: string, from: string, call = `${name}('a')`) => `import { ${name} } from '${from}';\nexport function use_${name}() {\n  return ${call};\n}\n`;
const vue = (one: string) => `<script setup lang="ts">\nfunction vueOne(a: string) {\n  ${one}\n}\nfunction vueTwo(a: string) {\n  return a;\n}\ndefineExpose({ vueOne, vueTwo });\n</script>\n<template><p @click="vueTwo('x')">x</p></template>\n`;
const FILES: Record<string, string> = {
  'wrap/s.ts': fn('wrapped'), 'wrap/a.ts': user('wrapped', './s'),
  'moved/s.ts': `${fn('moved')}export const k = 1;\n`, 'moved/a.ts': user('moved', './s'),
  'cls/s.ts': 'export class Box {\n  openBox(k: string) {\n    return k;\n  }\n}\n',
  'cls/a.ts': "import { Box } from './s';\nexport function useBox() {\n  const b = new Box();\n  return b.openBox('k');\n}\n",
  'ctor/s.ts': 'export class Jar {\n  constructor(a: string) {\n    this.fill(a);\n  }\n  fill(a: string) {\n    return a;\n  }\n}\n',
  'ctor/a.ts': "import { Jar } from './s';\nexport function useJar() {\n  return new Jar('a');\n}\n",
  'ctor/sub.ts': "import { Jar } from './s';\nexport class SubJar extends Jar {\n  constructor() {\n    super('a');\n  }\n}\n",
  'vue/s.vue': vue('return a;'),
  'c/s.c': 'int c_kept(int a) {\n  return a;\n}\nint c_other(int a) {\n  return a;\n}\n@@@ {{{\n',
  'c/a.c': 'int c_kept(int a);\nint c_main(void) {\n  return c_kept(1);\n}\n',
  'big/s.ts': fn('bigOne'), 'big/a.ts': user('bigOne', './s'),
  'rs/s.rs': 'pub fn rs_less(x: i32, y: i32, f: fn(i32, i32) -> i32) -> i32 {\n    f(x, y)\n}\npub fn rs_more(f: fn(i32, i32) -> i32) -> i32 {\n    f(1, 2)\n}\n',
  'rs/lib.rs': 'mod s;\nuse crate::s::{rs_less, rs_more};\npub fn rs_main() -> i32 {\n    rs_less(1, |a, b| a + b);\n    rs_more(|a, b| a + b)\n}\n',
  'py/s.py': 'def py_total(items):\n    return items\n\n\ndef py_doc(text):\n    return text\n',
  'py/a.py': 'from s import py_total, py_doc\n\n\ndef py_main(p):\n    py_total(a for a, b in p)\n    py_doc("""say "hi, there" now""")\n',
  'tpl/s.ts': fn('shownIn'),
  'tpl/a.ts': "import { shownIn } from './s';\nexport function useShown() {\n  const a = `${shownIn('a')}`;\n  return a + shownIn('b', 2);\n}\n",
  'jsx/s.ts': fn('inJsx'),
  'jsx/a.tsx': "import { inJsx } from './s';\nexport function Page() {\n  return (\n    <div>\n      <p>Don't {inJsx('a')}</p>\n      <b>{inJsx('z', 1)}</b>\n    </div>\n  );\n}\n",
  'go/store.go': 'package shop\n\nfunc GoSave(root string) string {\n\treturn root\n}\n',
  'go/app.go': 'package shop\n\nfunc GoMain() {\n\tGoSave("a")\n}\n',
  'barrel/s.ts': fn('barrelled'), 'barrel/index.ts': "export * from './s';\n", 'barrel/deep/a.ts': user('barrelled', '../index'),
  'blank/s.ts': fn('blankly'), 'blank/a.ts': user('blankly', './s'),
  'link/s.ts': fn('linked'), 'link/a.ts': user('linked', './s'),
  'top/s.js': 'export function topLevel(a) {\n  return a;\n}\n', 'top/main.js': "import { topLevel } from './s.js';\ntopLevel(1);\n",
  'many/s.ts': fn('manyUsers'),
  ...Object.fromEntries(Array.from({ length: 230 }, (_, i) => [`many/u${i}.ts`, `import { manyUsers } from './s';\nexport function manyUser${i}() {\n  return manyUsers('a');\n}\n`])),
};
let temp: string;
let project: string;
const full = (file: string) => path.join(project, file);
const put = (file: string, text: string) => {
  fs.mkdirSync(path.dirname(full(file)), { recursive: true });
  fs.writeFileSync(full(file), text);
};
beforeAll(async () => {
  temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'nervura-false-claims-')));
  project = path.join(temp, 'project');
  for (const [file, text] of Object.entries(FILES)) put(file, text);
  (await CodeGraph.init(project, { index: true })).close();
});
afterAll(() => fs.rmSync(temp, { recursive: true, force: true }));
beforeEach(() => fs.rmSync(path.join(nervuraHome(), 'edits'), { recursive: true, force: true }));

function say(input: object, program: string): string {
  const once = () => spawnSync(process.execPath, [...WASM_RUNTIME_FLAGS, BIN, 'grep-hook', program], {
    input: JSON.stringify({ cwd: project, session_id: 's-1', hook_event_name: 'PostToolUse', ...input }), encoding: 'utf8', timeout: 20_000,
  });
  // A busy machine can use up the hook's time, which says nothing about the note.
  let result = once();
  for (let i = 0; i < 5 && result.signal === 'SIGKILL'; i++) result = once();
  expect(result.signal, 'ended in its time').toBeNull();
  expect(result.status, result.stderr).toBe(0);
  return result.stdout ? JSON.parse(result.stdout).hookSpecificOutput.additionalContext : '';
}
/** Change a file as the Edit tool does, and get the note. */
function edit(file: string, after: string, response?: object): string {
  const originalFile = fs.readFileSync(full(file), 'utf8');
  put(file, after);
  return say({ tool_name: 'Edit', tool_input: { file_path: full(file), old_string: 'x', new_string: 'y' }, tool_response: response ?? { originalFile } }, 'edit');
}
const prompt = () => say({ hook_event_name: 'UserPromptSubmit', prompt: 'please go on with it' }, 'prompt');
const resync = async () => {
  const cg = await CodeGraph.open(project);
  await cg.sync();
  cg.close();
};

describe('a function that is still there', () => {
  it.each([
    ['as a wrapped constant', "import { memo } from 'x';\nexport const wrapped = memo((root: string) => root);\n"],
    ['from another file', "export { wrapped } from './t';\n"],
    ['under another name inside', 'function inner(root: string) {\n  return root;\n}\nexport { inner as wrapped };\n'],
  ])('is not said to be gone: %s', (_, after) => {
    expect(edit('wrap/s.ts', after)).toBe('');
    expect(prompt()).toBe('');
    put('wrap/s.ts', FILES['wrap/s.ts']!);
  });
  it('nor a method of a renamed class, nor a class that lost its constructor', () => {
    expect(edit('cls/s.ts', FILES['cls/s.ts']!.replace('Box', 'Crate'))).toBe('');
    expect(edit('ctor/s.ts', FILES['ctor/s.ts']!.replace(/ {2}constructor[^]*?\n {2}\}\n/, ''))).toBe('');
    put('ctor/s.ts', FILES['ctor/s.ts']!);
  });
  it('nor one in a file that does not parse, or whose parsing cannot be checked', () => {
    expect(edit('vue/s.vue', vue('return a +* ;;; ) {'))).toBe('');
    expect(edit('c/s.c', FILES['c/s.c']!.replace('int c_kept(int a) {\n  return a;', 'int c_kept(int a {{\n  return a(('))).toBe('');
  });
  it('nor one in a file too large to read', () => {
    expect(edit('big/s.ts', `${FILES['big/s.ts']}// ${'x'.repeat(2_100_000)}\n`, {})).toBe('');
  });
  it('and a moved one is forgotten once its callers import it from the new place', () => {
    expect(edit('moved/s.ts', 'export const k = 1;\n')).toContain('1 call still uses it: moved/a.ts:3');
    put('moved/t.ts', fn('moved'));
    put('moved/a.ts', user('moved', './t'));
    expect(prompt()).toBe('');
  });
});

describe('a call that cannot be read for certain', () => {
  it('is one to check when a closure, a generator or a quoted text holds a comma', () => {
    const rust = edit('rs/s.rs', FILES['rs/s.rs']!.replace('x: i32, y: i32, f:', 'x: i32, f:').replace('rs_more(f: fn(i32, i32) -> i32)', 'rs_more(f: fn(i32, i32) -> i32, x: i32)'));
    expect(rust).not.toContain('not fit');
    expect(rust).toContain('1 call to check: rs/lib.rs:4');
    expect(rust).toContain('1 call to check: rs/lib.rs:5');
    const python = edit('py/s.py', FILES['py/s.py']!.replace('(items)', '(items, start)').replace('(text)', '(text, lang)'));
    expect(python).toContain('1 call to check: py/a.py:5');
    expect(python).toContain('1 of 1 call does not fit it yet: py/a.py:6');
  });
  it('is not judged by the next call below it', () => {
    expect(edit('tpl/s.ts', fn('shownIn', 'root: string, n: number'))).toContain('1 call to check: tpl/a.ts:3');
    expect(edit('jsx/s.ts', fn('inJsx', 'root: string, n: number'))).toContain('1 call to check: jsx/a.tsx:5');
  });
  it('is found in a file that changed since it was indexed', () => {
    put('tpl/s.ts', FILES['tpl/s.ts']!);
    fs.rmSync(path.join(nervuraHome(), 'edits'), { recursive: true, force: true });
    put('tpl/a.ts', `// moved down\n${FILES['tpl/a.ts']}`);
    expect(edit('tpl/s.ts', fn('shownIn', 'root: string, n: number'))).toContain('1 call to check: tpl/a.ts:4');
  });
  it('through super() is counted', () => {
    const note = edit('ctor/s.ts', FILES['ctor/s.ts']!.replace('constructor(a: string)', 'constructor(a: string, b: string)'));
    expect(note).toContain('2 of 2 calls do not fit it yet: ctor/a.ts:3 (useJar), ctor/sub.ts:4');
  });
});

it('reads no file through a link that leaves the project', () => {
  fs.writeFileSync(path.join(temp, 'outside.ts'), `\n\n\n${FILES['link/a.ts']}`);
  fs.rmSync(full('link/a.ts'));
  fs.symlinkSync(path.join(temp, 'outside.ts'), full('link/a.ts'));
  const note = edit('link/s.ts', fn('linked', 'root: string, n: number'));
  expect(note).not.toContain('link/a.ts:');
  fs.rmSync(full('link/a.ts'));
});

it('is not held up by a file of blank lines', () => {
  put('blank/a.ts', `${FILES['blank/a.ts']}${'\n'.repeat(300_000)}`);
  expect(edit('blank/s.ts', 'export const k = 1;\n')).toContain('1 call still uses it: blank/a.ts:3');
  put('blank/a.ts', FILES['blank/a.ts']!);
});

describe('after the index has read the change', () => {
  it('calls without an import, and through a file that passes it on, are to check', async () => {
    const before = { 'go/store.go': FILES['go/store.go']!, 'barrel/s.ts': FILES['barrel/s.ts']!, 'many/s.ts': FILES['many/s.ts']! };
    put('go/store.go', before['go/store.go'].replace('GoSave', 'GoStore'));
    put('barrel/s.ts', fn('renamed'));
    put('many/s.ts', fn('manyRenamed'));
    await resync();
    const again = (file: keyof typeof before) => edit(file, fs.readFileSync(full(file), 'utf8'), { originalFile: before[file] });
    expect(again('go/store.go')).toContain('1 call to check: go/app.go:4');
    expect(again('barrel/s.ts')).toContain('1 call to check: barrel/deep/a.ts:3');
    // A list that stops early says so.
    expect(again('many/s.ts')).toMatch(/\d+ more files not read\./);
  });
});

it('`nervura impact` counts a call at the top level of a file', () => {
  const { stdout } = spawnSync(process.execPath, [...WASM_RUNTIME_FLAGS, BIN, 'impact', 'topLevel', '-p', project], { encoding: 'utf8', env: { ...process.env, CODEGRAPH_NO_DAEMON: '1', NO_COLOR: '1' } });
  expect(stdout).toContain('Used directly in 1 place:');
  expect(stdout).toContain('top/main.js');
});
