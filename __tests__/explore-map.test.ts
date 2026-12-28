/**
 * The map `nervura_explore` answers a broad question with, over real indexed
 * projects: what it says of each folder, where that comes from, and what it
 * must never show.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import CodeGraph from '../src/index';
import { openingSentence, readmeSentence } from '../src/graph/file-description';
import { ToolHandler } from '../src/mcp/tools';

const HEADING = 'Map of this project';
let dir: string;
let outside: string;
let cg: CodeGraph;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nervura-map-'));
  outside = fs.mkdtempSync(path.join(os.tmpdir(), 'nervura-map-outside-'));
});
afterEach(() => {
  cg?.close();
  fs.rmSync(dir, { recursive: true, force: true });
  fs.rmSync(outside, { recursive: true, force: true });
});

function write(files: Record<string, string>): void {
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), text);
  }
}
async function index(files: Record<string, string>): Promise<void> {
  write(files);
  cg = await CodeGraph.init(dir, { index: true });
}
async function explore(query = 'project architecture overview'): Promise<string> {
  const result = await new ToolHandler(cg).execute('nervura_explore', { query });
  expect(result.isError).toBeFalsy();
  return result.content[0]!.text!;
}
const lineOf = (text: string, start: string) => text.split('\n').find((line) => line.trim().startsWith(start)) ?? '';

const SHOP = {
  'README.md': '# Shop\n\n[![CI](https://x.test/b.svg)](https://x.test)\n\nSells [things](https://x.test) to people. It is small.\n',
  'src/orders/index.ts': `/**
 * Orders
 *
 * Places orders and keeps their state. Nothing else does.
 */
import { charge } from '../payments/charge';
import { save } from '../storage/save';
export function placeOrder(n: number) { save(n); return charge(n); }
export function cancelOrder(n: number) { save(-n); return charge(-n); }
`,
  'src/payments/charge.ts': `// Copyright (c) 2020 Someone. All rights reserved.
import { save } from '../storage/save';
export function charge(n: number) { save(n); return n * 2; }
export function refund(n: number) { return charge(-n); }
`,
  'src/storage/README.md': 'Writes records to disk.\n',
  'src/storage/save.ts': 'export function save(n: number) { return n; }\nexport function load() { return 1; }\n',
  'src/cli.ts': `#!/usr/bin/env node
/** Command line for the shop. */
import { placeOrder } from './orders';
import { refund } from './payments/charge';
placeOrder(1);
refund(1);
`,
  'src/routes.ts': "import express from 'express';\nimport { placeOrder } from './orders';\nexport const app = express();\napp.get('/orders', (req, res) => { placeOrder(1); });\n",
  'tests/orders.test.ts': "import express from 'express';\nimport { placeOrder } from '../src/orders';\nplaceOrder(3);\nconst app = express();\napp.get('/only-in-a-test', () => placeOrder(2));\n",
};

describe('a broad question', () => {
  it('is answered with the folders, what each does, what it uses and where to start', async () => {
    await index(SHOP);
    const map = await explore();
    expect(map).toContain(HEADING);
    expect(map).toContain('Sells things to people. [README.md]');
    expect(lineOf(map, 'src/orders/')).toMatch(/Places orders and keeps their state\. \[index\.ts\].*uses .*(payments|storage)/);
    expect(lineOf(map, 'src/storage/')).toContain('Writes records to disk. [README.md]');
    expect(lineOf(map, 'src/payments/')).toMatch(/no description found; .*charge/);
    expect(map).not.toMatch(/copyright/i);
    expect(lineOf(map, 'tests:')).toContain('tests/');
    expect(map).toMatch(/Start here[^]*src\/cli\.ts - Command line for the shop\./);
    expect(map.length).toBeLessThanOrEqual(3000);
  });

  it('counts the routes the project serves and not those in its tests', async () => {
    await index(SHOP);
    expect(await explore()).toMatch(/1 route\b.*src\/routes\.ts/);
    cg.close();
    fs.rmSync(path.join(dir, 'src/routes.ts'));
    cg = await CodeGraph.open(dir);
    await cg.sync();
    expect(await explore()).not.toMatch(/\broutes?\b.*:/);
  });

  it('gives the same map for every phrasing, and leaves questions about code alone', async () => {
    await index(SHOP);
    const map = await explore('where do I start');
    expect(await explore('how is this organised')).toBe(map);
    for (const query of ['orders architecture', 'placeOrder', 'placeOrder charge', 'src/orders overview', 'how are orders placed']) {
      expect(await explore(query)).not.toContain(HEADING);
    }
  });

  it('shows a change to the project once it is indexed', async () => {
    await index(SHOP);
    expect(await explore()).not.toContain('src/email/');
    write({ 'src/email/index.ts': '/** Sends receipts to buyers. */\nexport function send() { return 1; }\n' });
    await cg.sync();
    expect(lineOf(await explore(), 'src/email/')).toContain('Sends receipts to buyers.');
  });

  it('does not quote a file that changed after it was indexed', async () => {
    await index(SHOP);
    write({ 'src/orders/index.ts': '/** Written since the index was built. */\nexport const x = 1;\n' });
    const map = await explore();
    expect(map).not.toContain('Written since');
    expect(lineOf(map, 'src/orders/')).toContain('no description found');
  });
});

describe('what the map must never show', () => {
  it('a value or a comment from a configuration file or a manifest', async () => {
    await index({
      ...SHOP,
      'config/index.yml': '# secret-comment password hunter2\npassword: hunter2\n',
      'config/application.properties': '# db secret-comment\nspring.datasource.password=hunter2\n',
      'package.json': '{"name":"hunter2-name","description":"hunter2 text","main":"src/hunter2.js"}',
    });
    const map = await explore();
    expect(map).toContain(HEADING);
    expect(map).not.toMatch(/hunter2|secret-comment|datasource/);
  });

  it('a comment from another kind of settings file', async () => {
    await index({ ...SHOP, 'conf/main.xml': '<!-- hunter2 is the password for the store. -->\n<mapper namespace="a.b"><select id="x">select 1</select></mapper>\n' });
    expect(await explore()).not.toContain('hunter2');
  });

  it.runIf(process.platform !== 'win32')('a settings file a README links to', async () => {
    write({ ...SHOP, 'settings.env': 'The password for the store is hunter2.\n' });
    fs.rmSync(path.join(dir, 'README.md'));
    fs.symlinkSync('settings.env', path.join(dir, 'README.md'));
    cg = await CodeGraph.init(dir, { index: true });
    const map = await explore();
    expect(map).toContain(HEADING);
    expect(map).not.toContain('hunter2');
  });

  it.runIf(process.platform !== 'win32')('text from outside the project, through a link', async () => {
    fs.writeFileSync(path.join(outside, 'private.md'), 'Outside text that is private.\n');
    write(SHOP);
    fs.mkdirSync(path.join(dir, 'src/payments'), { recursive: true });
    fs.symlinkSync(path.join(outside, 'private.md'), path.join(dir, 'src/payments/README.md'));
    fs.rmSync(path.join(dir, 'README.md'));
    fs.symlinkSync(path.join(outside, 'private.md'), path.join(dir, 'README.md'));
    cg = await CodeGraph.init(dir, { index: true });
    expect(await explore()).not.toContain('Outside text');
  });
});

describe('projects of other shapes', () => {
  it('lists the files of a project with no folders', async () => {
    await index({
      'main.py': '"""Runs the converter."""\nfrom convert import convert\nconvert(1)\n',
      'convert.py': 'def convert(x):\n    return x\n\ndef back(x):\n    return convert(x)\n',
    });
    const map = await explore();
    expect(map).toMatch(/in the project's top folder \(2\).*convert\.py/);
    expect(map).toMatch(/Start here[^]*main\.py - Runs the converter\./);
  });

  it('still maps a project that is all examples', async () => {
    await index({
      'examples/one/index.js': '/** The first example of use. */\nexport function one() { return 1; }\n',
      'examples/two/index.js': '/** The second example of use. */\nexport function two() { return 2; }\n',
    });
    const map = await explore();
    expect(map).toContain('The first example of use.');
    expect(map).toContain('The second example of use.');
  });

  it('goes straight to the folder that forks, as in a Maven project', async () => {
    const java = (name: string, doc: string) => `/** ${doc} */\npackage org.acme.${name.toLowerCase()};\n\npublic class ${name} { public int run() { return 1; } }\n`;
    await index({
      'src/main/java/org/acme/owner/Owner.java': java('Owner', 'Keeps owners of pets.'),
      'src/main/java/org/acme/visit/Visit.java': java('Visit', 'Books visits to the vet.'),
      'src/test/java/org/acme/owner/OwnerTests.java': java('OwnerTests', 'Tests.'),
    });
    const map = await explore();
    expect(lineOf(map, 'src/main/java/org/acme/owner/')).toContain('Keeps owners of pets.');
    expect(lineOf(map, 'src/main/java/org/acme/visit/')).toContain('Books visits to the vet.');
  });

  it('names the program of a Go project by its main function and package comments', async () => {
    await index({
      'go.mod': 'module acme.test/tool\n\ngo 1.22\n',
      'cmd/tool/main.go': '// Tool prints greetings.\npackage main\n\nimport "acme.test/tool/greet"\n\nfunc main() { greet.Hello() }\n',
      'greet/hello.go': '// Copyright 2020 The Authors.\n// Licensed under the MIT licence.\n\n// Package greet builds greetings.\npackage greet\n\nfunc Hello() string { return "hi" }\n',
    });
    const map = await explore();
    expect(lineOf(map, 'greet/')).toContain('Package greet builds greetings. [hello.go]');
    expect(map).toMatch(/Start here[^]*cmd\/tool\/main\.go - Tool prints greetings\./);
  });

  it('starts a Python project at what is meant to be run, not at any file with code outside a function', async () => {
    await index({
      'tool/__init__.py': '',
      'tool/__main__.py': '"""Runs the tool from the command line."""\nfrom tool.core import run\nrun()\n',
      'tool/core.py': 'def run():\n    return 1\n\ndef register(f):\n    return f\n',
      'tool/tags.py': 'from tool.core import register, run\nregister(run)\n',
      'scripts/release.py': '"""Makes a release."""\nfrom tool.core import run\n\nif __name__ == "__main__":\n    run()\n',
    });
    const map = await explore();
    const starts = map.slice(map.indexOf('Start here'));
    expect(starts).toContain('tool/__main__.py - Runs the tool from the command line.');
    expect(starts).toContain('scripts/release.py - Makes a release.');
    expect(starts).not.toContain('tool/tags.py');
  });

  it('does not count settings as code, or the helpers of a test folder as a part of the program', async () => {
    await index({
      ...SHOP,
      'settings/app.yml': 'a: 1\nb: 2\nc: 3\n',
      'tests/helpers.ts': 'export function makeOrder() { return 1; }\n',
      'tests/more.test.ts': "import { makeOrder } from './helpers';\nmakeOrder();\n",
    });
    const map = await explore();
    expect(map).not.toContain('settings/');
    expect(map.split('\n').some((line) => line.startsWith('tests/'))).toBe(false);
    expect(lineOf(map, 'tests:')).toBe('tests: tests/ (3)');
  });

  it("says that a folder's number leaves out the tests inside it", async () => {
    await index({ ...SHOP, 'src/orders/test/orders.test.ts': "import { placeOrder } from '../index';\nplaceOrder(4);\n" });
    const map = await explore();
    const files = Object.keys(SHOP).filter((file) => /^src\/orders\/.*\.ts$/.test(file)).length;
    expect(lineOf(map, 'src/orders/')).toContain(`src/orders/ (${files})`);
    expect(map).toContain("A folder's number counts its indexed code files without the tests inside it, so the folder can hold more.");
  });

  it('names a neighbour the short way', async () => {
    await index({
      'Cargo.toml': '[workspace]\nmembers = ["crates/a", "crates/b"]\n',
      'crates/a/Cargo.toml': '[package]\nname = "a"\nversion = "0.1.0"\n',
      'crates/a/src/lib.rs': '//! Reads the input lines.\npub fn read() -> i32 { 1 }\npub fn two() -> i32 { read() }\n',
      'crates/b/Cargo.toml': '[package]\nname = "b"\nversion = "0.1.0"\n[dependencies]\na = { path = "../a" }\n',
      'crates/b/src/lib.rs': '//! Prints the output lines.\nuse a::read;\npub fn print() -> i32 { read() }\npub fn three() -> i32 { a::two() }\n',
    });
    expect(lineOf(await explore(), 'crates/b/src/')).toMatch(/uses a\/src$/);
  });

  it('says one folder uses another only where an import backs it', async () => {
    const files: Record<string, string> = {
      'base/a.ts': "import { spawn } from 'child_process';\nimport { emit } from 'electron-like';\nexport function start(x: { launchIt(): void }) { x.launchIt(); return spawn('x', emit); }\nexport function helper() { return 1; }\n",
      'base/b.ts': "import { helper } from './a';\nexport class Quiet extends LoudThing { go() { return helper(); } }\n",
      'plugins/run.ts': "export const child_process = 1;\nexport class LoudThing { launchIt() { return 1; } }\nexport function emit() { return 2; }\n",
      'app/use.ts': "import { helper } from '../base/a';\nexport function use() { return helper(); }\n",
    };
    await index(files);
    const map = await explore();
    expect(lineOf(map, 'base/')).not.toContain('plugins');
    expect(lineOf(map, 'app/')).toMatch(/uses base$/);
  });

  it('claims no link from a shared name when the only imports stay inside a folder', async () => {
    await index({
      'cli/src/main.rs': 'mod util;\nuse crate::util::help;\nuse outside::Args;\nfn main() { help(); let a = Args::new(); }\n',
      'cli/src/util.rs': 'pub fn help() -> i32 { 1 }\n',
      'shim/src/app.rs': 'pub struct Args { n: i32 }\nimpl Args { pub fn new() -> Args { Args { n: 1 } } }\n',
    });
    expect(lineOf(await explore(), 'cli/src/')).toMatch(/no links to other folders found$/);
  });

  it('starts at a program only its own tests import, and not at a build script', async () => {
    await index({
      'cli.ts': "/** Runs the shop from a terminal. */\nimport { a } from './lib/a';\nexport function run() { return a(); }\nrun();\n",
      'lib/a.ts': 'export function a() { return 1; }\n',
      'tests/cli.test.ts': "import { run } from '../cli';\nrun();\n",
      'build.rs': '//! Prepares the build.\nfn main() { println!("x"); }\n',
    });
    const map = await explore();
    const starts = map.slice(map.indexOf('Start here'));
    expect(starts).toContain('cli.ts - Runs the shop from a terminal.');
    expect(starts).not.toContain('build.rs -');
  });

  it('keeps hundreds of folders inside the limit and says how many it left out', async () => {
    const files: Record<string, string> = {};
    for (let i = 0; i < 300; i++) files[`service_${i}/index.ts`] = `/** ${'Handles one of many kinds of work for this product. '.repeat(1)}*/\nexport function run${i}() { return ${i}; }\n`;
    await index(files);
    const map = await explore();
    expect(map.length).toBeLessThanOrEqual(3000);
    const shown = map.split('\n').filter((line) => line.startsWith('service_')).length;
    expect(shown).toBeGreaterThan(5);
    expect(map).toContain(`${300 - shown} smaller folders`);
  }, 60_000);
});

describe('openingSentence', () => {
  it.each([
    ['/**\n * Context Builder\n *\n * Builds rich context, e.g. for tasks. More here.\n */\ncode', 'Builds rich context, e.g. for tasks.'],
    ['#!/usr/bin/env node\n// Runs the gate.\nx()', 'Runs the gate.'],
    ['"""Django admin site.\n\nLonger text."""\n', 'Django admin site.'],
    ['# -*- coding: utf-8 -*-\n# Reads the tables.\nimport x\n', 'Reads the tables.'],
    ['//! codegraph-kernel — native extraction kernel (napi-rs).\n//!\n//! More.\n', 'codegraph-kernel — native extraction kernel (napi-rs).'],
    ['/* Redis Object implementation.\n *\n * Copyright (c) 2009\n */\n', 'Redis Object implementation.'],
    ['/*\n * Copyright (c) 2009, Someone\n * All rights reserved.\n *\n * Licensed under BSD.\n */\n/* Talks to sockets and pipes. */\n', 'Talks to sockets and pipes.'],
    ['<?php\n/** Sends the mail to users. */\n', 'Sends the mail to users.'],
    ['/** Reads {@link Config} from <b>disk</b>. */\n', 'Reads Config from disk.'],
    ['-- Creates the tables we need.\nselect 1;\n', 'Creates the tables we need.'],
    ['/* Server.\n *\n * Portions of this file are available under BSD3 terms; see CONTRIBUTIONS. */\n', null],
    ['/* global Foo, Bar */\n/* Shows the calendar widget. */\n', 'Shows the calendar widget.'],
    ['/* eslint-disable no-console */\nx()', null],
    ['// @ts-nocheck\nx()', null],
    ['// Code generated by protoc. DO NOT EDIT.\npackage x\n', null],
    ['// =====================\nx()', null],
    ['import x from "y";\n/** Not about the file at all. */\nfunction f() {}', null],
    ['const x = 1;', null],
    ['', null],
  ])('%j', (text, sentence) => { expect(openingSentence(text)).toBe(sentence); });

  it('is one short line whatever the comment holds', () => {
    const long = openingSentence(`/** ${'word '.repeat(400)}\u001b[31m\u0007\n * next\n */`)!;
    expect(long.length).toBeLessThanOrEqual(140);
    expect(long).toMatch(/…$/);
    // eslint-disable-next-line no-control-regex
    expect(openingSentence('/** One \u001b[31m two\u0007 three\r\n * four five. */')).not.toMatch(/[\u0000-\u001f\u007f]/);
  });
});

describe('readmeSentence', () => {
  it.each([
    ['# T\n\n![x](y)\n\n<p>html</p>\n\n> quote\n\n- item\n\nDoes **one** [thing](u) well. And more.\n', 'Does one thing well.'],
    ['Title\n=====\n\n.. image:: x.png\n\nBuilds web sites quickly.\n', 'Builds web sites quickly.'],
    ['```sh\nnpm i thing\n```\n\nInstalls the tool for you.\n', 'Installs the tool for you.'],
    ['# Gin\n\nWe are excited to announce release 2.0!\n\nSee the slides at [this page](u) first.\n\nThis document is a quick start guide.\n\nGin is a web framework for Go.\n', 'Gin is a web framework for Go.'],
    ['# N\n\n*N* is the Portuguese word for something.\n\nMakes agents cheaper to run.\n', 'Makes agents cheaper to run.'],
    ['# R\n\nR is used for many things, including:\n\n- a\n\nR stores data in memory.\n', 'R stores data in memory.'],
    ['Spreads work over all the threads. jemalloc came first.\n', 'Spreads work over all the threads.'],
    ['# Only a title\n', null],
  ])('%j', (text, sentence) => { expect(readmeSentence(text)).toBe(sentence); });
});
