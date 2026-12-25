import { describe, it, expect } from 'vitest';
import { bareWordAt, nameBefore, namesBareWord } from '../src/resolution/name-matcher';

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

describe('the scans that replaced a regex per name', () => {
  it('answer as the regexes do', () => {
    // A fixed-seed walk over the characters that decide a word's edges.
    let seed = 7;
    const pick = <T>(from: readonly T[]): T => from[(seed = (seed * 48271) % 2147483647) % from.length]!;
    const pieces = ['a', 'ab', 'a_', '$', '$a', '.', ' ', '\n', '\t', '[', '(', ')', ',', '=', '1', 'é', 'aé'] as const;
    for (let n = 0; n < 30000; n++) {
      const name = pick(['a', 'ab', '$a', 'a$', '_', 'aa', 'é']);
      let text = '';
      for (let i = pick([0, 1, 2, 3, 5, 9]); i > 0; i--) text += pick(pieces);
      const from = pick([0, 0, 1, 3]);
      const re = new RegExp(`(?<![.\\w])${escape(name)}\\b`, 'g');
      re.lastIndex = from;
      expect([text, name, bareWordAt(text, name, from)]).toEqual([text, name, re.exec(text)?.index ?? -1]);
      expect([text, name, namesBareWord(text, name)])
        .toEqual([text, name, new RegExp(`(?<![\\w.])${escape(name)}\\b(?!\\s*[.\\[])`).test(text)]);
      expect([text, name, nameBefore(text, name, /\s*[(,]/y)])
        .toEqual([text, name, text.search(new RegExp(`(?<![\\w$])${escape(name)}\\s*[(,]`))]);
    }
  });
});
