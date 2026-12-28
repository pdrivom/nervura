/**
 * A long run of blank lines costs what its size asks for.
 *
 * It did not. A pattern such as `^\s*import` with the `m` flag begins at every
 * line, and `\s` matches a line break too, so from each blank line it read to
 * the end of the run before giving up: the square of the run. One such pattern
 * was tried on every file of every language (the Erlang `-callback`), and each
 * language's imports, package and namespace were read with more of them. A file
 * of one function and 80,000 empty lines took 15 seconds, and 300,000 minutes.
 *
 * Each case puts the run where the patterns read, between the head of a file
 * and the declarations or imports they look for, and checks that what stands
 * after the run is still found.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import CodeGraph from '../src/index';
import type { Node } from '../src/types';
import { hasSynthesisPattern } from '../src/resolution/callback-synthesizer';

vi.setConfig({ testTimeout: 240_000, hookTimeout: 60_000 });

/** What a case may take: each takes a second or two, and took from half a minute to many. */
const ALLOWED_MS = 15_000;

const BLANK = '\n'.repeat(150_000);

describe('a file with a long run of blank lines', () => {
  let dir: string;
  let cg: CodeGraph | null = null;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nervura-blank-lines-'));
  });

  afterEach(() => {
    cg?.close();
    cg = null;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  /** Writes the files, indexes them, and returns how long indexing took. */
  async function index(files: Record<string, string>): Promise<number> {
    for (const [file, content] of Object.entries(files)) {
      const full = path.join(dir, file);
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, content);
    }
    cg = await CodeGraph.init(dir);
    const started = Date.now();
    await cg.indexAll();
    return Date.now() - started;
  }

  const named = (file: string, name: string): Node => {
    const found = cg!.getNodesInFile(file).filter((n) => n.name === name && n.kind !== 'import');
    expect(found.map((n) => n.kind), `${name} in ${file}`).toHaveLength(1);
    return found[0]!;
  };
  const callersOf = (node: Node): string[] => cg!.getCallers(node.id).map((c) => c.node.name).sort();

  it('TypeScript: at the end of the file', async () => {
    expect(await index({ 'a.ts': `export function a() { return 1; }${BLANK}` })).toBeLessThan(ALLOWED_MS);
    expect(named('a.ts', 'a').startLine).toBe(1);
  });

  it('TypeScript: Windows line endings, with spaces left on the blank lines', async () => {
    const text = `export function a() { return b(); }${'  \r\n'.repeat(100_000)}export function b() { return 1; }\r\n`;
    expect(await index({ 'a.ts': text })).toBeLessThan(ALLOWED_MS);
    expect(callersOf(named('a.ts', 'b'))).toEqual(['a']);
  });

  it('Java: a package and an import after the run', async () => {
    expect(await index({
      'app/A.java': `// Head.${BLANK}package app;${BLANK}import lib.B;\n\nclass A { int a() { return new B().b(); } }\n`,
      'lib/B.java': 'package lib;\n\npublic class B { public int b() { return 1; } }\n',
      'other/B.java': 'package other;\n\npublic class B { public int b() { return 2; } }\n',
    })).toBeLessThan(ALLOWED_MS);
    expect(callersOf(named('lib/B.java', 'b'))).toEqual(['a']);
    expect(callersOf(named('other/B.java', 'b'))).toEqual([]);
  });

  it('C#: a using and a namespace after the run', async () => {
    expect(await index({
      'App/A.cs': `// Head.${BLANK}using Lib;${BLANK}namespace App;\n\nclass A { int Run() { return new B().Count(); } }\n`,
      'Lib/B.cs': 'namespace Lib;\n\npublic class B { public int Count() { return 1; } }\n',
    })).toBeLessThan(ALLOWED_MS);
    expect(callersOf(named('Lib/B.cs', 'Count'))).toEqual(['Run']);
  });

  it('Kotlin: a package and an import after the run', async () => {
    expect(await index({
      'app/A.kt': `// Head.${BLANK}package app${BLANK}import lib.B\n\nclass A { fun a() = B().b() }\n`,
      'lib/B.kt': 'package lib\n\nclass B { fun b() = 1 }\n',
    })).toBeLessThan(ALLOWED_MS);
    expect(callersOf(named('lib/B.kt', 'b'))).toEqual(['a']);
  });

  it('PHP: a namespace and a use after the run', async () => {
    expect(await index({
      'app/A.php': `<?php${BLANK}namespace App;${BLANK}use Lib\\B;\n\nclass A { function a() { return (new B())->b(); } }\n`,
      'lib/B.php': '<?php\nnamespace Lib;\n\nclass B { function b() { return 1; } }\n',
    })).toBeLessThan(ALLOWED_MS);
    expect(callersOf(named('lib/B.php', 'b'))).toEqual(['a']);
  });

  it('a comment: blank lines above a starred line are still dropped with its star, and no others', async () => {
    const text = `/**\n * one\n${BLANK}   \n * two\n *\n\n * three\n\n\n four */\nexport function a() { return 1; }\n`;
    expect(await index({ 'a.ts': text })).toBeLessThan(ALLOWED_MS);
    expect(named('a.ts', 'a').docstring).toBe('one\ntwo\nthree\n\n\n four');
  });

  it('an Erlang callback after the run is still a reason to look for its implementers', () => {
    const started = Date.now();
    expect(hasSynthesisPattern('x.erl', `-module(x).${BLANK}  -callback init(term()) -> ok.\n`)).toBe(true);
    expect(hasSynthesisPattern('x.erl', `-module(x).${BLANK}`)).toBe(false);
    expect(Date.now() - started).toBeLessThan(ALLOWED_MS);
  });
});
