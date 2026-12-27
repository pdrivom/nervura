/**
 * The kernel's `stripPython` blanks a Python source's comments and docstrings
 * for the resolver, and answers with the string the TypeScript one does: every
 * reading of the text after it goes by offset.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { getKernel } from '../src/extraction/kernel/loader';
import { stripCommentsForRegex } from '../src/resolution/strip-comments';

const before = process.env.CODEGRAPH_KERNEL;
afterEach(() => {
  if (before === undefined) delete process.env.CODEGRAPH_KERNEL;
  else process.env.CODEGRAPH_KERNEL = before;
});

const ATOMS = [
  '\n', '\r\n', '"', "'", '"""', "'''", '#', '\\', '\\\n', ' ', '\t', 'x', 'def f():', '    return 1', '"doc"', "r'\\d'", 'é', '漢', '🚀', '\u2028', '',
];

const kernel = getKernel();
describe.runIf(kernel !== null)("the kernel's stripPython", () => {
  it('answers as the TypeScript does on texts put together from what it looks for', () => {
    expect(typeof kernel!.stripPython).toBe('function');
    process.env.CODEGRAPH_KERNEL = '0';
    let state = 41;
    const rand = (max: number): number => {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      return Math.floor((state / 0x100000000) * max);
    };
    for (let n = 0; n < 20_000; n++) {
      const text = Array.from({ length: rand(24) }, () => ATOMS[rand(ATOMS.length)]!).join('');
      const native = kernel!.stripPython!(text);
      if (native !== stripCommentsForRegex(text, 'python')) expect(native, JSON.stringify(text)).toBe(stripCommentsForRegex(text, 'python'));
    }
  });
});

describe('stripping a Python text', () => {
  it('gives the same string with the kernel and without', () => {
    const texts = ['a = "é#"  # 🚀 note\n', 'a = 1  # \ud83d half a character\nb = "\udc00"\n', '"""doc\n"""\nx = 1\n'];
    const strip = (tail: string): string[] => texts.map((text) => stripCommentsForRegex(text + tail, 'python').slice(0, text.length));
    delete process.env.CODEGRAPH_KERNEL;
    const withKernel = strip('p');
    process.env.CODEGRAPH_KERNEL = '0';
    // Another tail, so none is answered from the last ones stripped.
    expect(strip('q')).toEqual(withKernel);
    expect(withKernel[1]).toBe(`a = 1  ${' '.repeat('# \ud83d half a character'.length)}\nb = "\udc00"\n`);
  });
});
