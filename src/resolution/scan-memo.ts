/**
 * What the linking passes found a file does NOT hold, kept between syncs.
 *
 * A sync runs every pass over the whole project (see refreshSynthesis), and
 * for most files a pass reads the text only to find nothing in it. That answer
 * rests on the file's text alone, so it holds until the text changes. Only
 * "nothing here" is kept: a file that holds something is read and matched
 * against the graph every time, as before.
 */

import { createHash } from 'crypto';
import { CodeGraphPackageVersion } from '../mcp/version';
import type { ResolutionContext } from './types';

/** The questions, one bit each. */
export const SCAN = {
  /** No lookup table called by a runtime key. */
  registry: 1 << 0,
  /** No HTTP client call. */
  http: 1 << 1,
  /** No queue job or consumer. */
  queue: 1 << 2,
  /** No bus or socket event. */
  event: 1 << 10,
  /** No in-process emit or listener. */
  emitter: 1 << 3,
  /** No markup and no wrapped component. */
  markup: 1 << 4,
  /** No Pinia store factory. */
  storeFactory: 1 << 5,
  /** No Pinia store use. */
  storeUse: 1 << 6,
  /** No Vuex dispatch or commit. */
  vuex: 1 << 7,
  /** Nothing any pass reads: not a synthesis input. */
  notInput: 1 << 8,
  /** A synthesis input that makes no other file one. */
  plainInput: 1 << 9,
} as const;

export interface KnownFile {
  /** The hash the index holds for the file's text. */
  contentHash: string;
  /** The answers kept for that text; 0 when there are none. */
  known: number;
}

/**
 * What a kept answer is good for: this text, read by this release's rules. An
 * upgrade asks everything again. Between releases, a checkout of Nervura whose
 * patterns were edited needs a fresh index to see the edit everywhere.
 */
export const scanKey = (contentHash: string): string => `${CodeGraphPackageVersion}:${contentHash}`;

export class ScanMemo {
  /** Files whose text on disk was compared with the index's, and whether it is the same. */
  private readonly asIndexed = new Map<string, boolean>();
  private readonly changed = new Set<string>();

  constructor(private readonly files: Map<string, KnownFile>) {}

  has(file: string, scan: number): boolean {
    return ((this.files.get(file)?.known ?? 0) & scan) !== 0;
  }

  /**
   * Keep an answer read from `text`. Not when that is another text than the
   * index holds: a file saved since the sync read it. Its answer would be kept
   * under the hash of the text it had, and be wrong if that text came back.
   */
  note(file: string, scan: number, text: string): void {
    const entry = this.files.get(file);
    if (!entry || (entry.known & scan) === scan) return;
    let same = this.asIndexed.get(file);
    if (same === undefined) {
      same = createHash('sha256').update(text).digest('hex') === entry.contentHash;
      this.asIndexed.set(file, same);
    }
    if (!same) return;
    entry.known |= scan;
    this.changed.add(file);
  }

  /** The files with an answer the index does not hold yet. */
  *unsaved(): IterableIterator<{ file: string; key: string; known: number }> {
    for (const file of this.changed) {
      const { contentHash, known } = this.files.get(file)!;
      yield { file, key: scanKey(contentHash), known };
    }
  }
}

/**
 * The file's text when it may hold what `scan` asks about, else null.
 * `mayHold` must answer from the file's path and text alone.
 */
export function textToScan(ctx: ResolutionContext, file: string, scan: number, mayHold: (text: string) => boolean): string | null {
  if (ctx.scans?.has(file, scan)) return null;
  const text = ctx.readFile(file);
  if (!text) return null;
  if (mayHold(text)) return text;
  ctx.scans?.note(file, scan, text);
  return null;
}
