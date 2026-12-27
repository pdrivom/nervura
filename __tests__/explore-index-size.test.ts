/** An answer needs the number of files and whether anything was parsed, not every total: counting each edge took longer the larger the project. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import CodeGraph from '../src/index';
import { ToolHandler } from '../src/mcp/tools';

let dir: string;
let cg: CodeGraph;
beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'index-size-'));
  fs.writeFileSync(path.join(dir, 'a.ts'), 'export function first() { return second(); }\nexport function second() { return 1; }\n');
  cg = CodeGraph.initSync(dir);
});
afterEach(() => { vi.restoreAllMocks(); cg.destroy(); fs.rmSync(dir, { recursive: true, force: true }); });

it('tells an empty index from one with symbols', async () => {
  expect(cg.getIndexSize()).toEqual({ fileCount: 0, hasNodes: false });
  await cg.indexAll();
  expect(cg.getIndexSize()).toEqual({ fileCount: cg.getStats().fileCount, hasNodes: true });
});

it.each(['8000', '100000'])('answers and lists its tools without counting the graph, at a cap of %s', async (cap) => {
  await cg.indexAll();
  vi.stubEnv('CODEGRAPH_EXPLORE_MAX_CHARS', cap);
  const counted = vi.spyOn(cg, 'getStats');
  const tools = new ToolHandler(cg);
  for (const query of ['first second', 'first', 'how does first reach second?']) {
    const { content } = await tools.execute('nervura_explore', { query });
    expect(content[0]!.text).toContain('second');
  }
  expect(tools.getTools().map((tool) => tool.name)).toContain('nervura_explore');
  expect(counted).not.toHaveBeenCalled();
  vi.unstubAllEnvs();
});
