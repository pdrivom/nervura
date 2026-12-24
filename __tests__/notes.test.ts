/** Notes on symbols: tied to the code, kept outside the project, silent when there are none. */
import { afterEach, beforeEach, expect, it } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execFileSync } from 'child_process';
import CodeGraph from '../src/index';
import { ToolHandler } from '../src/mcp/tools';
import { addNote, readNotes, removeNote } from '../src/notes';

let temp: string;
let project: string;
let open: CodeGraph[];

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.email=t@example.invalid', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8', stdio: 'pipe' });
const index = async (dir: string) => {
  const cg = await CodeGraph.init(dir, { index: true });
  open.push(cg);
  return cg;
};
const write = (dir: string, text: string) => fs.writeFileSync(path.join(dir, 'a.ts'), text);
const SOURCE = 'export function parseToken(raw: string) {\n  return raw.trim();\n}\nexport function other() {}\n';
const explore = async (cg: CodeGraph, query: string) =>
  (await new ToolHandler(cg).execute('nervura_explore', { query })).content[0]!.text as string;

beforeEach(() => {
  open = [];
  temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'nervura-notes-')));
  project = path.join(temp, 'project');
  fs.mkdirSync(project);
  git(project, 'init', '-q');
  write(project, SOURCE);
  git(project, 'add', '-A');
  git(project, 'commit', '-qm', 'one');
});
afterEach(() => {
  for (const cg of open) cg.close();
  fs.rmSync(temp, { recursive: true, force: true });
});

it('leads the answer about its symbol, gives its text when asked, and leaves nothing in the project', async () => {
  const cg = await index(project);
  const before = await explore(cg, 'parseToken');
  addNote(cg, 'parseToken', 'Callers rely on the trim: ids arrive padded.');
  const after = await explore(cg, 'parseToken');
  expect(after).toBe(`> 1 note on \`parseToken\`. To read: query "notes parseToken".\n\n${before}`);
  expect(await explore(cg, 'notes parseToken')).toContain('ids arrive padded');
  expect(await explore(cg, 'other')).not.toContain('note on');
  expect(git(project, 'status', '--porcelain', '--ignored').trim()).toBe('');
});

it('says to check again once its symbol changes, and not when the code above it does', async () => {
  const cg = await index(project);
  const { id } = addNote(cg, 'parseToken', 'Trims.');
  write(project, `// a new line above\n${SOURCE}`);
  await cg.sync();
  expect(readNotes(cg)).toMatchObject([{ id, checkAgain: false }]);
  write(project, SOURCE.replace('raw.trim()', 'raw'));
  await cg.sync();
  expect(readNotes(cg)).toMatchObject([{ id, checkAgain: true }]);
  expect(await explore(cg, 'notes parseToken')).toContain('check again');
  expect(removeNote(project, id)).toBe(true);
  expect(readNotes(cg)).toEqual([]);
});

it('is shared by the worktrees of a repository, and by no folder that only claims to be one', async () => {
  const cg = await index(project);
  addNote(cg, 'parseToken', 'Trims.');
  const tree = path.join(temp, 'tree');
  git(project, 'worktree', 'add', '-q', tree);
  expect(readNotes(await index(tree))).toHaveLength(1);

  for (const [name, target] of [['commondir', path.join(project, '.git')], ['worktree', path.join(project, '.git', 'worktrees', 'tree')]] as const) {
    const claim = path.join(temp, name);
    fs.mkdirSync(claim);
    write(claim, SOURCE);
    fs.writeFileSync(path.join(claim, '.git'), `gitdir: ${target}\n`);
    expect(readNotes(await index(claim))).toEqual([]);
  }
});

it('refuses a name with several symbols, a config key, and a long text', async () => {
  fs.writeFileSync(path.join(project, 'b.ts'), 'export function parseToken() {}\n');
  fs.writeFileSync(path.join(project, 'pom.xml'), '<project><dependencies><dependency><artifactId>spring-boot-starter</artifactId></dependency></dependencies></project>\n');
  fs.mkdirSync(path.join(project, 'src/main/resources'), { recursive: true });
  fs.writeFileSync(path.join(project, 'src/main/resources/application.properties'), 'db.password=hunter2\n');
  const cg = await index(project);
  expect(() => addNote(cg, 'parseToken', 'x')).toThrow('2 symbols');
  expect(addNote(cg, 'parseToken', 'x', 'b.ts').file).toBe('b.ts');
  const key = cg.getNodesByKind('constant')[0]!;
  expect(() => addNote(cg, key.name, 'x')).toThrow('configuration key');
  expect(() => addNote(cg, 'other', 'x'.repeat(301))).toThrow('301 characters');
  expect(() => addNote(cg, 'gone', 'x')).toThrow('no symbol');
});

it.runIf(process.platform !== 'win32')('trusts no notes another account could have written, and deletes none', async () => {
  const cg = await index(project);
  addNote(cg, 'parseToken', 'Keep the trim.');
  const store = path.join(os.homedir(), '.nervura', 'notes');
  fs.chmodSync(store, 0o777);
  try {
    expect(readNotes(cg)).toEqual([]);
    expect(() => addNote(cg, 'other', 'More.')).toThrow('chmod go-w');
  } finally {
    fs.chmodSync(store, 0o700);
  }
  expect(readNotes(cg)).toHaveLength(1);
});
