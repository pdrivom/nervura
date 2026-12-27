/**
 * Which of a file's lines name a word, found by searching the lines' text as
 * one string. Asking each line in turn whether it holds a name, for every name
 * a file's references ask about, was one of the larger costs of resolving
 * Python; a single search passes over the lines that don't.
 */

interface JoinedLines {
  text: string;
  /** Where each line starts in `text`, and where one after the last would. */
  starts: Int32Array;
}

/** By the array of lines, which its owner never changes and drops on its own terms. */
const JOINED = new WeakMap<readonly string[], JoinedLines>();

function joined(lines: readonly string[]): JoinedLines {
  let own = JOINED.get(lines);
  if (!own) {
    const starts = new Int32Array(lines.length + 1);
    for (let i = 0; i < lines.length; i++) starts[i + 1] = starts[i]! + lines[i]!.length + 1;
    JOINED.set(lines, (own = { text: lines.join('\n'), starts }));
  }
  return own;
}

/**
 * The first line from `from` up to `to` (exclusive) that holds `name` and
 * passes `test`, or -1: what testing `line.includes(name) && test(line)` on
 * each line in turn finds. No line of `lines` may hold a newline.
 */
export function firstLineNaming(
  lines: readonly string[],
  name: string,
  test: (line: string, index: number) => boolean,
  from = 0,
  to = lines.length,
): number {
  const end = Math.min(to, lines.length);
  if (from >= end || name.includes('\n')) return -1;
  if (name === '') {
    for (let i = from; i < end; i++) if (test(lines[i]!, i)) return i;
    return -1;
  }
  const { text, starts } = joined(lines);
  let line = from;
  for (let at = text.indexOf(name, starts[from]!); at >= 0; at = text.indexOf(name, starts[line]!)) {
    // The line `at` is on: the last that starts at or before it.
    let hi = lines.length;
    while (line + 1 < hi) {
      const mid = (line + hi) >>> 1;
      if (starts[mid]! <= at) line = mid;
      else hi = mid;
    }
    if (line >= end) return -1;
    if (test(lines[line]!, line)) return line;
    if (++line >= end) return -1;
  }
  return -1;
}

/** `lines.slice(from, to).join('\n')`, without joining them again. */
export function linesText(lines: readonly string[], from: number, to: number): string {
  const end = Math.min(to, lines.length);
  if (from >= end) return '';
  const { text, starts } = joined(lines);
  return text.slice(starts[from]!, starts[end]! - 1);
}

/** Whether some mention of `name` in `text`, within a longer word too, is followed by `follows` (a sticky pattern). */
export function nameFollowedBy(text: string, name: string, follows: RegExp): boolean {
  for (let at = text.indexOf(name); at >= 0; at = text.indexOf(name, at + 1)) {
    follows.lastIndex = at + name.length;
    if (follows.test(text)) return true;
  }
  return false;
}
