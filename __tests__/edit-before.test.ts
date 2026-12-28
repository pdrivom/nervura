/** The text a file had before an edit, from what the host says of the edit: `src/mcp/edit-before.ts`. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { editsIn } from '../src/mcp/edit-before';

let dir: string;
beforeEach(() => { dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'nervura-before-'))); });
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));
const now = (text: string, name = 'a.ts') => fs.writeFileSync(path.join(dir, name), text);
const file = (name = 'a.ts') => path.join(dir, name);
const claude = (tool_name: string, tool_input: object, tool_response: object = {}) => editsIn({ cwd: dir, tool_name, tool_input: { file_path: file(), ...tool_input }, tool_response });
const patch = (...lines: string[]) => editsIn({ cwd: dir, tool_name: 'apply_patch', tool_input: { command: ['*** Begin Patch', ...lines, '*** End Patch'].join('\n') } });

describe('Claude Code', () => {
  it('has the whole text in what it says of the edit', () => {
    now('b');
    expect(claude('Edit', { old_string: 'a', new_string: 'b' }, { originalFile: 'the text' })).toEqual([{ file: file(), before: 'the text' }]);
    expect(claude('Write', { content: 'b' }, { originalFile: 'the text' })).toEqual([{ file: file(), before: 'the text' }]);
  });
  it('else the edit is undone, only where its place is certain', () => {
    now('x\nnew one\ny\n');
    expect(claude('Edit', { old_string: 'old', new_string: 'new one' })).toEqual([{ file: file(), before: 'x\nold\ny\n' }]);
    now('new\nnew\n');
    expect(claude('Edit', { old_string: 'old', new_string: 'new' })).toEqual([{ file: file(), before: null }]);
    expect(claude('Edit', { old_string: 'old', new_string: '' })).toEqual([{ file: file(), before: null }]);
    expect(claude('Edit', { old_string: 'old $& $1', new_string: 'new\nnew' })).toEqual([{ file: file(), before: 'old $& $1\n' }]);
  });
  it('an empty text before an Edit is not believed: the edit replaced something', () => {
    now('x\nnew\n');
    expect(claude('Edit', { old_string: 'old', new_string: 'new' }, { originalFile: '' })).toEqual([{ file: file(), before: 'x\nold\n' }]);
    expect(claude('Write', { content: 'x' }, { originalFile: '' })).toEqual([{ file: file(), before: '' }]);
  });
  it('a new file had none, and a failed or unknown call is no edit', () => {
    now('b');
    expect(claude('Write', { content: 'b' }, { type: 'create', originalFile: null })).toEqual([]);
    expect(claude('Write', { content: 'b' })).toEqual([{ file: file(), before: null }]);
    expect(claude('Read', {})).toEqual([]);
    expect(editsIn({ cwd: dir, tool_name: 'Edit', tool_input: { file_path: 7 } })).toEqual([]);
    expect(editsIn({ cwd: 'relative', tool_name: 'Edit', tool_input: { file_path: 'a' } })).toEqual([]);
  });
});

describe('a Codex patch', () => {
  it('is undone piece by piece', () => {
    now('one\nTWO\nthree\nfour\nadded\nfive\n');
    expect(patch('*** Update File: a.ts', '@@', ' one', '-two', '+TWO', ' three', '@@ four', ' four', '+added', ' five'))
      .toEqual([{ file: file(), before: 'one\ntwo\nthree\nfour\nfive\n' }]);
  });
  it('may leave out the @@ of its first piece', () => {
    now('ONE\ntwo\n');
    expect(patch('*** Update File: a.ts', '-one', '+ONE', ' two')).toEqual([{ file: file(), before: 'one\ntwo\n' }]);
  });
  it('is not guessed when a piece is there twice, or not at all', () => {
    now('x\nb\nx\nb\n');
    expect(patch('*** Update File: a.ts', '@@', '-a', '+b')).toEqual([{ file: file(), before: null }]);
    expect(patch('*** Update File: a.ts', '@@', '-a', '+c')).toEqual([{ file: file(), before: null }]);
  });
  it('covers each file: added, deleted and moved', () => {
    now('B\n', 'new.ts');
    expect(patch('*** Add File: c.ts', '+x', '*** Delete File: gone.ts', '*** Update File: old.ts', '*** Move to: new.ts', '@@', '-b', '+B'))
      .toEqual([{ file: file('gone.ts'), before: null }, { file: file('old.ts'), before: 'b\n' }]);
  });
  it('keeps the line ends of the file', () => {
    now('one\r\nTWO\r\n');
    expect(patch('*** Update File: a.ts', '@@', ' one', '-two', '+TWO')).toEqual([{ file: file(), before: 'one\r\ntwo\r\n' }]);
  });
});
