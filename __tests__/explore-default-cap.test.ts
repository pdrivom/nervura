/**
 * What an agent gets with nothing configured: an answer inside the 8,000
 * character cap that still shows where each call is made and leads, and every
 * definition the query named.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import CodeGraph from '../src/index';
import { DEFAULT_EXPLORE_CAP_CHARS, ToolHandler } from '../src/mcp/tools';
import { SERVER_INSTRUCTIONS } from '../src/mcp/server-instructions';

describe('explore with no cap configured', () => {
  let dir: string;
  let cg: CodeGraph;
  const configured = process.env.CODEGRAPH_EXPLORE_MAX_CHARS;

  beforeAll(async () => {
    delete process.env.CODEGRAPH_EXPLORE_MAX_CHARS;
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nervura-default-cap-'));
    const filler = (n: number) => Array.from({ length: n }, (_, i) => `  total += ${i}; // step ${i} of the running sum`).join('\n');
    fs.writeFileSync(path.join(dir, 'start.ts'), `import { middleStep } from './middle';\nexport function startHere() {\n  let total = 0;\n${filler(120)}\n  return middleStep(total);\n}\n`);
    fs.writeFileSync(path.join(dir, 'middle.ts'), `import { finalStep } from './final';\nexport function middleStep(total: number) {\n${filler(120)}\n  return finalStep(total);\n}\n`);
    fs.writeFileSync(path.join(dir, 'final.ts'), `export function finalStep(total: number) {\n${filler(120)}\n  return total;\n}\n`);
    cg = await CodeGraph.init(dir, { index: true });
  });

  afterAll(() => {
    process.env.CODEGRAPH_EXPLORE_MAX_CHARS = configured;
    cg.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('keeps the path, the line of each call and every named definition', async () => {
    const result = await new ToolHandler(cg).execute('nervura_explore', { query: 'startHere middleStep finalStep' });
    const text = result.content[0]!.text!;
    expect(text.length).toBeLessThanOrEqual(DEFAULT_EXPLORE_CAP_CHARS);
    expect(text).toMatch(/^124\treturn middleStep\(total\);  → middleStep$/m);
    for (const name of ['startHere', 'middleStep', 'finalStep']) expect(text).toMatch(new RegExp(`^\\d+\\t.*function ${name}`, 'm'));
  });

  it('sends short instructions with every session', () => {
    expect(SERVER_INSTRUCTIONS.length).toBeLessThan(1500);
  });
});
