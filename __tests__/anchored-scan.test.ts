/**
 * The searches that link lookup tables, HTTP clients and queues look for the
 * rare part of a match first (`[key](`, `.add('`) and then read the name in
 * front of it. Each must find exactly what a plain search for its pattern
 * finds, and must not run that pattern where no match can be.
 */
import { describe, it, expect, vi } from 'vitest';
import { anchoredScan, type AnchoredScan } from '../src/resolution/synth-utils';
import { TIER_SCANS } from '../src/resolution/tier-synthesizer';
import { REGISTRY_DISPATCH_SCAN } from '../src/resolution/callback-synthesizer';

type Found = Array<[number, ...Array<string | undefined>]>;

function plain(scan: AnchoredScan, text: string): Found {
  const found: Found = [];
  for (const m of text.matchAll(new RegExp(scan.pattern.source, 'g'))) found.push([m.index, ...m]);
  return found;
}

function anchored(scan: AnchoredScan, text: string): Found {
  const found: Found = [];
  for (let m = scan.next(text, 0); m; m = scan.next(text, m.index + m[0].length)) found.push([m.index, ...m]);
  return found;
}

const SCANS: Array<[string, AnchoredScan]> = [['registry', REGISTRY_DISPATCH_SCAN], ...Object.entries(TIER_SCANS)];

const WRITTEN: Record<string, string[]> = {
  registry: [
    'new this.commands[command](args).execute()',
    'handlers[name](x); a.b[c.d].run()',
    'this . table [ key ] ( )',
    'x$new Foo[bar](1)',
    'a[b][c](d)',
    '9abc[key](1)',
    'table\n  [key]\n  .run()',
    "table['save']()",
    'é[key]() ñame[key]()',
  ],
  member: [
    "axios.get('/x')",
    "this.api.client.post<User>('/x')",
    'a.get.get(1).get(2)',
    "api\n  .delete(`/x`)",
    'x.$get(1) y.getter(2) z.get',
    '9api.get(1)',
    'a.b.get(1)c.put(2)',
  ],
  queueAdd: ["this.mailQueue.add('welcome', {})", "q.add ( `job` ) r.add(\"x\")s.add('y')", "set.add(value); q.add('unclosed", 'q.add("a\')'],
  queueProcess: ["queue.process('welcome', 5, handler)", 'q.process(handler) q.process(3, h)', "a.process.process('x', y)"],
};

describe('a search that starts at the rare part of a match', () => {
  it.each(SCANS)('%s finds what the plain search finds in written cases', (name, scan) => {
    const all = Object.values(WRITTEN).flat();
    for (const text of [...all, all.join(' '), all.join('\n'), all.join('')]) expect(anchored(scan, text)).toEqual(plain(scan, text));
    expect(WRITTEN[name]!.some((text) => anchored(scan, text).length > 0)).toBe(true);
  });

  it.each(SCANS)('%s finds what the plain search finds in random text', (_name, scan) => {
    const pieces = ['a', 'Zz', '$', '_', '9', '.', ' ', '\n', '\u00a0', 'é', '(', ')', '[', ']', '<', '>', ',', ';', "'", '"', '`',
      'this.', 'new ', 'q.', '[key]', '[k.v](', '].run', '.get(', '.post<T>(', '.$put (', ".add('j'", '.add(', '.process(', "'w', ", '5, '];
    let seed = 7;
    const pick = (n: number): number => ((seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) >>> 8) % n;
    let matches = 0;
    for (let round = 0; round < 6000; round++) {
      let text = '';
      for (let i = pick(24) + 1; i > 0; i--) text += pieces[pick(pieces.length)];
      const want = plain(scan, text);
      matches += want.length;
      expect(anchored(scan, text), JSON.stringify(text)).toEqual(want);
    }
    expect(matches).toBeGreaterThan(100);
  });

  it('does not try the pattern on text with no rare part', () => {
    const scan = anchoredScan(/([A-Za-z_$][\w$]*)\s*\.\s*add\(/, /\.\s*add\(/);
    const tried = vi.spyOn(scan.pattern, 'exec');
    expect(scan.next('const total = first + second; '.repeat(2000), 0)).toBeNull();
    expect(tried).not.toHaveBeenCalled();
    expect(scan.next(`${'const total = first; '.repeat(2000)}set.add(1)`, 0)?.[1]).toBe('set');
    expect(tried.mock.calls.length).toBeLessThan(10);
  });

  it('tries each name of a long run once, however many rare parts it holds', () => {
    const scan = anchoredScan(/([A-Za-z_$][\w$]*)\s*\.add\('/, /\.add/);
    // One unbroken run of names, dots and blanks: every `.add` in it is a near miss.
    const near = 5_000;
    const tried = vi.spyOn(scan.pattern, 'exec');
    expect(scan.next(`${'\n'.repeat(100_000)}${'set.add\n'.repeat(near)}`, 0)).toBeNull();
    // A name's every letter is a place to try; what follows an anchor is not tried again for the next.
    expect(tried.mock.calls.length).toBeLessThanOrEqual(near * 'setadd'.length);
  });
});
