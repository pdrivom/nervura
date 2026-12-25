/**
 * Calls written outside a function's body: at the top level, in a class body,
 * in a declaration's value, a macro among items, a constructor's initializer
 * list, and the later sections of a Dart cascade. Read by the wasm walker and
 * by the native kernel, when one is built, alike.
 */
import { describe, it, expect, beforeAll, afterEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { CodeGraph } from '../src';
import { extractFromSource } from '../src/extraction';
import { initGrammars, loadGrammarsForLanguages } from '../src/extraction/grammars';
import { resetKernelForTests, tryKernelExtract } from '../src/extraction/kernel';
import type { ExtractionResult, Language } from '../src/types';

const KERNEL = path.join(__dirname, '..', 'codegraph-kernel', 'prebuilds', `${process.platform}-${process.arch}`, 'codegraph-kernel.node');

/** `caller > callee` of every call, `-` for the file itself. */
const callsOf = (result: ExtractionResult): string[] => {
  const names = new Map(result.nodes.map((n) => [n.id, n.kind === 'file' ? '-' : n.name]));
  return result.unresolvedReferences.filter((r) => r.referenceKind === 'calls').map((r) => `${names.get(r.fromNodeId)} > ${r.referenceName}`);
};

const CASES: [string, Language, string, string, string[]][] = [
  ['Ruby class bodies, blocks and scripts', 'ruby', 'a.rb', `require 'json'
class Job
  LIMIT = compute(4)
  validates :x
  before do
    setup
  end
end
get('/') { top 1 }
app = build(2)
`, ['LIMIT > compute', 'Job > validates', 'Job > before', 'Job > setup', '- > get', '- > top', 'app > build']],
  ['Lua assignments and tables', 'lua', 'a.lua', `local a = require("x")
local cfg = setup(1)
local M = { v = make(2), on = function() inner(3) end }
M.z = make(4)
return finish(5)
`, ['cfg > setup', 'M > make', 'on > inner', '- > make', '- > finish']],
  ['Rust macros among items', 'rust', 'a.rs', `macro_rules! wrap { ($e:expr) => { $e } }
macro_rules! items { ($($t:tt)*) => { $($t)* } }
thread_local! { static A: i32 = helper(1); }
lazy_static! { static ref B: Conf = Conf::new(); }
wrap!(other(2));
items! { pub fn go(x: i32) -> i32 { inner(x) } struct Pair(A); }
`, ['- > helper', '- > Conf::new', '- > other', '- > inner']],
  ['Dart cascades', 'dart', 'a.dart', `void go(P p) {
  p..one()..two(3);
  P()..three();
  p..field.other()..value = 1;
}
`, ['go > p.one', 'go > p.two', 'go > P', 'go > P().three']],
  ['C++ initializer lists and namespace values', 'cpp', 'a.cpp', `class Db : public Base {
 public:
  Db(int n) : Base(limit(n)), size_{measure(n)} { open(); }
};
namespace n { static int g = compute(5); }
int h = compute(6);
`, ['Db > limit', 'Db > measure', 'Db > open', '- > compute', '- > compute']],
];

describe('calls outside function bodies', () => {
  beforeAll(async () => {
    await initGrammars();
    await loadGrammarsForLanguages(CASES.map(([, language]) => language));
  });
  afterEach(() => {
    delete process.env.CODEGRAPH_KERNEL;
    delete process.env.CODEGRAPH_KERNEL_LANGS;
    resetKernelForTests();
  });

  it.each(CASES)('%s', (_name, language, file, source, expected) => {
    process.env.CODEGRAPH_KERNEL = '0';
    expect(callsOf(extractFromSource(file, source, language)).sort()).toEqual([...expected].sort());
  });

  it.skipIf(!fs.existsSync(KERNEL)).each(CASES)('%s, in the kernel', (_name, language, file, source, expected) => {
    resetKernelForTests();
    process.env.CODEGRAPH_KERNEL_LANGS = 'all';
    expect(callsOf(tryKernelExtract(file, source, language)!).sort()).toEqual([...expected].sort());
  });
});

describe('what a call outside a method links to', () => {
  let root = '';
  let cg: CodeGraph;
  const links = async (files: Record<string, string>): Promise<string[]> => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'cg-outside-calls-'));
    for (const [file, text] of Object.entries(files)) fs.writeFileSync(path.join(root, file), text);
    cg = await CodeGraph.init(root, { index: true });
    return cg.getFiles().flatMap((f) => cg.getOutgoingEdgesFrom(cg.getNodesInFile(f.path).map((n) => n.id)))
      .filter((e) => e.kind === 'calls').map((e) => `${e.line} ${cg.getNode(e.target)!.qualifiedName}`).sort();
  };
  afterEach(() => {
    cg?.close();
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('is no method of an unrelated Ruby class, nor a variable', async () => {
    expect(await links({
      'errors.rb': 'class ShowErrors\n  def puts(x); end\nend\n',
      'cookies.rb': 'describe "x" do\n  template = 1\n  def nested(x); end\nend\ndef shared(x); end\n',
      'script.rb': 'puts "a"\ntemplate(:b)\nnested 1\nshared 2\n',
    })).toEqual(['4 shared']);
  });

  it('is a class method where a Ruby class has an instance method of the name too', async () => {
    expect(await links({
      'app.rb': 'module Helpers\n  def error(x); end\nend\nclass Base\n  include Helpers\n  def self.error(x); end\n  error 404\nend\n',
    })).toEqual(['7 Base::error']);
  });

  it('is no method of a Ruby `Struct.new` block it stands outside of', async () => {
    expect(await links({
      'point.rb': 'Point = Struct.new(:x) do\n  def label\n    "p"\n  end\n  def shown\n    label\n  end\nend\n',
      'page.rb': 'class Page\n  def title(label)\n    if label\n      label\n    end\n  end\nend\n',
    })).toEqual(['6 Point::label']);
  });

  it('is an instance method in a Ruby class body only where the class has it too', async () => {
    expect(await links({
      'a.rb': 'module Dsl\n  def field(x); end\nend\nclass Yes\n  include Dsl\n  extend Dsl\n  field 7\nend\nclass No\n  include Dsl\n  field 11\n  before do\n    field 13\n  end\nend\n',
      'b.rb': 'module Own\n  module_function\n  def make(x); end\n  MADE = make 4\nend\n',
    })).toEqual(['13 Dsl::field', '4 Own::make', '7 Dsl::field']);
  });

  it('is a method of what the Dart cascade is on, or nothing', async () => {
    expect(await links({
      'sock.dart': 'class Socket { void close() {} }\nclass Box { Box add(int x) => this; void seal() {} }\nclass Other { void add(int x) {} }\n',
      'use.dart': "import 'sock.dart';\nimport 'dart:io';\nvoid go(Box box, HttpClient client) {\n  box\n    ..add(1)\n    ..seal();\n  client..close();\n}\n",
    })).toEqual(['5 Box::add', '6 Box::seal']);
  });
});
