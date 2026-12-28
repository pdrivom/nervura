/** Which tests are named first for a changed function or file: `src/graph/closest-tests.ts`. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import CodeGraph from '../src/index';
import { closestTests, namesItsSource, rankTestFiles } from '../src/graph/closest-tests';

const FILES: Record<string, string> = {
  'src/price.ts': 'export function price(n: number) {\n  return n * 2;\n}\nexport function lonely() {\n  return 1;\n}\n',
  'src/cart.ts': "import { price } from './price';\nexport function cart() {\n  return price(1);\n}\n",
  // One direct call, and named after the file.
  '__tests__/price.test.ts': "import { price } from '../src/price';\nit('a', () => { price(1); });\n",
  // Two direct calls.
  '__tests__/busy.test.ts': "import { price } from '../src/price';\nit('a', () => { price(1); });\nit('b', () => { price(2); });\n",
  '__tests__/also.test.ts': "import { price } from '../src/price';\nit('a', () => { price(1); });\n",
  // Seven calls in a row: more than are followed from the first.
  'src/chain.ts': Array.from({ length: 7 }, (_, i) => `export function c${i}() {\n  return ${i === 0 ? 1 : `c${i - 1}()`};\n}\n`).join(''),
  '__tests__/chain.test.ts': "import { c6 } from '../src/chain';\nit('a', () => { c6(); });\n",
  // One call away, however often.
  '__tests__/cart.test.ts': "import { cart } from '../src/cart';\nit('a', () => { cart(); });\nit('b', () => { cart(); });\nit('c', () => { cart(); });\n",
};
let dir: string;
let cg: CodeGraph;
beforeAll(async () => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'nervura-closest-')));
  for (const [file, text] of Object.entries(FILES)) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), text);
  }
  cg = await CodeGraph.init(dir, { index: true });
});
afterAll(() => { cg.close(); fs.rmSync(dir, { recursive: true, force: true }); });
const node = (name: string) => cg.getNodesByName(name).filter((n) => n.kind === 'function');

describe('the closest tests of a function', () => {
  it('are the nearest by calls, then the one named after its file, then the ones that call it most, then by path', () => {
    expect(closestTests(cg, node('price'))).toEqual({
      files: ['__tests__/price.test.ts', '__tests__/busy.test.ts', '__tests__/also.test.ts', '__tests__/cart.test.ts'], open: false,
    });
  });

  it('says when it stopped before the end', () => {
    expect(closestTests(cg, node('c0'))).toEqual({ files: [], open: true });
    expect(closestTests(cg, node('c2'))).toEqual({ files: ['__tests__/chain.test.ts'], open: false });
  });

  it('are none where no test reaches it', () => {
    expect(closestTests(cg, node('lonely'))).toEqual({ files: [], open: false });
  });
});

describe('the closest tests of a file', () => {
  it('keep every test, the closest first', () => {
    const distance = new Map([['__tests__/cart.test.ts', 2], ['__tests__/also.test.ts', 1], ['__tests__/busy.test.ts', 1], ['__tests__/price.test.ts', 1]]);
    expect(rankTestFiles(cg, ['src/price.ts'], distance)).toEqual(['__tests__/price.test.ts', '__tests__/busy.test.ts', '__tests__/also.test.ts', '__tests__/cart.test.ts']);
  });
});

it.each([
  ['a/price.test.ts', 'src/price.ts', true], ['price_test.go', 'price.go', true], ['tests/test_price.py', 'app/price.py', true],
  ['PriceTest.java', 'Price.java', true], ['PriceTests.cs', 'Price.cs', true], ['spec/price_spec.rb', 'lib/price.rb', true],
  ['a/prices.test.ts', 'src/price.ts', false], ['a/index.test.ts', 'src/price.ts', false], ['src/price/__tests__/index.test.ts', 'src/price/index.ts', true],
])('%s names its source %s: %s', (test, source, expected) => {
  expect(namesItsSource(test, source)).toBe(expected);
});
