/** `nervura impact` and `nervura affected` name the closest tests, count the rest, and list all with `--all`. Runs the built CLI. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import CodeGraph from '../src/index';

const BIN = path.resolve(__dirname, '../dist/bin/codegraph.js');
let dir: string;
beforeAll(async () => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'nervura-impact-')));
  const write = (file: string, text: string) => {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), text);
  };
  write('src/price.ts', 'export function price(n: number) {\n  return n * 2;\n}\n');
  write('src/cart.ts', "import { price } from './price';\nexport function cart() {\n  return price(1);\n}\n");
  write('src/page.ts', "import { cart } from './cart';\nexport function page() {\n  return cart();\n}\n");
  for (let i = 0; i < 25; i++) write(`src/many${i}.ts`, `import { cart } from './cart';\nexport function many${i}() {\n  return cart();\n}\n`);
  // The one with the most users of its own, last by path.
  write('src/zmain.ts', "import { cart } from './cart';\nexport function zmain() {\n  return cart();\n}\n");
  for (const n of [1, 2]) write(`src/w${n}.ts`, `import { zmain } from './zmain';\nexport function w${n}() {\n  return zmain();\n}\n`);
  write('__tests__/price.test.ts', "import { price } from '../src/price';\nit('a', () => { price(1); });\n");
  for (const n of [1, 2, 3, 4, 5, 6]) write(`__tests__/a${n}.test.ts`, "import { cart } from '../src/cart';\nit('a', () => { cart(); });\n");
  (await CodeGraph.init(dir, { index: true })).close();
});
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));
const run = (...args: string[]) => {
  const result = spawnSync(process.execPath, [BIN, ...args, '-p', dir], { encoding: 'utf8', env: { ...process.env, CODEGRAPH_NO_DAEMON: '1', CODEGRAPH_WASM_RELAUNCHED: '1', NO_COLOR: '1' } });
  expect(result.status, result.stderr).toBe(0);
  return result.stdout;
};
const ALL_TESTS = ['price', 'a1', 'a2', 'a3', 'a4', 'a5', 'a6'].map((name) => `__tests__/${name}.test.ts`);

describe('nervura affected', () => {
  it('shows the five closest tests and counts the rest', () => {
    const out = run('affected', 'src/price.ts');
    expect(out).toContain('Affected test files (7), closest first:');
    expect(out.match(/__tests__\/\w+\.test\.ts/g)).toEqual(ALL_TESTS.slice(0, 5));
    expect(out).toContain('+2 more. --all lists every one.');
  });
  it('keeps every test for --all, --quiet and --json, closest first', () => {
    const all = run('affected', 'src/price.ts', '--all');
    expect(all.match(/__tests__\/\w+\.test\.ts/g)).toEqual(ALL_TESTS);
    expect(all).not.toContain('more');
    expect(run('affected', 'src/price.ts', '--quiet').trim().split('\n')).toEqual(ALL_TESTS);
    expect(JSON.parse(run('affected', 'src/price.ts', '--json')).affectedTests).toEqual(ALL_TESTS);
  });
  it('puts a changed test first', () => {
    expect(run('affected', 'src/price.ts', '__tests__/a6.test.ts', '--quiet').split('\n')[0]).toBe('__tests__/a6.test.ts');
  });
});

describe('nervura impact', () => {
  it('shows who uses it directly and the closest tests, and counts the rest', () => {
    const out = run('impact', 'price');
    expect(out).toMatch(/Used directly in 1 place:\nsrc\/cart\.ts\n\s+function\s+cart:2\n/);
    expect(out).toContain('Closest tests (7):');
    expect(out.match(/__tests__\/\w+\.test\.ts/g)).toEqual(ALL_TESTS.slice(0, 5));
    expect(out).toContain('+2 more');
    expect(out).toContain('--all lists every affected symbol');
    expect(out).not.toContain('page');
  });
  it('caps a long list of users and says so', () => {
    const out = run('impact', 'cart');
    expect(out).toContain('Used directly in 27 places:');
    expect(out).toContain('+7 more');
  });
  it('puts the users that most code depends on first', () => {
    expect(run('impact', 'cart')).toMatch(/Used directly in 27 places:\nsrc\/zmain\.ts\n/);
  });
  it('lists everything with --all, and the tests in --json', () => {
    expect(run('impact', 'price', '--all')).toContain('page');
    const out = JSON.parse(run('impact', 'price', '--json'));
    expect(out.definitions[0].closestTests).toEqual(ALL_TESTS);
    expect(out.affected.length).toBe(out.nodeCount);
  });
});
