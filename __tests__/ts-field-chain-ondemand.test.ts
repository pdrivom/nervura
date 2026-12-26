/**
 * Bounded on-demand resolution of TypeScript calls through chains of fields
 * (`app.cursor.reset()`, `this.app.cursor.reset()`) in `nervura_explore`
 * caller queries, adapted from the `gaps2` test suite.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import CodeGraph from '../src/index';
import { ToolHandler } from '../src/mcp/tools';
import {
  createFieldChainBudget,
  MAX_REFS_PER_QUERY,
  resolveTsFieldChainTarget,
} from '../src/resolution/ts-field-chain';

const TYPES = `
export class Cursor {
  reset() {}
}
export class Other {
  reset() {}
  only() {}
}
export class Sub {
  cur = new Cursor();
}
export class App {
  cursor = new Cursor();
  typed: Cursor;
  maybe: Cursor | null = null;
  either: Cursor | Other;
  list: Cursor[] = [];
  byName: Map<string, Cursor> = new Map();
  loose: any;
  plain: string = '';
  sub: Sub = new Sub();
  constructor(public passed: Cursor) {
    passed.reset();
  }
  get got(): Cursor { return this.cursor; }
}
export class Box<T> {
  value: T;
}
export type AppLike = {
  cursor: App["cursor"];
  run(): void;
};
export interface Api {
  reset: InstanceType<typeof Cursor>["reset"];
}
export interface Holder { api: Api }
`;

describe('on-demand TS field-chain caller resolution', () => {
  let dir: string;
  let cg: CodeGraph | undefined;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ts-chain-ondemand-'));
    fs.writeFileSync(path.join(dir, 'types.ts'), TYPES);
  });

  afterEach(() => {
    cg?.destroy();
    cg = undefined;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  async function index(file: string, code: string): Promise<void> {
    fs.writeFileSync(path.join(dir, file), code);
    cg = CodeGraph.initSync(dir);
    await cg.indexAll();
  }

  async function whoCalls(query: string): Promise<string> {
    const res = await new ToolHandler(cg!).execute('nervura_explore', { query });
    return res.content[0]!.text as string;
  }

  function cursorSection(answer: string, heading = 'Cursor.reset'): string {
    const start = answer.indexOf(heading);
    if (start < 0) return '';
    const next = answer.indexOf('\n\n', start);
    return next < 0 ? answer.slice(start) : answer.slice(start, next);
  }

  it('resolves typed params, locals, destructuring, getters, indexed types, InstanceType, and multiline chains', async () => {
    await index('use.ts', `
import { App, AppLike, Holder } from './types';
export function initialised(app: App) { app.cursor.reset(); }
export function annotated(app: App) { app.typed.reset(); }
export function nullable(app: App) { app.maybe?.reset(); }
export function optional(app?: App) { app?.cursor.reset(); }
export function ctorProperty(app: App) { app.passed.reset(); }
export function getter(app: App) { app.got.reset(); }
export function threeLinks(app: App) { app.sub.cur.reset(); }
export function aliasMember(app: AppLike) { app.cursor.reset(); }
export function memberOfType(h: Holder) { h.api.reset(); }
export function fromProps({ app, id }: { app: App; id: string }) { app.cursor.reset(); }
export function localNew() { const app = new App(null!); app.cursor.reset(); }
export function localTyped(x: unknown) { const app: App = x as App; app.cursor.reset(); }
export function localPath(i: { app: App }) { const app = i.app; app.cursor.reset(); }
export function localPattern(i: { app: App }) { const { app } = i; app.cursor.reset(); }
export function multiline(app: App) {
  app
    .cursor
    .reset();
}
`);
    const answer = await whoCalls('who calls Cursor.reset');
    const sec = cursorSection(answer);
    for (const caller of [
      'initialised', 'annotated', 'nullable', 'optional', 'ctorProperty', 'getter',
      'threeLinks', 'aliasMember', 'memberOfType', 'fromProps', 'localNew', 'localTyped',
      'localPath', 'localPattern', 'multiline',
    ]) {
      expect(sec, `${caller} in:\n${answer}`).toContain(caller);
      // Resolved confidently (no ~ heuristic prefix before caller name).
      expect(sec, `${caller} marked uncertain in:\n${answer}`).not.toContain(`~${caller}:`);
    }
  });

  it('follows this through fields and inherited fields, and skips unsafe this contexts', async () => {
    await index('tool.ts', `
import { App } from './types';
class Base { protected app: App; }
export class Tool {
  constructor(private app: App) {}
  direct() { this.app.cursor.reset(); }
  optionalLink() { this.app?.cursor.reset(); }
  asserted() { this.app!.cursor.reset(); }
  deeper() { this.app.sub.cur.reset(); }
  destructured() { const { app } = this; app.cursor.reset(); }
  static badStatic = () => { this.app.cursor.reset(); };
  badCallback() { [1].forEach(function () { this.app.cursor.reset(); }); }
}
export class Derived extends Base {
  inherited() { this.app.cursor.reset(); }
}
`);
    const answer = await whoCalls('who calls Cursor.reset');
    const sec = cursorSection(answer);
    for (const caller of ['direct', 'optionalLink', 'asserted', 'deeper', 'destructured', 'inherited']) {
      expect(sec, `${caller} in:\n${answer}`).toContain(caller);
      expect(sec, `${caller} uncertain`).not.toContain(`~${caller}:`);
    }
    expect(sec).not.toMatch(/(?<!~)Tool\.badStatic:/);
    expect(sec).not.toMatch(/(?<!~)Tool\.badCallback:/);
  });

  it('refuses ambiguous, untyped, shadowed, instanceof-narrowed, spread, JS, and absent members', async () => {
    fs.writeFileSync(path.join(dir, 'plain.js'), `
import { App } from './types';
export function fromJs(app) { app.cursor.reset(); }
`);
    await index('no.ts', `
import { App, Box, Cursor, Other } from './types';
export function untyped(app) { app.cursor.reset(); }
export function anyField(app: App) { app.loose.reset(); }
export function union(app: App) { app.either.reset(); }
export function array(app: App) { app.list.reset(); }
export function map(app: App) { app.byName.reset(); }
export function primitive(app: App) { app.plain.reset(); }
export function missing(app: App) { app.nothing.reset(); }
export function parameterType<T>(box: Box<T>) { box.value.reset(); }
export function genericValue(box: Box<Cursor>) { box.value.reset(); }
export function shadowed(app: App) { { const app = load(); app.cursor.reset(); } }
export function reassigned(i: { app: App }) { let app = i.app; app = load(); app.cursor.reset(); }
export function narrowed(app: App) { if (app instanceof Other) { app.cursor.reset(); } }
export function tpShadow<App extends { cursor: Other }>(app: App) { app.cursor.reset(); }
export function localShadow() { interface App { cursor: Other } const app: App = make(); app.cursor.reset(); }
export function absent(app: App) { app.cursor.only(); }
`);
    const answer = await whoCalls('who calls Cursor.reset');
    const sec = cursorSection(answer);
    for (const caller of [
      'fromJs', 'untyped', 'anyField', 'union', 'array', 'map', 'primitive', 'missing',
      'parameterType', 'genericValue', 'shadowed', 'reassigned', 'narrowed', 'tpShadow', 'localShadow',
    ]) {
      expect(sec, `unexpectedly credited ${caller} in:\n${answer}`).not.toContain(`${caller}:`);
    }
    const onlyAnswer = await whoCalls('who calls Other.only');
    expect(cursorSection(onlyAnswer, 'Other.only')).not.toContain('absent:');
  });

  it('tracks type changes across sync() immediately without touching the caller file', async () => {
    fs.writeFileSync(path.join(dir, 'named.ts'), `import { Cursor, Pen } from './types';\nexport type Tool = Cursor;\n`);
    fs.writeFileSync(path.join(dir, 'types.ts'), `${TYPES}\nexport class Pen { reset() {} }\n`);
    await index('use.ts', `
import { App } from './types';
import type { Tool } from './named';
export class Holder2 { tool: Tool; }
export function viaAlias(h: Holder2) { h.tool.reset(); }
export function viaField(app: App) { app.cursor.reset(); }
`);
    let answer = await whoCalls('who calls Cursor.reset');
    expect(cursorSection(answer)).toContain('viaField');

    // Change App.cursor from Cursor to Other and sync — caller file untouched.
    fs.writeFileSync(path.join(dir, 'types.ts'), `${TYPES.replace('  cursor = new Cursor();', '  cursor = new Other();')}\nexport class Pen { reset() {} }\n`);
    await cg!.sync();
    answer = await whoCalls('who calls Other.reset');
    expect(cursorSection(answer, 'Other.reset')).toContain('viaField');
    answer = await whoCalls('who calls Cursor.reset');
    expect(cursorSection(answer)).not.toContain('viaField');
  });

  it('stays fast and bounded on hostile lines, spread prefixes, and ref budget exhaustion', async () => {
    const longLine = `export function f(app: App) { app.cursor.reset(); }${' '.repeat(5_000)}`;
    await index('hostile.ts', `import { App } from './types';\n${longLine}\nexport function spread(app: App) { f(...app.cursor.reset()); }\n`);
    const defs = cg!.getNodesByName('reset').filter((n) => n.kind === 'method');
    const budget = createFieldChainBudget();
    const lines = fs.readFileSync(path.join(dir, 'hostile.ts'), 'utf8').split('\n');
    const started = performance.now();
    expect(resolveTsFieldChainTarget(cg!, 'hostile.ts', 2, 'app.cursor.reset', defs, () => lines, budget)).toBeNull();
    expect(resolveTsFieldChainTarget(cg!, 'hostile.ts', 3, 'app.cursor.reset', defs, () => lines, budget)).toBeNull();
    expect(performance.now() - started).toBeLessThan(100);

    // Exhausting MAX_REFS_PER_QUERY stops further work immediately.
    const tight = createFieldChainBudget();
    tight.refsRemaining = 0;
    expect(resolveTsFieldChainTarget(cg!, 'hostile.ts', 2, 'app.cursor.reset', defs, () => lines, tight)).toBeNull();
    expect(MAX_REFS_PER_QUERY).toBe(100);
  });

  it('guards mutual destructuring cycles, 200k-space modifiers, dense inheritance lattices, and single-line reassignment', async () => {
    const each = (n: number, fn: (i: number) => string, sep = '\n') => Array.from({ length: n }, (_, i) => fn(i)).join(sep);
    const lattice = each(11, (l) => each(7, (i) => `interface L${l}x${i}${l < 10 ? ` extends ${each(7, (j) => `L${l + 1}x${j}`, ', ')}` : ''} { p${l}x${i}: number }`));
    await index('cycles.ts', `
import { App } from './types';
export function cycle() { const { a } = b; const { b } = a; a.cursor.reset(); }
export function reassignedInline(i: { app: App }) { let app = i.app; app = load(); app.cursor.reset(); }
${lattice}
export function dense(x: L0x0) { x.missing.reset(); }
`);
    const defs = cg!.getNodesByName('reset').filter((n) => n.kind === 'method');
    const fileLines = fs.readFileSync(path.join(dir, 'cycles.ts'), 'utf8').split('\n');
    const t0 = performance.now();
    expect(resolveTsFieldChainTarget(cg!, 'cycles.ts', 3, 'a.cursor.reset', defs, () => fileLines, createFieldChainBudget())).toBeNull();
    expect(resolveTsFieldChainTarget(cg!, 'cycles.ts', 82, 'x.missing.reset', defs, () => fileLines, createFieldChainBudget())).toBeNull();
    const spaceLine = `constructor(${' '.repeat(200_000)}public a: App) {}`;
    expect(resolveTsFieldChainTarget(cg!, 'cycles.ts', 1, 'a.cursor.reset', defs, () => [spaceLine], createFieldChainBudget())).toBeNull();
    expect(performance.now() - t0).toBeLessThan(100);

    const answer = await whoCalls('who calls Cursor.reset');
    expect(cursorSection(answer)).not.toContain('reassignedInline:');
    expect(cursorSection(answer)).not.toContain('cycle:');
  });

  it('rejects explicit widened annotations, unanchored new, wrong destructuring, method-body leaks, control-flow shadowing, truncated chains, and mismatched InstanceType', async () => {
    fs.mkdirSync(path.join(dir, 'sub'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'sub/rel.ts'), `import { App } from '../types';\nexport function relImport(app: App) { app.cursor.reset(); }\n`);
    await index('strict.ts', `
import { App, Cursor, Other } from './types';
export class Widened {
  cursor: unknown = new Cursor();
  unionCursor: Cursor | Other = new Cursor();
}
export class MethodLeak {
  make(): { cursor: Cursor } { return { cursor: new Cursor() }; }
  cursor: Other;
}
export interface WrongApi { reset: InstanceType<typeof Cursor>["clear"]; }
export function widened(w: Widened) { w.cursor.reset(); }
export function unionAnn(w: Widened) { w.unionCursor.reset(); }
export function methodLeak(m: MethodLeak) { m.cursor.reset(); }
export function newChain() { const app = new App(null!).sub; app.cursor.reset(); }
export function destrRename(i: { other: Other; app: App }) { const { other: app } = i; app.cursor.reset(); }
export function destrKeyOnly(i: { app: App }) { const { app: renamed } = i; app.cursor.reset(); }
export function destrFromCall(app: App) { const { app } = load(); app.cursor.reset(); }
export function destrParamRename({ other: app }: { other: Other; app: App }) { app.cursor.reset(); }
export function ifShadow(app: App, c: boolean) { if (c) { const app = load(); app.cursor.reset(); } }
export function ifAssign(app: App, c: boolean) { if (c) app = load(); app.cursor.reset(); }
export function forLoop(app: App, list: any[]) { for (const app of list) { app.cursor.reset(); } }
export function catchBind(app: App) { try { work(); } catch (app) { app.cursor.reset(); } }
export function truncated(app: App, other: any) { other.app.cursor.reset(); }
export function wrongInst(h: { api: WrongApi }) { h.api.reset(); }
export function nestedGeneric<A extends Map<string, number>, App extends { cursor: Other }>(app: App) { app.cursor.reset(); }
`);
    const defs = cg!.getNodesByName('reset').filter((n) => n.kind === 'method');
    const sLines = fs.readFileSync(path.join(dir, 'strict.ts'), 'utf8').split('\n');
    expect(resolveTsFieldChainTarget(cg!, 'strict.ts', 24, 'app.cursor.reset', defs, () => sLines, createFieldChainBudget())).toBeNull();
    expect(resolveTsFieldChainTarget(cg!, 'strict.ts', 25, 'h.api.reset', defs, () => sLines, createFieldChainBudget())).toBeNull();
    expect(resolveTsFieldChainTarget(cg!, 'strict.ts', 26, 'app.cursor.reset', defs, () => sLines, createFieldChainBudget())).toBeNull();

    // Budget is NOT consumed by non-TS files or 2-segment calls.
    const budget = createFieldChainBudget();
    for (let i = 0; i < 120; i++) {
      resolveTsFieldChainTarget(cg!, 'other.py', 1, 'app.cursor.reset', defs, () => ['app.cursor.reset()'], budget);
      resolveTsFieldChainTarget(cg!, 'strict.ts', 12, 'w.reset', defs, () => ['w.reset()'], budget);
    }
    expect(budget.refsRemaining).toBe(MAX_REFS_PER_QUERY);

    const answer = await whoCalls('who calls Cursor.reset');
    const sec = cursorSection(answer);
    expect(sec).toContain('relImport');
    for (const bad of ['widened', 'unionAnn', 'methodLeak', 'newChain', 'destrRename', 'destrKeyOnly', 'destrFromCall', 'destrParamRename', 'ifShadow', 'ifAssign', 'forLoop', 'catchBind', 'truncated', 'wrongInst', 'nestedGeneric']) {
      expect(sec, `unexpectedly credited ${bad} in:\n${answer}`).not.toContain(`${bad}:`);
    }
  });
});
