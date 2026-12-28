/** What a function takes and what a call gives it, read from the text: `src/graph/inputs.ts`. */
import { describe, expect, it } from 'vitest';
import type { Language } from '../src/types';
import { callsIn, inputsOf, judge, maskCode, type Inputs } from '../src/graph/inputs';

/** The inputs of the function whose definition opens at `name`'s first line in `text`. */
const inputs = (language: Language, text: string, name: string, method = false): Inputs | null =>
  inputsOf(maskCode(text, language), language, { name, startLine: text.split('\n').findIndex((line) => line.includes(name)) + 1, startColumn: 0, isMethod: method });
const said = (found: Inputs | null) => found && found.params.map((p) => `${p.rest ? '*' : ''}${p.name}${p.required || p.rest ? '' : '?'}`).join(' ');

describe('the inputs of a function', () => {
  it.each<[Language, string, string, string | null, boolean?]>([
    ['typescript', 'export function sync(root: string, { a, b }: { a: number; b: Map<string, number> } = { a: 1, b: x }, ...rest: string[]) {', 'sync', 'root { a, b }? *rest'],
    ['typescript', 'export async function sync<T extends Map<string, number>>(this: void, a?: T, b = f(1, 2)) {', 'sync', 'a? b?'],
    ['typescript', 'const sync = async (root: string) => sync(root, 1, 2);', 'sync', 'root'],
    ['typescript', 'const sync: (a: string) => void = (root) => {};', 'sync', 'root'],
    ['javascript', 'const sync = root => root;', 'sync', 'root'],
    ['javascript', 'const sync = function (root, force) {};', 'sync', 'root force'],
    ['typescript', '  constructor(private readonly a: number, @Inject(X, Y) b?: string) {}', 'constructor', 'a b?', true],
    ['typescript', 'function sync(a: string, // a, b\n  b: string) {', 'sync', 'a b'],
    ['tsx', 'const Sync = memo(function (props) {});', 'Sync', null],
    ['python', '    def sync(self, root: dict[str, int], *, force, deep=None, **more):', 'sync', 'root force deep? *more', true],
    ['python', 'def sync(root, text="a, b"):', 'sync', 'root text?'],
    ['go', 'func (s *S) Sync(a, b int, fn func(int, int) error, rest ...string) error {', 'Sync', 'a b fn *rest'],
    ['java', '  public <T> int sync(final Map<String, Integer> m, @X(a = 1) int[] n, int... r) {', 'sync', 'm n *r', true],
    ['kotlin', '  fun sync(a: Int, f: (Int, Int) -> Unit = {}, vararg r: Int): Int {', 'sync', 'a f? *r', true],
    ['csharp', '  public int Sync(string s = "a,b", Dictionary<string, int> d = null, params int[] r) {', 'Sync', 's? d? *r', true],
    ['csharp', '  public static int Sync(this string s, int n) {', 'Sync', null, true],
    ['php', 'function sync(array $a, ?int $b = 1, &...$r) {', 'sync', 'a b? *r'],
    ['ruby', '  def sync(a, b = 1, *r, key:, k2: 2, &blk)', 'sync', 'a b? *r key k2?', true],
    ['ruby', '  def sync a, b', 'sync', null, true],
    ['rust', "fn sync<'a>(&mut self, a: Vec<(i32, i32)>, f: impl Fn(i32) -> i32, s: &'a str) -> i32 {", 'sync', 'a f s', true],
    ['swift', '  func sync(_ a: Int, to b: Int = 3, c: Int...) -> Int {', 'sync', '_ to? *c', true],
    ['dart', '  int sync(int a, {int? b, required List<int> c}) {', 'sync', 'a b? c', true],
    ['dart', '  int sync(int a, [int b = 1]) => a;', 'sync', 'a b?', true],
    ['scala', '  def sync(a: Map[Int, Int], b: String = "x", r: Int*): Int =', 'sync', 'a b? *r', true],
    ['scala', '  def sync(a: Int)(implicit c: Int): Int =', 'sync', null, true],
    ['c', 'static int sync(void) {', 'sync', ''],
    ['c', 'int sync(const char *a, int b[], ...) {', 'sync', 'a b *...'],
    ['cpp', 'int Box::sync(std::map<int, int> m, int b = 2) {', 'sync', 'm b?', true],
    ['lua', 'function sync(a, b)', 'sync', null],
  ])('%s: %s', (language, text, name, expected, method) => {
    expect(said(inputs(language, text, name, method))).toBe(expected);
  });
});

describe('a call after a change', () => {
  const rule = (language: Language, before: string, after: string, call: string, callLanguage = language, name = 'sync') => {
    const from = inputs(language, before, name, /self/.test(before))!;
    const to = inputs(language, after, name, /self/.test(after))!;
    return callsIn(maskCode(call, callLanguage), callLanguage, name).map(({ call: one }) => judge(one, [from], [to]));
  };
  const ts = (before: string, after: string, call: string) => rule('typescript', `function sync(${before}) {`, `function sync(${after}) {`, call);

  it.each<[string, string, string, string]>([
    ['root: string', 'root: string, force: boolean', 'sync(a)', 'broken'],
    ['root: string', 'root: string, force: boolean', 'sync(a, f(1, 2))', 'fits'],
    ['root: string', 'root: string, force: boolean', 'sync(...a)', 'unsure'],
    ['root: string', 'root: string, force: boolean', 'list.map(sync)', 'unsure'],
    ['root: string', 'root: string, force: boolean', 'sync.call(x, a)', 'unsure'],
    ['root: string', 'root: string, force: boolean', 'sync<string>(a)', 'broken'],
    ['root: string', 'root: string, force: boolean', 'sync?.(a,)', 'broken'],
    ['root: string', 'root: string, force: boolean', 'sync(a < b, c > (d))', 'unsure'],
    ['root: string', 'root: string, force: boolean', 'sync(/[(,]/)', 'broken'],
    // It never fitted, so the edit did not break it.
    ['root: string', 'root: string, force: boolean', 'sync()', 'unsure'],
    ['a, b', 'a', 'sync(1, 2)', 'broken'],
    ['a, b?', 'a, b', 'sync(1)', 'broken'],
    ['a', 'a, b?', 'sync(1)', 'fits'],
    ['a = 1', 'a = 2', 'sync()', 'fits'],
    ['a: string', 'a: number', 'sync(1)', 'unsure'],
    ['a: string', 'a: string | null', 'sync(1)', 'fits'],
    ['a: string', 'path: string', 'sync(1)', 'fits'],
    ['a, b', 'b, a', 'sync(1, 2)', 'unsure'],
    ['a, b?, c?', 'a, c?', 'sync(1)', 'fits'],
    ['a, b?, c?', 'a, c?', 'sync(1, 2)', 'unsure'],
  ])('(%s) to (%s): %s %s', (before, after, call, expected) => {
    expect(ts(before, after, call)).toEqual([expected]);
  });

  it.each<[string, Language, string, string, string, string]>([
    ['a keyword', 'python', 'def sync(a, b=1):', 'def sync(a, force, b=1):', 'sync(1, force=True)', 'fits'],
    ['a renamed keyword', 'python', 'def sync(a, b=1):', 'def sync(a, c=1):', 'sync(1, b=2)', 'broken'],
    ['an unpacked list', 'python', 'def sync(a):', 'def sync(a, b):', 'sync(*args)', 'unsure'],
    ['a pointer is no spread', 'c', 'int sync(int a) {', 'int sync(int a, int b) {', 'sync(*p);', 'broken'],
    ['a call that may give several values', 'go', 'func sync(a int) {', 'func sync(a, b int) {', 'sync(pair())', 'unsure'],
    ['a trailing block', 'kotlin', 'fun sync(a: Int) {', 'fun sync(a: Int, f: () -> Unit) {', 'sync(1) { x }', 'unsure'],
    ['no brackets', 'ruby', 'def sync(a)', 'def sync(a, b)', 'sync 1', 'unsure'],
    ['a default another declaration may give', 'cpp', 'int sync(int a) {', 'int sync(int a, int b) {', 'sync(1);', 'unsure'],
    ['a method called on its type', 'rust', 'fn sync(&self) {', 'fn sync(&self, b: i32) {', 'Box::sync(&b);', 'unsure'],
  ])('%s, %s', (_, language, before, after, call, expected) => {
    expect(rule(language, before, after, call)).toEqual([expected]);
  });

  it('is not one in a comment, a string or the definition, and has its line', () => {
    const text = '// sync(1)\nconst a = "sync(1)";\nfunction sync(a) {}\nobj\n  .sync(\n    1,\n    2);\nresync(1);\nsync(3)';
    expect(callsIn(maskCode(text, 'javascript'), 'javascript', 'sync').map(({ line }) => line)).toEqual([5, 9]);
  });

  it('takes a decorated Python function as unsure, since the decorator may give an input', () => {
    expect(rule('python', '@task(bind=True)\ndef sync(a):', '@task(bind=True)\ndef sync(ctx, a):', 'sync(1)')).toEqual(['unsure']);
  });
});

it('reads each function of a large file without going over the file again', () => {
  const text = Array.from({ length: 20_000 }, (_, i) => `def f${i}(a, b=1):\n    return f${i}(a)\n`).join('');
  const code = maskCode(text, 'python');
  const started = performance.now();
  for (let i = 0; i < 20_000; i++) expect(inputsOf(code, 'python', { name: `f${i}`, startLine: 2 * i + 1, startColumn: 0, isMethod: false })!.params.length).toBe(2);
  // About 0.2 s; going over the file for each took minutes.
  expect(performance.now() - started).toBeLessThan(5000);
});
