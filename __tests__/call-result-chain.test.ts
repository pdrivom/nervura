/** Every call of a chain links, `new B().with(1).plus(2).build()`, each through the type the call before it declares. */
import { describe, it, expect, afterEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { CodeGraph } from '../src';

let root: string;
let cg: CodeGraph;
const write = (files: Record<string, string>): void => {
  for (const [file, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), text);
  }
};
const index = async (files: Record<string, string>): Promise<void> => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'cg-call-chain-'));
  write(files);
  cg = await CodeGraph.init(root);
  await cg.indexAll();
};
const calls = (from: string): string[] => {
  const caller = cg.searchNodes(from).map((r) => r.node).find((n) => n.name === from)!;
  return cg.getCallees(caller.id).map((c) => c.node).filter((n) => n.kind === 'method').map((n) => n.qualifiedName).sort();
};
afterEach(() => {
  cg?.close();
  fs.rmSync(root, { recursive: true, force: true });
});

const BODY = '{ return this; }';
const ONE_FILE: Record<string, [string, string]> = {
  java: ['A.java', `class Out { void done() {} }
class Base { Out make() { return null; } }
class B extends Base { B one(String s) ${BODY} B two(int b) ${BODY} }
class U { void run(B b) { b.one("a.b(").two(2).one("").make().done(); } void built() { new B().one("").two(2).make().done(); } }`],
  csharp: ['A.cs', `class Out { public void done() {} }
class Base { public Out make() { return null; } }
class B : Base { public B one(string s) ${BODY} public B two(int b) ${BODY} }
class U { void run(B b) { b.one("a.b(").two(2).one("").make().done(); } void built() { new B().one("").two(2).make().done(); } }`],
  kotlin: ['A.kt', `class Out { fun done() {} }
open class Base { fun make(): Out = Out() }
class B : Base() { fun one(s: String): B = this
  fun two(b: Int): B = this }
class U { fun run(b: B) { b.one("a.b(").two(2).one("").make().done() }
  fun built() { B().one("").two(2).make().done() } }`],
  swift: ['A.swift', `class Out { func done() {} }
class Base { func make() -> Out { Out() } }
class B: Base { func one(_ s: String) -> Self { self }
  func two(_ b: Int) -> B { self } }
class U { func run(b: B) { b.one("a.b(").two(2).one("").make().done() }
  func built() { B().one("").two(2).make().done() } }`],
  php: ['A.php', `<?php
class Out { function done() {} }
class Base { /** @return Out */ function make() { return new Out; } }
class B extends Base { function one(string $s): static { return $this; }
  /** @return $this */
  function two($b) { return $this; } }
class U { function run(B $b) { $b->one("a.b(")->two(2)->one("")->make()->done(); } function built() { (new B)->one("")->two(2)->make()->done(); } }`],
};

describe('a chain of calls', () => {
  it.each(Object.entries(ONE_FILE))('links every call in %s, an inherited one too', async (_language, [file, text]) => {
    await index({ [file]: text });
    const all = ['B::one', 'B::two', 'Base::make', 'Out::done'];
    expect([...new Set(calls('run'))]).toEqual(all);
    expect([...new Set(calls('built'))]).toEqual(all);
  });

  const LARAVEL = {
    'Query/Builder.php': `<?php\nnamespace Q;\nclass Builder {\n  /** @return $this */\n  function where() { return $this; }\n  function get(): array { return []; }\n}\n`,
    'Eloquent/Builder.php': `<?php\nnamespace E;\nclass Builder {\n  /** @return $this */\n  function where() { return $this; }\n  function get(): array { return []; }\n}\n`,
    'Connection.php': `<?php\nnamespace App;\nclass Connection {\n  /** @return \\Q\\Builder */\n  function table() { return new \\Q\\Builder; }\n}\n`,
    'Use.php': `<?php\nnamespace App;\nuse E\\Builder;\nclass Report { function load(Connection $c) { $c->table()->where()->where()->get(); } }\n`,
  };

  it('reads a return type where the method is declared, not through the caller\'s imports', async () => {
    await index(LARAVEL);
    expect([...new Set(calls('load'))]).toEqual(['App::Connection::table', 'Q::Builder::get', 'Q::Builder::where']);
  });

  it('follows a return type a sync changes', async () => {
    await index(LARAVEL);
    write({ 'Connection.php': LARAVEL['Connection.php'].replaceAll('\\Q\\', '\\E\\') });
    await cg.sync();
    expect([...new Set(calls('load'))]).toEqual(['App::Connection::table', 'E::Builder::get', 'E::Builder::where']);
  });

  it('links again when a class on the way is broken for one sync and then put back', async () => {
    await index(LARAVEL);
    write({ 'Connection.php': LARAVEL['Connection.php'].replace('class Connection', 'class Connectio') });
    await cg.sync();
    write({ 'Connection.php': LARAVEL['Connection.php'].replace('@return', '@retur') });
    await cg.sync();
    expect(calls('load').filter((n) => n.includes('Builder'))).toEqual([]);
    write({ 'Connection.php': LARAVEL['Connection.php'] });
    await cg.sync();
    expect([...new Set(calls('load'))]).toEqual(['App::Connection::table', 'Q::Builder::get', 'Q::Builder::where']);
  });

  it('links nothing past a call whose class could be either of two', async () => {
    await index({
      'a/Item.cs': 'namespace A { public class Item { public Item Next() { return this; } public void End() {} } }',
      'b/Item.cs': 'namespace B { public class Item { public Item Next() { return this; } public void End() {} } }',
      'Source.cs': 'namespace C { public class Source { public Item First() { return null; } public void Walk() { this.First().Next().End(); } } }',
    });
    expect(calls('Walk').filter((n) => n.endsWith('::End'))).toEqual([]);
  });

  it('starts from a cast, and from the type `Self` is in Swift', async () => {
    await index({
      'A.java': 'class Base {}\nclass Sub extends Base { Sub next() { return this; } void end() {} }\nclass U { void casting(Base in) { ((Sub) in).next().end(); } }',
      'B.cs': 'class BaseC {}\nclass SubC : BaseC { public SubC Next() { return this; } public void End() {} }\nclass V { void Hard(BaseC x) { ((SubC)x).Next().End(); }\n void Soft(BaseC x) { (x as SubC).Next().End(); } }',
      'C.swift': 'class Cache { static func prime() -> Int { 1 }\n  func fill() { _ = Self.prime() } }\nclass Other { static func prime() -> Int { 2 } }',
    });
    expect(calls('casting')).toEqual(['Sub::end', 'Sub::next']);
    expect(calls('Hard')).toEqual(['SubC::End', 'SubC::Next']);
    expect(calls('Soft')).toEqual(['SubC::End', 'SubC::Next']);
    expect(calls('fill')).toEqual(['Cache::prime']);
  });

  it('links nothing past a call that declares no type', async () => {
    await index({ 'A.php': '<?php\nclass A { function x() { return $this; } /** @return A|B */ function y() { return $this; } function z() {} }\nclass U { function go(A $a) { $a->x()->z(); $a->y()->z(); } }' });
    expect(calls('go')).toEqual(['A::x', 'A::y']);
  });

  it('stays quick on text made to be slow', async () => {
    const long = `b${'.one("")'.repeat(400)}`;
    const spaces = ' '.repeat(12_000);
    await index({
      'A.java': `class B { B one(String s) ${BODY} }\nclass U { void run(B b) {\n${`${long};\n`.repeat(20)}} }`,
      'A.php': `<?php\nclass P { /** @return ${'P<@return P<'.repeat(20_000)} */ function p() {} }\nclass V { function go(P $p) {\n${`$p->p()->p${spaces}()->p();\n`.repeat(40)}} }`,
    });
  }, 20_000);
});
