/**
 * The files that do something when they are loaded or run: a CLI, a worker, a
 * script. Read by the viewer's entry points and by the map `nervura_explore`
 * answers a broad question with.
 */
import type CodeGraph from '../index';

/** A project file's text, or null when it can't be read. */
export type ReadText = (filePath: string) => string | null;

/**
 * Ranked rows examined before the test filter and the per-directory cap run.
 *
 * Fixed rather than a multiple of `limit` so the same project answers with the
 * same rows whatever the caller asks for. It also means the `total` on the two
 * derived lists is a FLOOR — "at least this many" — because the tests it skips
 * are only recognisable in JavaScript (`isTestFile` reads directory shapes and
 * CamelCase suffixes that do not survive translation into SQL). That is the
 * honest reading, and the viewer prints the rows rather than the count.
 */
export const SCAN_ROWS = 400;

/** The ranking of {@link CodeGraph.getTopCallingFiles}, without what only a SwiftUI preview runs. */
export function filesThatRun(cg: CodeGraph, readText: ReadText): ReturnType<CodeGraph['getTopCallingFiles']> {
  return withoutPreviews(cg, cg.getTopCallingFiles(SCAN_ROWS), readText);
}

/** A Swift file read for its `#Preview` blocks, at most. */
export const MAX_PREVIEW_SCAN = 1024 * 1024;

/**
 * The ranking with a Swift file's `#Preview { … }` calls taken out.
 *
 * A preview sits at the top level of a SwiftUI view's file, so its body's
 * constructions are module-level edges out of the file — and every view with
 * a preview ranked as "a file that runs something". A preview is Xcode's
 * canvas, never code the app runs. A file whose only module-level calls are
 * previews leaves the list; the rest are re-ranked on what is left.
 */
function withoutPreviews<T extends { nodeId: string; filePath: string; calls: number; reaches: number; score: number }>(cg: CodeGraph, rows: T[], readText: ReadText): T[] {
  let adjusted = false;
  const out: T[] = [];
  for (const row of rows) {
    if (!row.filePath.endsWith('.swift')) {
      out.push(row);
      continue;
    }
    const text = readText(row.filePath);
    const spans = text && text.includes('#Preview') ? swiftPreviewSpans(text) : [];
    if (spans.length === 0) {
      out.push(row);
      continue;
    }
    const inPreview = cg
      .getOutgoingEdges(row.nodeId)
      .filter((e) => (e.kind === 'calls' || e.kind === 'instantiates') && e.line != null && spans.some(([from, to]) => e.line! >= from && e.line! <= to)).length;
    if (inPreview === 0) {
      out.push(row);
      continue;
    }
    adjusted = true;
    const calls = row.calls - inPreview;
    if (calls > 0) out.push({ ...row, calls, score: calls * (1 + row.reaches) });
  }
  if (adjusted) out.sort((a, b) => b.score - a.score || b.calls - a.calls || (a.filePath < b.filePath ? -1 : a.filePath > b.filePath ? 1 : 0));
  return out;
}

/**
 * The line spans (1-based, inclusive) of a Swift file's top-level
 * `#Preview { … }` macros, trailing closures included — WidgetKit's
 * `#Preview(as: .systemSmall) { … } timeline: { … }` is one preview.
 */
export function swiftPreviewSpans(text: string): Array<[number, number]> {
  const lines = text.split(/\r?\n/);
  const spans: Array<[number, number]> = [];
  for (let i = 0; i < lines.length; i++) {
    if (!/^#Preview\b/.test(lines[i]!)) continue;
    let depth = 0;
    let opened = false;
    let end = -1;
    for (let j = i; j < lines.length && end < 0; j++) {
      const line = lines[j]!;
      for (let c = 0; c < line.length; c++) {
        const ch = line[c];
        if (ch === '{') {
          depth++;
          opened = true;
        } else if (ch === '}' && opened && --depth === 0) {
          // Another trailing closure (`} timeline: {`) continues the macro.
          const rest = `${line.slice(c + 1)} ${lines[j + 1] ?? ''}`;
          if (!/^\s*\w+\s*:\s*\{/.test(rest)) {
            end = j;
            break;
          }
        }
      }
    }
    if (end < 0) break;
    spans.push([i + 1, end + 1]);
    i = end;
  }
  return spans;
}
