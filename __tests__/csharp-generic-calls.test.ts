/** A C# call written with its type arguments (`Check.Throws<IOException>(…)`) links like the same call without them. */
import { describe, it, expect, afterAll, beforeAll } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { CodeGraph } from '../src';
import { referenceNameTail } from '../src/db/reference-tail';

const USE = `using System.Collections.Generic;
namespace App {
  public class Use {
    public void Static() { Check.Throws<System.IO.IOException>(null); }
    public void Typed(Check c) { c.Same<Dictionary<string, List<int>>>(true); }
    public void Fresh() { new Check().Same<int>(true); }
    public void Outside(List<object> list) { list.ConvertAll<string>(null); }
  }
}
`;
const CHECK = `using System;
namespace App {
  public class Check {
    public static T Throws<T>(Action a) { return default(T); }
    public void Same<T>(bool x) { }
    public void Bare() { Same<int>(true); }
    public void Own() { this.Same<(int, string)>(true); }
  }
}
`;

let root: string;
let cg: CodeGraph;
const calls = (from: string): string[] => {
  const caller = cg.searchNodes(from).map((r) => r.node).find((n) => n.name === from)!;
  return cg.getCallees(caller.id).map((c) => c.node).filter((n) => n.kind === 'method').map((n) => n.name);
};

beforeAll(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'cg-csharp-generic-calls-'));
  fs.writeFileSync(path.join(root, 'Use.cs'), USE);
  cg = await CodeGraph.init(root);
  await cg.indexAll();
});
afterAll(() => {
  cg?.close();
  fs.rmSync(root, { recursive: true, force: true });
});

describe('a C# call written with its type arguments', () => {
  it('links once a sync adds the method, and to nothing before', async () => {
    expect(calls('Static')).toEqual([]);
    fs.writeFileSync(path.join(root, 'Check.cs'), CHECK);
    await cg.sync();
    expect(calls('Static')).toEqual(['Throws']);
  });

  it.each([['Typed', 'Same'], ['Fresh', 'Same'], ['Bare', 'Same'], ['Own', 'Same']])('%s calls %s', (from, to) => {
    expect(calls(from)).toEqual([to]);
  });

  it('links a method of a type outside the project to nothing', () => {
    expect(calls('Outside')).toEqual([]);
  });

  it('waits under the name alone', () => {
    expect(referenceNameTail('Check.Throws<System.IO.IOException>', 'calls')).toBe('Throws');
    expect(referenceNameTail('operator<=>', 'calls')).toBe('operator<=>');
    const started = Date.now();
    referenceNameTail(`("${'a<'.repeat(200_000)}"+b)`, 'calls');
    referenceNameTail(`${'a<'.repeat(200_000)}>`, 'calls');
    expect(Date.now() - started).toBeLessThan(1_000);
  });
});
