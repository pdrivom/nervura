/**
 * An answer asked for right after an edit includes the edit: the watcher's
 * pending files are synced before the answer is built, not after its quiet window.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import CodeGraph from '../src/index';
import { ToolHandler } from '../src/mcp/tools';
import { __emitWatchEventForTests } from '../src/sync/watcher';

describe('sync before answering', () => {
  let dir: string;
  let cg: CodeGraph;
  let handler: ToolHandler;

  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nervura-sync-first-'));
    fs.writeFileSync(path.join(dir, 'base.ts'), 'export function baseFn() { return 1; }\n');
    fs.writeFileSync(path.join(dir, 'one.ts'), "import { baseFn } from './base';\nexport function callerOne() { return baseFn(); }\n");
    cg = await CodeGraph.init(dir, { index: true });
    // A quiet window far longer than the test: only the tool call can sync.
    cg.watch({ debounceMs: 60_000 });
    await cg.waitUntilWatcherReady();
    handler = new ToolHandler(cg);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    cg.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  async function ask(): Promise<string> {
    const result = await handler.execute('nervura_explore', { query: 'baseFn' });
    return result.content[0]!.text!;
  }

  /** Three files, so the watcher's short window for a lone save does not apply. */
  function edit(): void {
    fs.writeFileSync(path.join(dir, 'one.ts'), "import { baseFn } from './base';\nexport function renamedOne() { return baseFn(); }\n");
    fs.writeFileSync(path.join(dir, 'two.ts'), "import { baseFn } from './base';\nexport function callerTwo() { return baseFn(); }\n");
    fs.writeFileSync(path.join(dir, 'three.ts'), "import { baseFn } from './base';\nexport function callerThree() { return baseFn(); }\n");
    for (const file of ['one.ts', 'two.ts', 'three.ts']) __emitWatchEventForTests(dir, file);
  }

  it('includes an edit made just before the question', async () => {
    edit();
    const text = await ask();
    expect(text).toContain('renamedOne');
    expect(text).toContain('callerTwo');
    expect(text).toContain('callerThree');
    expect(text).not.toContain('callerOne');
  });

  it('answers with the stale warning when the sync does not finish in time', async () => {
    vi.spyOn(cg, 'sync').mockReturnValue(new Promise<never>(() => {}));
    edit();
    const started = Date.now();
    const text = await ask();
    expect(Date.now() - started).toBeLessThan(10_000);
    expect(text).toContain('edited since the last index sync');
  });
});
