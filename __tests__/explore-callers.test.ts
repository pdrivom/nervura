/**
 * "Who calls X": every place that calls it, with the function it stands in,
 * and nothing else. It says which places are a guess and what is missing.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import CodeGraph from '../src/index';
import { DEFAULT_EXPLORE_CAP_CHARS, ToolHandler } from '../src/mcp/tools';

const configured = process.env.CODEGRAPH_EXPLORE_MAX_CHARS;
let dir: string;
let cg: CodeGraph;

beforeAll(() => { delete process.env.CODEGRAPH_EXPLORE_MAX_CHARS; });
afterAll(() => { process.env.CODEGRAPH_EXPLORE_MAX_CHARS = configured; });
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nervura-callers-')); });
afterEach(() => {
  cg?.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

async function index(files: Record<string, string>): Promise<void> {
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), text);
  }
  cg = await CodeGraph.init(dir, { index: true });
}

async function explore(query: string): Promise<string> {
  const result = await new ToolHandler(cg).execute('nervura_explore', { query });
  expect(result.isError).toBeFalsy();
  return result.content[0]!.text!;
}

/** Two classes with a `reset`, and a caller whose receiver has no type. */
const SHOP = {
  'src/cart.ts': 'export class Cart {\n  reset() { return 1; }\n}\n',
  'src/timer.ts': 'export class Timer {\n  reset() { return 2; }\n}\n',
  'src/shop.ts': `import { Cart } from './cart';
import { Timer } from './timer';
export class Shop {
  cart: Cart = new Cart();
  timer: Timer = new Timer();
  close() {
    this.cart.reset();
  }
  leave() {
    this.close();
    this.cart.reset();
    this.cart.reset();
  }
  tick() {
    this.timer.reset();
  }
}
`,
  'src/main.ts': `import { Shop } from './shop';
export function run() {
  const shop = new Shop();
  shop.close();
}
`,
  'src/plugin.ts': `export function plug(host: any) {
  host.deep.cart.reset();
}
export function other(host: any) {
  host.deep.stack.reset();
}
`,
};

describe('who calls a method whose name others share', () => {
  it.each(['Cart reset callers', 'callers of reset Cart', 'Cart.reset callers', 'who calls Cart.reset?', 'where is Cart.reset called', 'what breaks if I change Cart.reset', 'Cart.reset used by'])('%s', async (query) => {
    await index(SHOP);
    const text = await explore(query);
    expect(text).toMatch(/^Cart\.reset — src\/cart\.ts:2-2 {2}reset\(\) \{ return 1; \}/);
    expect(text).toContain('Called from 4 places in 2 files');
    expect(text).toContain('src/shop.ts — Shop.close:7 | Shop.leave:11,12');
    expect(text).not.toContain('Shop.tick');
    expect(text).not.toContain('src/timer.ts');
  });

  it('marks a caller it guessed from the receiver, and lists what it cannot tell apart', async () => {
    await index(SHOP);
    const text = await explore('Cart reset callers');
    expect(text).toContain('src/plugin.ts — ~plug:2');
    expect(text).toContain('~ = a guess');
    expect(text).toMatch(/the index cannot tell, tests left out \(1\) — host\.deep\.stack\.reset src\/plugin\.ts:5 \(other\)/);
  });

  it('goes one level further up while that is short', async () => {
    await index(SHOP);
    const text = await explore('Cart reset callers');
    expect(text).toContain('Shop.close ←\n  src/main.ts — run:4\n  src/shop.ts — Shop.leave:10');
  });

  it('names the object method a call stands in, which the index does not hold', async () => {
    await index({ 'src/walk.ts': `export function mark(n: number) {
  return n;
}
export function walkAll(tree: unknown) {
  mark(0);
  walk(tree, {
    Call(node, { next }) {
      if (node.x) {
        mark(1);
      }
    },
    async Name(node): Promise<void> { 
      each(node, () => {
        mark(2);
      });
    },
    Block: (node) => {
      mark(3);
    },
    done: true,
  });
  tree.forEach(function (n) {
    mark(4);
  });
}
export default {
  setup() {
    mark(5);
  },
};
export function above() {
  walkAll(1);
}
` });
    const text = await explore('who calls mark');
    expect(text).toContain('src/walk.ts — walkAll:5,23 | walkAll.Call:9 | walkAll.Name:14 | walkAll.Block:18 | default.setup:28');
    expect(text).toContain('walkAll ←');
  });

  it('keeps the definitions of a bare name apart', async () => {
    await index(SHOP);
    const text = await explore('reset callers');
    expect(text).toContain('Cart.reset — src/cart.ts:2-2');
    expect(text).toContain('Timer.reset — src/timer.ts:2-2');
    expect(text).toContain('src/shop.ts — Shop.tick:15');
  });

  it('says when the class asked for has no such method', async () => {
    await index(SHOP);
    expect(await explore('Shop.reset callers')).toMatch(/^No `Shop\.reset` in the index\. A guess/);
  });
});

it('adds the callers of the method it overrides', async () => {
  await index({
    'ops.py': 'class Operation:\n    def describe(self):\n        return ""\n\n\nclass AddField(Operation):\n    def describe(self):\n        return "add"\n',
    'run.py': 'from ops import Operation\n\n\ndef show(operation: Operation):\n    return operation.describe()\n',
  });
  const text = await explore('AddField describe callers');
  expect(text).toContain('No call in the index is tied to it.');
  expect(text).toContain('It overrides Operation.describe ops.py:2; calls tied to that may land here:\nrun.py — show:5');
});

it('stays within the cap and says how many places it left out', async () => {
  const files: Record<string, string> = { 'src/hub.ts': 'export function hub() { return 1; }\n' };
  for (let i = 0; i < 200; i++) {
    files[`src/some/long/folder/name/caller-number-${i}.ts`] = `import { hub } from '../../../../hub';\nexport function callerNumber${i}() { return hub(); }\n`;
  }
  await index(files);
  const text = await explore('hub callers');
  expect(text.length).toBeLessThanOrEqual(DEFAULT_EXPLORE_CAP_CHARS);
  expect(text).toContain('Called from 200 places in 200 files');
  const listed = text.match(/callerNumber\d+:2/g)!.length;
  expect(text).toContain(`Incomplete: ${200 - listed} places not listed, for size`);
});

it('says that a file changed since it was indexed', async () => {
  await index(SHOP);
  fs.writeFileSync(path.join(dir, 'src/shop.ts'), `// moved\n${SHOP['src/shop.ts']}`);
  expect(await explore('Cart reset callers')).toContain('lines given in them may have moved — src/shop.ts');
});

it('never names a config file or shows its value (#383)', async () => {
  const SECRET = 'sk-live-DO-NOT-LEAK-2f9a4c7e1b';
  await index({
    'pom.xml': '<project><dependencies><dependency><groupId>org.springframework.boot</groupId><artifactId>spring-boot-starter</artifactId></dependency></dependencies></project>\n',
    'src/main/resources/application.properties': `spring.datasource.password=${SECRET}\n`,
    'src/main/java/com/example/DataConfig.java': `package com.example;
import org.springframework.beans.factory.annotation.Value;
public class DataConfig {
  @Value("\${spring.datasource.password}") private String dbPass;
  public String password() { return dbPass; }
  public String open() { return password(); }
}
`,
  });
  expect(cg.getNodesByKind('constant').some((n) => n.language === 'properties')).toBe(true);
  for (const query of ['password callers', 'DataConfig password callers', 'who uses spring.datasource.password', 'spring.datasource.password callers']) {
    const text = await explore(query);
    expect(text).not.toContain(SECRET);
  }
  const text = await explore('DataConfig password callers');
  expect(text).toContain('DataConfig.open:6');
  expect(text).not.toContain('application.properties');
});

it('leaves other questions to their own answers', async () => {
  await index(SHOP);
  for (const query of ['Cart reset', 'what does Shop.leave call', 'Shop.leave callees', 'Cart Timer callers', 'who uses Cart', 'missingName callers']) {
    expect(await explore(query)).not.toContain('Function:line of every place');
  }
});

it('tells a call at the top of a source file from one at the top of a test', async () => {
  await index({
    'src/reset.ts': 'export function resetAll(x: number) { return x; }\n',
    '__tests__/a.test.ts': "import { resetAll } from '../src/reset';\nresetAll(1);\n",
    'src/boot.ts': "import { resetAll } from './reset';\nresetAll(2);\n",
  });
  const text = await explore('who calls resetAll');
  expect(text).toContain('Called from 1 place in 1 file:\nsrc/boot.ts');
  expect(text).toContain('Tests, 1 place — __tests__/a.test.ts');
});

it('lists no call under another definition when a heading has no room', async () => {
  const files: Record<string, string> = {};
  for (let i = 0; i < 40; i++) files[`src/m${i}.ts`] = 'export function handle() { return 1; }\n';
  for (let i = 0; i < 400; i++) files[`src/u${i}.ts`] = `import { handle } from './m${i % 40}';\nexport function use${i}() { handle(); }\n`;
  await index(files);
  const text = await explore('who calls handle');
  let home = -1;
  let listed = 0;
  for (const line of text.split('\n')) {
    home = Number(/^handle — src\/m(\d+)\.ts/.exec(line)?.[1] ?? home);
    const caller = /^src\/u(\d+)\.ts — /.exec(line);
    if (!caller) continue;
    listed++;
    expect(Number(caller[1]) % 40, line).toBe(home);
  }
  expect(listed).toBeGreaterThan(50);
  expect(text).toMatch(/Incomplete: \d+ places not listed, for size/);
  expect(text).toMatch(/Definitions with no list, for size \(\d+\) — handle src\/m/);
});

it('says when the list of the next callers up is cut', async () => {
  const deep = `src/${'long_directory_name/'.repeat(9)}`;
  const files: Record<string, string> = { 'src/t.ts': 'export function target() { return 1; }\n' };
  for (let i = 0; i < 10; i++) {
    files[`src/c${i}.ts`] = `import { target } from './t';\nexport function mid${i}() { target(); }\n`;
    for (let j = 0; j < 4; j++) files[`${deep}u${i}_${j}.ts`] = `import { mid${i} } from '${'../'.repeat(9)}c${i}';\nexport function up${i}_${j}() { mid${i}(); }\n`;
  }
  await index(files);
  expect(await explore('who calls target')).toContain('Incomplete: who calls those is cut, for size.');
});

it('counts two untied calls on one line as the one place it lists', async () => {
  await index({
    'src/a.ts': 'export class Cart { reset() { return 1; } }\nexport class Beta { reset() { return 2; } }\n',
    'src/ok.ts': "import { Cart } from './a';\nexport class App { cart: Cart = new Cart();\n f() { this.cart.reset(); } }\n",
    'src/z.ts': 'declare const o: any;\nexport function go() { o.a.cart.reset(); o.b.cart.reset(); }\n',
  });
  expect(await explore('Cart reset callers')).toContain('Called from 2 places in 2 files:');
});

it('uses available space for a busy file and names callers in test helpers separately', async () => {
  const calls = Array.from({ length: 60 }, (_, i) =>
    `export function longDescriptiveName${i}() { return sharedTarget(); }`);
  await index({
    'src/logic.ts': ['export function sharedTarget() { return 1; }', ...calls].join('\n'),
    'tests/utils.ts': "import { sharedTarget } from '../src/logic';\nexport function helper() { return sharedTarget(); }",
  });
  const reply = await explore('Who calls sharedTarget?');
  expect(reply).toContain('longDescriptiveName59:61');
  expect(reply).toContain('Tests, 1 place — tests/utils.ts (helper)');
  expect(reply.length).toBeLessThanOrEqual(DEFAULT_EXPLORE_CAP_CHARS);
});

it('separates a destructured reference from the actual call', async () => {
  await index({
    'src/reminder.ts': 'export function showReminder() { return 1; }',
    'src/session.ts': `export function start() {
  const { showReminder } = require('./reminder') as typeof import('./reminder');
  return showReminder();
}`,
  });
  const text = await explore('Who calls showReminder?');
  expect(text).toContain('1 call site, 1 non-call reference in 1 file');
});
