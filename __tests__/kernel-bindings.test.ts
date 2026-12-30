import { expect, it } from 'vitest';
import { getKernel } from '../src/extraction/kernel/loader';

const kernel = getKernel();
it.runIf(kernel !== null)('indexes whole names and enclosing lists at UTF-16 offsets', () => {
  const Index = kernel!.JsBindingIndex!;
  for (const code of [
    '😀 (a, obj.a, ...a, $a, aa, a$, éa, a.b, [a], {a}, (a), a)',
    'a) (a; a, (a), a) ((a] a, {a; a}, a)',
    '(' + ' '.repeat(1999) + 'a a',
    '((a) [a; (a)] a; a)',
  ]) {
    const index = new Index(code);
    for (const name of ['a', '$a', 'aa', 'absent']) {
      const expected: number[] = [];
      for (let at = code.indexOf(name); at >= 0; at = code.indexOf(name, at + 1)) {
        const before = code.slice(0, at);
        if (/[\w$]$/.test(before) || /[\w$]/.test(code[at + name.length] ?? '') ||
            (before.endsWith('.') && !before.endsWith('...'))) continue;
        let open = -1;
        let depth = 0;
        for (let i = at - 1; i >= 0 && at - i <= 2000; i--) {
          const c = code[i]!;
          if (')]}'.includes(c)) depth++;
          if ('([{'.includes(c) && depth-- === 0) {
            if (c === '(') open = i;
            break;
          }
          if (c === ';' && !depth) break;
        }
        expected.push(at, open);
      }
      expect(index.occurrences(name)).toEqual(expected);
    }
  }
});

it.runIf(kernel !== null)('tracks multiline Python bindings across quotes, continuations and unmatched closers', () => {
  const starts = kernel!.pythonStatementStarts!;
  expect(starts('from x import (\n a,\n b)\nprint(")")\n] stray\n')).toEqual([true, false, false, true, true, true]);
  expect(starts("s = '😀(\\\'['\nx = \\\uFEFF\n  1\ny = \\\u0085\n2")).toEqual([true, true, false, true, true]);
});
