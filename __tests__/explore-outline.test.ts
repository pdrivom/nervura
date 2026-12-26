/**
 * The default answer to several names or a question: an outline of the
 * definitions asked about. The test setup raises the cap, which asks for full
 * source, so every test here runs with no cap configured.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import CodeGraph from '../src/index';
import { codeLines } from '../src/mcp/code-lines';
import { DEFAULT_EXPLORE_CAP_CHARS, ToolHandler } from '../src/mcp/tools';

const LEGEND = '→ is where a call leads';
const configured = process.env.CODEGRAPH_EXPLORE_MAX_CHARS;
let dir: string;
let cg: CodeGraph;

beforeAll(() => { delete process.env.CODEGRAPH_EXPLORE_MAX_CHARS; });
afterAll(() => { process.env.CODEGRAPH_EXPLORE_MAX_CHARS = configured; });
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nervura-outline-')); });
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

async function explore(query: string, args: Record<string, unknown> = {}): Promise<string> {
  const result = await new ToolHandler(cg).execute('nervura_explore', { query, ...args });
  expect(result.isError).toBeFalsy();
  return result.content[0]!.text!;
}

const steps = (n: number) => Array.from({ length: n }, (_, i) => `  total += ${i} * total; // step ${i}`).join('\n');

const SHOP = {
  'src/order.ts': `import { chargeCard } from './payment';
/** Places an order. */
export function placeOrder(total: number, paid: boolean) {
  // the card is charged once
  if (!paid) {
    chargeCard(total);
  }
  return total;
}
export function longOrder(total: number, paid: boolean) {
${steps(150)}
  if (!paid) {
    chargeCard(total);
  }
  if (total < 0) throw new Error('negative');
  return total;
}
`,
  'src/payment.ts': `/** Takes the money for an order from the customer's bank. */
export function chargeCard(total: number) {
  return total * 2;
}
export class RefundDesk {
  open() { return 1; }
  giveMoneyBack(total: number) {
${steps(40)}
    return total;
  }
}
`,
};

describe('several names', () => {
  it('shows each body with its file, lines and callers, and leaves comments out', async () => {
    await index(SHOP);
    const text = await explore('placeOrder chargeCard');
    expect(text).toContain('placeOrder — src/order.ts:3-9');
    expect(text).toContain('3\texport function placeOrder(total: number, paid: boolean) {');
    expect(text).toContain('6\t    chargeCard(total);');
    expect(text).not.toContain('the card is charged once');
    expect(text).toContain('chargeCard — src/payment.ts:2-4  (called from placeOrder src/order.ts:6; longOrder src/order.ts:162)');
    expect(text).toContain(LEGEND);
  });

  it('cuts a long body to its calls, conditions and raises, and says that it did', async () => {
    await index({ ...SHOP, 'src/order.ts': SHOP['src/order.ts'].replace(steps(150), steps(400)) });
    const text = await explore('longOrder RefundDesk');
    expect(text).toMatch(/^\d+\tchargeCard\(total\);  → chargeCard src\/payment\.ts:2  \[if !paid\]$/m);
    expect(text).toMatch(/^\d+\tif \(total < 0\) throw new Error\('negative'\);/m);
    expect(text).toMatch(/^… cut: \d+ of 407 lines shown/m);
    expect(text).toContain('methods: open:6 giveMoneyBack:7');
    expect(text.length).toBeLessThan(DEFAULT_EXPLORE_CAP_CHARS);
  });

  it('names every definition and stays under the cap, however many are asked for', async () => {
    const names = Array.from({ length: 90 }, (_, i) => `stepNumber${i}`);
    await index({ 'src/steps.ts': names.map((name) => `export function ${name}(total: number) {\n${steps(30)}\n  return total;\n}`).join('\n') });
    const text = await explore(names.join(' '));
    expect(text.length).toBeLessThanOrEqual(DEFAULT_EXPLORE_CAP_CHARS);
    expect(text).toMatch(/^Not shown, for size — stepNumber\d+: src\/steps\.ts:\d+ .*\| \+\d+ more$/m);
    const few = await explore(names.slice(0, 8).join(' '));
    for (const name of names.slice(0, 8)) expect(few).toMatch(new RegExp(`^\\d+\\texport function ${name}\\(`, 'm'));
  });

  it('names the step between two functions that the query did not name', async () => {
    await index({
      'src/orders.ts': `export function receiveOrder(o: string) { return checkOrder(o); }
export function checkOrder(o: string) { return saveOrder(o); }
export function saveOrder(o: string) { return o; }
`,
    });
    expect(await explore('receiveOrder saveOrder')).toContain('Joined by — receiveOrder → checkOrder src/orders.ts:2 → saveOrder');
    expect(await explore('receiveOrder checkOrder saveOrder')).not.toContain('Joined by');
  });

  it('says which names the index does not have', async () => {
    await index(SHOP);
    const text = await explore('placeOrder chargeCard shipParcel');
    expect(text).toContain('**Not in the index:** `shipParcel`');
    expect(text).toContain('placeOrder — src/order.ts');
  });

  it('shows source from no more files than asked, and lists the rest', async () => {
    await index(SHOP);
    const text = await explore('placeOrder chargeCard', { maxFiles: 1 });
    expect(text).toContain('placeOrder — src/order.ts:3-9');
    expect(text).toContain('Not shown, for size — chargeCard: src/payment.ts:2');
  });

  it('adds the short functions its bodies call when there is room, and never a long one', async () => {
    await index({
      'src/login.ts': `import { sessionFor } from './session';
export function login(user: string) { return sessionFor(user); }
export function logout(user: string) { return audit(user); }
export function audit(total: any) {
${steps(80)}
  return total;
}
`,
      'src/session.ts': `export function sessionFor(user: string) { return stored(user); }
export function stored(user: string) { return user + ':session'; }
`,
    });
    const text = await explore('login logout');
    const [asked, added] = text.split('\n\nCalled above:\n\n');
    expect(asked).toContain('login — src/login.ts:2-2');
    expect(added).toContain('sessionFor — src/session.ts:1-1');
    expect(added).toContain("return user + ':session'");
    expect(added).not.toContain('audit — ');
    expect(text.length).toBeLessThanOrEqual(5000);
  });

  it('gives the called functions only the room that what was asked for leaves', async () => {
    const ids = Array.from({ length: 80 }, (_, i) => i);
    const calls = ids.map((i) => `  helper${i}('the text that helper number ${i} is given');`).join('\n');
    await index({
      'src/a.ts': `${ids.map((i) => `export function helper${i}(text: string) { return text; }`).join('\n')}
export function first() {
${calls}
}
export function second() {
${calls}
}
`,
    });
    // One file holds everything, so `maxFiles` changes nothing but the added functions.
    const asked = (await explore('first second', { maxFiles: 1 })).split('\n\nCurrent source')[0]!;
    const text = await explore('first second');
    expect(asked).toContain('first — src/a.ts');
    expect(asked).toContain('second — src/a.ts');
    expect(text.startsWith(asked)).toBe(true);
    expect(text.length).toBeLessThanOrEqual(5000);
  });

  it('adds no called function to an answer limited to a number of files, and none from a test', async () => {
    await index({
      'src/pay.ts': `import { fakeRate } from '../tests/rate';
import { round } from './round';
export function charge(total: number) { return round(total) * fakeRate(); }
export function refund(total: number) { return round(total); }
`,
      'src/round.ts': 'export function round(total: number) { return Math.round(total); }\n',
      'tests/rate.ts': 'export function fakeRate() { return 2; }\n',
    });
    const text = await explore('charge refund');
    expect(text).toContain('Called above:');
    expect(text).toContain('round — src/round.ts:1-1');
    expect(text).not.toContain('fakeRate — ');
    expect(await explore('charge refund', { maxFiles: 1 })).not.toContain('Called above:');
  });

  it('marks a call the index guessed', async () => {
    await index({
      'src/bus.ts': `export class Bus {
  private callbacks: Array<() => void> = [];
  onUpdate(cb: () => void) { this.callbacks.push(cb); }
  triggerUpdate() { for (const cb of this.callbacks) cb(); }
}
`,
      'src/app.ts': `import { Bus } from './bus';
export class App {
  bus = new Bus();
  start() { this.bus.onUpdate(this.repaint); }
  repaint() { return 1; }
}
`,
    });
    const guessed = cg.getNodesByName('triggerUpdate').flatMap((n) => cg.getOutgoingEdges(n.id)).filter((e) => e.provenance === 'heuristic');
    expect(guessed.length).toBeGreaterThan(0);
    expect(await explore('triggerUpdate onUpdate')).toContain('→ ~repaint src/app.ts:5');
    expect(await explore('repaint onUpdate')).toContain('called from ~Bus.triggerUpdate src/bus.ts:');
  });

  it('keeps a guessed call of a body it cuts', async () => {
    await index({
      'src/bus.ts': `export class Bus {
  private callbacks: Array<() => void> = [];
  onUpdate(cb: () => void) { this.callbacks.push(cb); }
  triggerUpdate() {
    let total = 1;
${steps(300)}
    for (const cb of this.callbacks) cb();
  }
}
`,
      'src/app.ts': `import { Bus } from './bus';
export class App {
  bus = new Bus();
  start() { this.bus.onUpdate(this.repaint); }
  repaint() { return 1; }
}
`,
    });
    const text = await explore('triggerUpdate onUpdate');
    expect(text).toMatch(/^… cut: /m);
    expect(text).toContain('→ ~repaint src/app.ts:5');
  });

  it('lists unasked direct callees with file:line under a whole body', async () => {
    await index({
      'src/a.ts': `import { helper } from './b';
export function entry() { return helper(); }
export function other() { return 1; }
`,
      'src/b.ts': 'export function helper() { return 2; }\n',
    });
    const text = await explore('entry other');
    expect(text).toContain('→ helper src/b.ts:1');
  });

  it('prioritizes low-fan-in domain calls over high-fan-in utilities in a cut body', async () => {
    const callers = Array.from({ length: 18 }, (_, i) => `export function caller${i}() { return util(); }`).join('\n');
    const utilCalls = Array.from({ length: 12 }, () => '  util();').join('\n');
    await index({
      'src/util.ts': `export function util() { return 1; }\n${callers}\n`,
      'src/domain.ts': 'export function domainStep() { return 2; }\nexport function secondDomain() { return 3; }\n',
      'src/flow.ts': `import { util } from './util';
import { domainStep, secondDomain } from './domain';
export function runFlow() {
${steps(80)}
${utilCalls}
  domainStep();
  secondDomain();
}
export function peer() { return 4; }
`,
    });
    const text = await explore('runFlow peer');
    expect(text).toMatch(/^… cut: /m);
    expect(text).toContain('domainStep src/domain.ts:1');
    expect(text).toContain('secondDomain src/domain.ts:2');
    expect(text).not.toContain('Called above:');
  });

  it('skips high-fan-in helpers in Called above', async () => {
    const callers = Array.from({ length: 7 }, (_, i) => `export function c${i}() { return sharedLeaf(); }`).join('\n');
    await index({
      'src/leaf.ts': `export function sharedLeaf() { return 1; }\n${callers}\n`,
      'src/rare.ts': 'export function rareHelper() { return 2; }\n',
      'src/entry.ts': `import { sharedLeaf } from './leaf';
import { rareHelper } from './rare';
export function first() { return sharedLeaf() + rareHelper(); }
export function second() { return 3; }
`,
    });
    const text = await explore('first second');
    expect(text).toContain('Called above:');
    const [, added] = text.split('\n\nCalled above:\n\n');
    expect(added).toContain('rareHelper — src/rare.ts:1-1');
    expect(added).not.toContain('sharedLeaf — ');
  });
});

describe('a question in words', () => {
  it('finds the definition by its words and lists the runners-up in one line', async () => {
    const shops = Object.fromEntries(Array.from({ length: 12 }, (_, i) =>
      [`src/shop${i}.ts`, `export function moneyShop${i}(a: number) { return a; }\n`]));
    await index({ ...SHOP, ...shops });
    const text = await explore('where do we take the money from the bank of a customer');
    expect(text.split('\n')[0]).toContain('chargeCard — src/payment.ts:2-4');
    expect(text.split('\n').filter((line) => line.startsWith('Also matching — '))).toHaveLength(1);
  });

  it('starts with the definition a name in it means, tests after the code they test', async () => {
    await index({ ...SHOP, '__tests__/payment.test.ts': 'export function moneyFromBank() { return 1; }\n' });
    const text = await explore('how does placeOrder get the money from the bank');
    expect(text.split('\n')[0]).toContain('placeOrder — src/order.ts');
    expect(text.indexOf('chargeCard — ')).toBeLessThan(text.indexOf('moneyFromBank — '));
  });

  it('shows test code when nothing else is called that', async () => {
    await index({ ...SHOP, '__tests__/payment.test.ts': 'export function makeFakeBank() { return 1; }\n' });
    expect(await explore('what is makeFakeBank there to help with')).toContain('1\texport function makeFakeBank()');
  });

  it('ranks hand-written code before generated code', async () => {
    await index({
      'src/bank.pb.ts': 'export function moneyFromBankCustomer() { return 1; }\n',
      'src/payment.ts': SHOP['src/payment.ts'],
    });
    const text = await explore('take the money from the bank of a customer');
    expect(text.indexOf('chargeCard — ')).toBe(0);
    expect(text).toContain('moneyFromBankCustomer');
  });

  it('finds a constant, and lists a settings field that has no definition of its own', async () => {
    await index({
      'src/settings.ts': `export const RETRY_LIMIT = 3;\nexport const settings = {\n${Array.from({ length: 60 }, (_, i) => `  option${i}: ${i},`).join('\n')}\n  sessionIdleMinutes: 30,\n};\n`,
      'src/session.ts': 'export function resetIdleTimer() { return 1; }\n',
    });
    expect(await explore('what is the retry limit')).toContain('1\texport const RETRY_LIMIT = 3;');
    expect(await explore('how long may a session sit idle')).toContain('Also matching — sessionIdleMinutes src/settings.ts:63');
  });

  it('still finds a definition by its rare words when another word is everywhere', async () => {
    const crowd = Array.from({ length: 2100 }, (_, i) => `/** Handles the order. */\nexport function crowd${i}() { return ${i}; }`).join('\n');
    await index({ 'src/crowd.ts': crowd, 'src/payment.ts': SHOP['src/payment.ts'] });
    const text = await explore('which order takes money from the bank');
    expect(text).toContain('chargeCard — src/payment.ts');
    expect(text).not.toContain('crowd');
  });

  it('reads names and words in any script', async () => {
    await index({
      'src/a.py': 'def calculer_créance(montant):\n    return montant\n\n\ndef 計算する(x):\n    return calculer_créance(x)\n',
      'src/b.py': 'def autre(x):\n    return x\n',
    });
    expect(await explore('calculer_créance 計算する')).toContain('5\tdef 計算する(x):');
    expect(await explore('comment calculer une créance')).toContain('1\tdef calculer_créance(montant):');
  });

  it('takes regular expression and search syntax as plain text', async () => {
    await index(SHOP);
    for (const query of [
      'placeOrder" OR name:* chargeCard', 'money (bank* AND [a-z]+ NEAR "', "customer's {docstring} : \"bank\"* ^money", '((( ***', '\\ $& chargeCard.* placeOrder()',
    ]) await explore(query);
    expect(await explore('placeOrder" OR name:* chargeCard')).toContain('chargeCard — src/payment.ts');
  });
});

describe('queries that keep their own answers', () => {
  it('one name, with or without the question around it', async () => {
    await index(SHOP);
    for (const query of ['chargeCard', 'where is chargeCard defined?']) {
      const text = await explore(query);
      expect(text).toContain('defined at `src/payment.ts:2`');
      expect(text).not.toContain(LEGEND);
    }
  });

  it('a pinned file', async () => {
    await index(SHOP);
    expect(await explore('src/payment.ts chargeCard placeOrder')).not.toContain(LEGEND);
  });

  it('nothing in the index matches', async () => {
    await index(SHOP);
    expect(await explore('zebra quagmire')).toContain('No relevant code found');
  });

  it('a host that raised the cap', async () => {
    await index(SHOP);
    process.env.CODEGRAPH_EXPLORE_MAX_CHARS = '20000';
    try {
      const text = await explore('placeOrder chargeCard');
      expect(text).not.toContain(LEGEND);
      expect(text).toContain('the card is charged once');
    } finally {
      delete process.env.CODEGRAPH_EXPLORE_MAX_CHARS;
    }
  });
});

describe('files that moved on since they were indexed', () => {
  it('shows no source from a changed file found by the words of a question', async () => {
    await index(SHOP);
    fs.writeFileSync(path.join(dir, 'src/payment.ts'), `${'export const pad = 1;\n'.repeat(3)}${SHOP['src/payment.ts']}`);
    const text = await explore('where do we take the money from the bank of a customer');
    expect(text).toContain('chargeCard — src/payment.ts');
    expect(text).toContain('changed after it was indexed');
    expect(text).not.toContain('export const pad');
  });

  it('answers names in a changed file from the file as it is now', async () => {
    await index(SHOP);
    fs.writeFileSync(path.join(dir, 'src/payment.ts'), `${'export const pad = 1;\n'.repeat(3)}${SHOP['src/payment.ts']}`);
    const text = await explore('placeOrder chargeCard');
    expect(text).toContain('5\texport function chargeCard(');
    expect(text).not.toMatch(/^2\texport function chargeCard/m);
  });

  it('warns when a line it gives is in a changed file it does not show', async () => {
    await index(SHOP);
    fs.writeFileSync(path.join(dir, 'src/order.ts'), `export const pad = 1;\n${SHOP['src/order.ts']}`);
    const text = await explore('chargeCard RefundDesk');
    expect(text).toContain('called from placeOrder src/order.ts:6');
    expect(text).toContain('lines given in them may have moved — src/order.ts');
  });

  it('says that a file is gone', async () => {
    await index(SHOP);
    fs.rmSync(path.join(dir, 'src/payment.ts'));
    const text = await explore('placeOrder chargeCard');
    expect(text).toContain('no longer on disk');
    expect(text).toContain('placeOrder — src/order.ts:3-9');
  });
});

describe('config keys (#383)', () => {
  const SECRET = 'sk-live-DO-NOT-LEAK-2f9a4c7e1b';

  it('names the key asked for and never its file or value', async () => {
    await index({
      'pom.xml': '<project><dependencies><dependency><groupId>org.springframework.boot</groupId><artifactId>spring-boot-starter</artifactId></dependency></dependencies></project>\n',
      'src/main/resources/application.properties': `spring.datasource.password=${SECRET}\n`,
      'src/main/resources/application.yml': `app:\n  api:\n    key: "${SECRET}"\n`,
      'src/main/java/com/example/DataConfig.java': `package com.example;
import org.springframework.beans.factory.annotation.Value;
public class DataConfig {
  @Value("\${spring.datasource.password}") private String dbPass;
  @Value("\${app.api.key}") private String apiKey;
  public String readPassword() { return dbPass; }
}
`,
    });
    expect(cg.getNodesByKind('constant').some((n) => n.language === 'properties')).toBe(true);
    for (const query of [
      'DataConfig dbPass apiKey spring.datasource.password app.api.key',
      'DataConfig readPassword spring.datasource.password',
      'where is the datasource password of the api read',
      'how is spring.datasource.password used by readPassword',
    ]) {
      const text = await explore(query);
      expect(text).toContain(LEGEND);
      expect(text).not.toContain(SECRET);
      expect(text).not.toMatch(/application\.(properties|yml)/);
    }
    expect(await explore('DataConfig readPassword spring.datasource.password')).toContain('values are never shown — spring.datasource.password');
  });
});

describe('hostile input', () => {
  it('stays within the cap when a name is longer than an answer', async () => {
    await index({ 'src/a.ts': `export function hugeName${'x'.repeat(50_000)}() {}\nexport function smallOne() {}\nexport function smallTwo() {}\n` });
    for (const query of ['where is the huge name smallOne', `smallOne smallTwo ${'aB'.repeat(4500)}`]) {
      const text = await explore(query);
      expect(text.length).toBeLessThanOrEqual(DEFAULT_EXPLORE_CAP_CHARS);
      expect(text).toContain('src/a.ts');
    }
  });

  it.each([
    ['colons and comment signs', `def f(): ${':#'.repeat(500_000)}\u2028x`],
    ['an open string of escaped quotes', `x = "${'\\"'.repeat(500_000)}`],
    ['open strings of the other quote', `x = ${`"'`.repeat(500_000)}`],
    ['a string that never ends', `x = "${'\\\\'.repeat(500_000)}`],
  ])('reads a long Python line in one pass: %s', (_, line) => {
    const start = performance.now();
    expect(codeLines([line, 'y = 1'], 'python')).toEqual([true, true]);
    expect(performance.now() - start).toBeLessThan(2000);
  });
});

describe('hostile lines of other languages', () => {
  it('reads a Rust file once, however many of its functions are called', async () => {
    const steps = Array.from({ length: 3000 }, (_, i) => `pub fn step_${i}(x: u32) -> u32 {\n${'    let q = 1;\n'.repeat(38)}    x\n}\n`);
    await index({
      'src/steps.rs': steps.join(''),
      'src/go.rs': `use crate::steps::*;\npub fn run_all() {\n${steps.map((_, i) => `    step_${i}(1);\n`).join('')}}\npub fn other_thing() { run_all(); }\n`,
    });
    const started = Date.now();
    expect(await explore('run_all other_thing')).toContain('run_all');
    expect(Date.now() - started).toBeLessThan(3000);
  }, 60_000);

  it('reads a line of many comments, or of many spaces, in one pass', async () => {
    const start = performance.now();
    expect(codeLines([`${'/**/'.repeat(1_000_000)}x`, 'y'], 'typescript')).toEqual([true, true]);
    await index({ 'src/a.ts': `export function wideOne() {\n${' '.repeat(200_000)}total;\n${steps(150)}\n  wideTwo();\n}\nexport function wideTwo() {}\n` });
    expect(await explore('wideOne wideTwo')).toContain('src/a.ts');
    expect(performance.now() - start).toBeLessThan(8000);
  });
});

describe('codeLines', () => {
  const kept = (source: string, language: Parameters<typeof codeLines>[1]) => {
    const lines = source.split('\n');
    const code = codeLines(lines, language);
    return lines.filter((_, i) => code[i]);
  };

  it('drops Python comments and docstrings, and keeps strings that are data', () => {
    expect(kept('def f(\n    a,\n):\n    """Doc\n    more.\n    """\n    # note\n    sql = """\n    # not a comment\n    """\n    return sql', 'python'))
      .toEqual(['def f(', '    a,', '):', '    sql = """', '    # not a comment', '    """', '    return sql']);
    expect(kept("class A:\n    '''One line.'''\n    x = 1", 'python')).toEqual(['class A:', '    x = 1']);
    expect(kept('def f(): return """a"""\n"""b"""', 'python')).toHaveLength(2);
    expect(kept('def f():\n    """Doc."""; x = \'a\\\nb\'; return x', 'python')).toEqual(['def f():', "b'; return x"]);
    expect(kept('def f():\n    """Doc.\n    """; x = """\n    data"""\n    return x', 'python')).toEqual(['def f():', '    data"""', '    return x']);
    for (const [quote, other] of [['"', "'''"], ["'", '"""']]) {
      const lines = [`x = ${quote}a \\`, '  # b \\', `  c${quote} + ${other}`, 'def g():', other, 'y = 1'];
      expect(kept([...lines, '# note', 'z = 2'].join('\n'), 'python')).toEqual([...lines, 'z = 2']);
    }
  });

  it('keeps what only looks like a comment', () => {
    expect(kept('#include <a.h>\n// note\nint a;', 'c')).toEqual(['#include <a.h>', 'int a;']);
    expect(kept('#[derive(Debug)]\nstruct A;', 'rust')).toHaveLength(2);
    expect(kept('const a = `\n// text\n`;\n/* note\n * more\n */\n#x = 1;', 'typescript')).toEqual(['const a = `', '// text', '`;', '#x = 1;']);
    expect(kept('val a = """\n// text\n"""', 'kotlin')).toHaveLength(3);
    expect(kept('#[Route("/")]\n# note\nfunction a() {}', 'php')).toEqual(['#[Route("/")]', 'function a() {}']);
    expect(kept('-- note\nlocal a = 1', 'lua')).toHaveLength(2);
  });

  it('never drops a line of code, whatever stands around it', () => {
    let seed = 7;
    const next = (n: number) => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) % n;
    const pieces: Record<'python' | 'typescript', string[]> = {
      python: ['# note', '"""doc"""', 'def f():', 'class A:', 's = "#"', "t = '''a''' ", '    return 1', ''],
      typescript: ['// note', '/* a */', '/* a', ' * b', ' */', 'const s = "//";', 'const t = `/*`;', 'return 1;', ''],
    };
    for (const language of ['python', 'typescript'] as const) {
      for (let round = 0; round < 300; round++) {
        const lines = Array.from({ length: 12 }, (_, i) => (i % 3 === 2 ? `code${i}()` : pieces[language][next(pieces[language].length)]!));
        const code = codeLines(lines, language);
        lines.forEach((line, i) => { if (line.startsWith('code')) expect(code[i], lines.join('\n')).toBe(true); });
      }
    }
  });
});
