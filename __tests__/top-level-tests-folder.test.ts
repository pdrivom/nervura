/**
 * A `__tests__/` folder at the top of a project is tests, as one further down
 * is: production code never links into it. Leaving its methods out must not
 * manufacture a link either: the one method of the name left in the project
 * is no likelier to be the call's than it was beside them.
 */
import { describe, it, expect, afterAll, beforeAll } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { CodeGraph } from '../src';

let root = '';
let cg: CodeGraph;

beforeAll(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'cg-top-tests-'));
  const files: Record<string, string> = {
    'package.json': JSON.stringify({ name: 'app', private: true }),
    '__tests__/fixtures/doubles.ts': `export class Socket {
  write(chunk: string): void {}
}
export class Dialog {
  cancel(): void {}
}
export class FakeResolver {
  resolve(name: string): string { return name; }
}
export class FakeLanguage {
  load(file: string): void {}
}
`,
    '__tests__/uses.ts': `import { Dialog } from './fixtures/doubles';
export function closes(dialog: Dialog): void { dialog.cancel(); }
`,
    'src/resolver.ts': `export interface FrameworkResolver {
  resolve(name: string): string;
}
`,
    'src/transport.ts': `export class SocketTransport {
  write(chunk: string): void {}
}
`,
    'src/language.d.ts': `export declare class Language {
  static load(file: string): Promise<Language>;
}
`,
    'src/shapes.ts': `export class Panel {
  repaint(): void {}
}
`,
    'src/use.ts': `import * as net from 'net';
import * as shapes from './shapes';
export function cancels(prompt: any): void { prompt.cancel(); }
export function settles(waiters: Map<number, { resolve: (v: string) => void }>): void {
  for (const [, waiter] of waiters) waiter.resolve('done');
}
export function asks(frameworks: any): void {
  for (const framework of frameworks) framework.resolve('name');
}
export function sends(socket: net.Socket): void { socket.write('a'); }
export function sendsLater(): void {
  let socket: net.Socket | null = null;
  const onReady = (): void => { socket!.write('b'); };
  socket = net.connect(1);
  onReady();
}
export function sendsUntyped(socket: any): void { socket.write('c'); }
export function paints(panel: shapes.Panel): void { panel.repaint(); }
`,
    'scripts/check.mjs': `export async function check(Language, file) {
  await Language.load(file);
}
`,
  };
  for (const [rel, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), content);
  }
  cg = await CodeGraph.init(root, { index: true });
});

afterAll(() => {
  cg?.close();
  if (root) fs.rmSync(root, { recursive: true, force: true });
});

const callsFrom = (file: string, first: number, last = first): string[] => {
  const ids = cg.getNodesInFile(file).map((n) => n.id);
  return cg.getOutgoingEdgesFrom(ids)
    .filter((e) => e.kind === 'calls' && e.line !== undefined && e.line >= first && e.line <= last)
    .map((e) => cg.getNode(e.target)!)
    .filter((n) => n.kind === 'method')
    .map((n) => `${n.filePath} ${n.qualifiedName}`);
};
const lineOf = (file: string, text: string): number =>
  fs.readFileSync(path.join(root, file), 'utf8').split('\n').findIndex((l) => l.includes(text)) + 1;
const callsAt = (text: string, file = 'src/use.ts'): string[] => callsFrom(file, lineOf(file, text));

describe('a top-level __tests__ folder', () => {
  it('is never what production code calls', () => {
    expect(callsAt('prompt.cancel()')).toEqual([]);
    expect(callsFrom('src/use.ts', 1, 100).filter((t) => t.startsWith('__tests__/'))).toEqual([]);
  });

  it('is still what a test calls', () => {
    expect(callsAt('dialog.cancel()', '__tests__/uses.ts')).toEqual(['__tests__/fixtures/doubles.ts Dialog::cancel']);
  });

  it('leaves no lone method to guess at once its own is out', () => {
    // A promise's own resolver, kept in a map: no FrameworkResolver.
    expect(callsAt('waiter.resolve(')).toEqual([]);
  });

  it('keeps the guess a receiver’s name supports', () => {
    expect(callsAt('framework.resolve(')).toEqual(['src/resolver.ts FrameworkResolver::resolve']);
    expect(callsAt('Language.load(', 'scripts/check.mjs')).toEqual(['src/language.d.ts Language::load']);
    expect(callsAt("socket.write('c')")).toEqual(['src/transport.ts SocketTransport::write']);
  });
});

describe('a receiver typed through a module namespace', () => {
  it('from outside the project calls nothing of the project', () => {
    expect(callsAt("socket.write('a')")).toEqual([]);
    expect(callsAt("socket!.write('b')")).toEqual([]);
  });

  it('of the project’s own still calls that type', () => {
    expect(callsAt('panel.repaint()')).toEqual(['src/shapes.ts Panel::repaint']);
  });
});
