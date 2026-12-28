/** The list of files another file calls into, which the plugin's launcher reads: `src/called-files.ts`. */
import { afterEach, beforeEach, expect, it } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import CodeGraph from '../src/index';
import { getCodeGraphDir } from '../src/directory';

let dir: string;
let cg: CodeGraph;
const write = (file: string, text: string) => fs.writeFileSync(path.join(dir, file), text);
const list = () => path.join(getCodeGraphDir(dir), 'called-files');
const names = () => fs.readFileSync(list(), 'utf8');
beforeEach(async () => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'nervura-called-')));
  write('price.ts', 'export function price() {\n  return 1;\n}\n');
  write('cart.ts', "import { price } from './price';\nexport function cart() {\n  return price();\n}\n");
  write('alone.ts', 'export function a() {\n  return b();\n}\nfunction b() {\n  return 1;\n}\n');
  write('tax.ts', 'export function tax() {\n  return 1;\n}\n');
  write('box.ts', 'export class Box {}\n');
  cg = await CodeGraph.init(dir, { index: true });
});
afterEach(() => { cg.close(); fs.rmSync(dir, { recursive: true, force: true }); });

it('holds the files another file calls, not one that only calls itself', () => {
  expect(names()).toBe('price.ts\n');
  expect(fs.statSync(list()).mode & 0o077).toBe(0);
});

it('gains what an edit starts to call, by a sync', async () => {
  write('cart.ts', "import { tax } from './tax';\nimport { Box } from './box';\nexport function cart() {\n  new Box();\n  return tax();\n}\n");
  await cg.sync();
  // The old name stays until the next full index: it costs a start of the program, and hides nothing.
  expect(names()).toBe('box.ts\nprice.ts\ntax.ts\n');
});

it('is written whole by the first sync of an index that has none', async () => {
  fs.rmSync(list());
  write('alone.ts', 'export function a() {}\n');
  await cg.sync();
  expect(names()).toBe('price.ts\n');
});
