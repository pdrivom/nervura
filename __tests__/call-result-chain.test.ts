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
      'B.cs': 'class BaseC {}\nclass SubC : BaseC { public SubC Next() { return this; } public void End() {} }\nclass V { void Hard(BaseC x) { ((SubC)x).Next().End(); } }',
      'C.swift': 'class Cache { static func prime() -> Int { 1 }\n  func fill() { _ = Self.prime() } }\nclass Other { static func prime() -> Int { 2 } }\nextension Outside { func stray() { _ = Self.prime() } }',
    });
    expect(calls('casting')).toEqual(['Sub::end', 'Sub::next']);
    expect(calls('Hard')).toEqual(['SubC::End', 'SubC::Next']);
    expect(calls('fill')).toEqual(['Cache::prime']);
    expect(calls('stray')).toEqual([]);
  });

  it('links nothing past a call that declares no type', async () => {
    await index({ 'A.php': '<?php\nclass A { function x() { return $this; } /** @return A|B */ function y() { return $this; } function z() {} }\nclass U { function go(A $a) { $a->x()->z(); $a->y()->z(); } }' });
    expect(calls('go')).toEqual(['A::x', 'A::y']);
  });

  it('links nothing past a call that gives a library\'s type or a type parameter, whatever class the project names so', async () => {
    await index({
      'p/Response.java': 'package p;\npublic class Response { public void close() {} }',
      'p/T.java': 'package p;\npublic class T { public void close() {} }',
      'p/A.java': 'package p;\npublic class A { public static class Entry { public void close() {} } }',
      'q/Client.java': `package q;
import ext.http.Response;
import java.util.Map;
public class Client<T> {
  public Response send() { return null; }
  public T value() { return null; }
  public Map.Entry<String, String> entry() { return null; }
  void external(Client<String> c, Object o) { c.send().close(); c.value().close(); c.entry().close(); ((Map.Entry) o).close(); ((ext.Response) o).close(); }
}`,
      'Lib.cs': 'namespace P { public class Item { public void End() {} } }',
      'Use.cs': 'using P;\nnamespace Q { public class Source { public Ext.Lib.Item First() { return null; } public Item Second() { return null; }\n void Foreign(Source s, object o) { s.First().End(); ((Ext.Item)o).End(); }\n void Known(Source s) { s.Second().End(); } } }',
      'a/R.kt': 'package a\nclass Reply { fun close() {} }',
      'b/S.kt': 'package b\nimport ext.Reply\nclass Sender { fun send(): Reply = TODO() }\nclass KUser { fun outer() { Sender().send().close() } }',
      'A.php': '<?php\nnamespace N;\nclass TModel { function end() {} }\nclass Query { /** @template TModel\n * @return TModel */ function first() {} }\nclass PUser { function templated(Query $q) { $q->first()->end(); } }',
    });
    expect(calls('external')).toEqual(['q::Client::entry', 'q::Client::send', 'q::Client::value']);
    expect(calls('Foreign')).toEqual(['Q::Source::First']);
    expect(calls('Known')).toEqual(['P::Item::End', 'Q::Source::Second']);
    expect(calls('outer')).toEqual(['b::Sender::send']);
    expect(calls('templated')).toEqual(['N::Query::first']);
  });

  it('reads the return type in its own place, not in a parameter, an annotation or a throws clause', async () => {
    await index({
      'dto/User.java': 'package dto;\npublic class User { public void name() {} }',
      'domain/User.java': 'package domain;\npublic class User { public void name() {} }',
      'domain/Mapper.java': `package domain;
public class Mapper {
  public User fromDto(dto.User in) { return null; }
  public dto.User toDto(User in) { return null; }
  @Ann(dto.User.class)
  public User noted() throws dto.User { return null; }
  void parameter(Mapper m) { m.fromDto(null).name(); }
  void qualified(Mapper m) { m.toDto(null).name(); }
  void annotated(Mapper m) { m.noted().name(); }
}`,
      'A.cs': 'namespace Dto { public class Item { public void End() {} } }\nnamespace Dom { public class Item { public void End() {} } }',
      'B.cs': 'namespace Dom { public class Source {\n [Produces(typeof(Dto.Item))] public Item First(Dto.Item a) { return null; }\n public Dto.Item Second(Item a) { return null; }\n void Plain(Source s) { s.First(null).End(); }\n void Written(Source s) { s.Second(null).End(); } } }',
      'dto/Item.kt': 'package dto\nclass Row { fun end() {} }',
      'dom/Item.kt': 'package dom\nclass Row { fun end() {} }\nclass Rows { fun first(a: dto.Row): Row = TODO()\n  fun second(a: Row): dto.Row = TODO() }\nclass Outer { fun end() {}\n  class Inner { fun end() {} } }\nclass Makes { fun make(): Outer.Inner = TODO() }\nclass KUser { fun plain() { Rows().first(x).end() }\n  fun written() { Rows().second(x).end() }\n  fun within() { Makes().make().end() } }',
      'C.swift': 'class Cell { func end() {} }\nenum Lib { class Cell { func end() {} } }\nclass Cells { func first(a: Lib.Cell) -> Cell { a }\n  func second(a: Cell) throws -> Lib.Cell { a } }\nclass SUser { func bare() { Cells().first(a: x).end() }\n  func dotted() { Cells().second(a: x).end() } }',
    });
    expect(calls('parameter')).toEqual(['domain::Mapper::fromDto', 'domain::User::name']);
    expect(calls('qualified')).toEqual(['domain::Mapper::toDto', 'dto::User::name']);
    expect(calls('annotated')).toEqual(['domain::Mapper::noted', 'domain::User::name']);
    expect(calls('Plain')).toEqual(['Dom::Item::End', 'Dom::Source::First']);
    expect(calls('Written')).toEqual(['Dom::Source::Second', 'Dto::Item::End']);
    expect(calls('plain')).toEqual(['dom::Row::end', 'dom::Rows::first']);
    expect(calls('written')).toEqual(['dom::Rows::second', 'dto::Row::end']);
    expect(calls('within')).toEqual(['dom::Makes::make', 'dom::Outer::Inner::end']);
    expect(calls('bare')).toEqual(['Cell::end', 'Cells::first']);
    expect(calls('dotted')).toEqual(['Cells::second', 'Lib::Cell::end']);
  });

  it('takes brackets around `new B()` for a B only when they hold nothing else', async () => {
    const java = (types: string): string => `class C { void end() {} }\nclass B { ${types} void end() {} }`;
    await index({
      'A.java': `${java('B(String s) {} C other() { return null; }')}\nclass U { void inner() { (new B(")").other()).end(); }\n void whole() { (new B(")")).end(); }\n void sum() { (new B("") + "a").end(); } }`,
      'A.cs': 'class CC { public void End() {} }\nclass BC { public CC Other() { return null; } public void End() {} }\nclass V { void Inner() { (new BC().Other()).End(); }\n void Whole() { (new BC()).End(); }\n void Cast() { (new BC() as CC).End(); } }',
      'A.php': '<?php\nclass CP { function end() {} }\nclass BP { function other(): CP {} function end() {} }\nclass W { function nested() { (new BP()->other())->end(); }\n function direct() { (new BP)->end(); } }',
    });
    expect(calls('inner')).not.toContain('B::end');
    expect(calls('whole')).toEqual(['B::end']);
    expect(calls('sum')).toEqual([]);
    expect(calls('Inner')).not.toContain('BC::End');
    expect(calls('Whole')).toEqual(['BC::End']);
    expect(calls('Cast')).toEqual([]);
    expect(calls('nested')).not.toContain('BP::end');
    expect(calls('direct')).toEqual(['BP::end']);
  });

  it('takes `Self.make` for the static `make` of a type that has both', async () => {
    await index({ 'A.swift': 'class Both { func make() {}\n  static func make(_ a: Int) {}\n  func both() { Self.make(1) } }' });
    const caller = cg.searchNodes('both').map((r) => r.node).find((n) => n.name === 'both')!;
    expect(cg.getCallees(caller.id).map((c) => c.node.startLine)).toEqual([2]);
  });

  it('links nothing past a call whose overloads give different types', async () => {
    await index({ 'A.cs': 'class X { public void End() {} }\nclass Y { public void End() {} }\nclass B { public X Make(int a) { return null; }\n public Y Make(string a) { return null; } }\nclass U { void Pick(B b) { b.Make("s").End(); } }' });
    expect(calls('Pick')).toEqual(['B::Make']);
  });

  it('takes a method named `newItem` for a call, not for `new Item`', async () => {
    await index({ 'A.cs': 'class Item { public Item Go() { return this; } public void End() {} }\nclass Other { public Other Go() { return this; } public void End() {} }\nclass U { Other newItem() { return null; }\n void Fresh() { newItem().Go().End(); } }' });
    expect(calls('Fresh')).toEqual(['Other::End', 'Other::Go', 'U::newItem']);
  });

  it('takes a new object with an initializer or a body of its own for its class', async () => {
    await index({
      'A.cs': 'class Opt { public int Depth; public void Build() {} }\nclass Far { public void Build() {} }\nclass U { void Set() { (new Opt { Depth = 3 }).Build(); } void Both() { (new Opt() { Depth = 3 }).Build(); } }',
      'T.java': 'class Task { void start() {} }\nclass Else { void start() {} }\nclass V { void body() { (new Task() { void inner() {} }).start(); } }',
    });
    expect([calls('Set'), calls('Both'), calls('body')]).toEqual([['Opt::Build'], ['Opt::Build'], ['Task::start']]);
  });

  it('is not misled by quotes in comments between the arguments', async () => {
    await index({ 'a.php': "<?php\nclass X { function end() {}\n function two($a): Y {} }\nclass Y { function end() {} }\nclass B { function one($a): X {} }\nclass U { function noted(B $b) { $b->one(1 /* don't */)->two(2 /* can't */)->end();\n $b->one(1 // it's\n )->two(2 # (\n )->end(); } }" });
    expect([...new Set(calls('noted'))]).toEqual(['B::one', 'X::two', 'Y::end']);
  });

  it('follows a base class that a sync changes on the way', async () => {
    await index({
      'P.java': 'class P { void end() {} }', 'Q.java': 'class Q { void end() {} }', 'R.java': 'class R extends P {}',
      'B.java': 'class B { R one() { return null; } }', 'U.java': 'class U { void go(B b, Object o) { b.one().end(); }\n void cast(Object o) { ((R) o).end(); } }',
    });
    expect([calls('go'), calls('cast')]).toEqual([['B::one', 'P::end'], ['P::end']]);
    write({ 'R.java': 'class R extends Q {}' });
    await cg.sync();
    expect([calls('go'), calls('cast')]).toEqual([['B::one', 'Q::end'], ['Q::end']]);
  });

  it('stays quick on text made to be slow', async () => {
    const long = `b${'.one("")'.repeat(400)}`;
    const spaces = ' '.repeat(12_000);
    await index({
      'A.java': `class B { B one(String s) ${BODY} }\nclass U { void run(B b) {\n${`${long};\n`.repeat(20)}} }`,
      'A.php': `<?php\nclass P { /** @return ${'P<@return P<'.repeat(20_000)} */ function p() {} }\nclass V { function go(P $p) {\n${`$p->p()->p${spaces}()->p();\n`.repeat(40)}} }`,
      'K.kt': `class X { fun end() {} }\nclass K {\n${Array.from({ length: 1_000 }, (_, i) => `  fun /* ${'fun '.repeat(200)}${`k${i}<>`.repeat(250)} */ k${i}(): X = X()\n`).join('')}}\nfun go(k: K) {\n${Array.from({ length: 1_000 }, (_, i) => `  K().k${i}().end()\n`).join('')}}\n`,
      'C.java': `class C { C two() ${BODY} }\nclass W { void run(C b) {\n${`((C)(${'x'.repeat(8_000)}))${'.two()'.repeat(60)};\n`.repeat(40)}b.one("${'a<'.repeat(40_000)}").two();\n} }`,
    });
  }, 20_000);
});
