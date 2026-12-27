/**
 * An answer asked for right after an edit includes the edit: the watcher's
 * pending files are synced before the answer is built, not after its quiet window.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import CodeGraph from '../src/index';
import { ExploreSessionState } from '../src/mcp/explore-session-state';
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

  /** Runs `during` once, right after the first answer is built. */
  function duringTheAnswer(during: () => unknown) {
    const answer = handler.executeReadTool.bind(handler);
    const asked = vi.spyOn(handler, 'executeReadTool');
    asked.mockImplementationOnce(async (...args) => {
      const result = await answer(...args);
      await during();
      return result;
    });
    return asked;
  }

  it('answers again, and once, when an edit arrives while the answer is built', async () => {
    const asked = duringTheAnswer(edit);
    const session = new ExploreSessionState();
    const record = vi.spyOn(session, 'record');
    const result = await handler.execute('nervura_explore', { query: 'baseFn' }, session);
    expect(result.content[0]!.text).toContain('renamedOne');
    expect(result.content[0]!.text).not.toContain('callerOne');
    expect(asked).toHaveBeenCalledTimes(2);
    expect(record).toHaveBeenCalledTimes(1); // the agent never saw the first
  });

  it('answers again when that edit is already in the index', async () => {
    duringTheAnswer(async () => { edit(); await cg.syncPendingEdits(10_000); });
    expect(await ask()).toContain('renamedOne');
  });

  it('builds the answer while it waits for an edit, and does not wait when nothing watches', async () => {
    /** The shortest of several, so that a busy computer does not decide. */
    const shortest = async (run: () => Promise<number>) => {
      const times: number[] = [];
      for (let i = 0; i < 10; i++) times.push(await run());
      return Math.min(...times);
    };
    const answer = handler.executeReadTool.bind(handler);
    let began = 0;
    vi.spyOn(handler, 'executeReadTool').mockImplementation((...args) => { began = performance.now(); return answer(...args); });
    const untilAnswered = async () => { const start = performance.now(); await ask(); return performance.now() - start; };
    expect(await shortest(async () => { const start = performance.now(); await ask(); return began - start; })).toBeLessThan(40);
    expect(await shortest(untilAnswered)).toBeGreaterThan(45);
    cg.unwatch();
    expect(await shortest(untilAnswered)).toBeLessThan(40);
  });
});
