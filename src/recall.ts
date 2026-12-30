import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const WIDTH = 384;
const STRIDE = WIDTH / 4;
let vocabulary: Map<string, number> | undefined;
let data: Buffer;

// The static table is loaded only for multi-word recall. No runtime model or downloads.
function vector(word: string): Float32Array | undefined {
  if (!vocabulary) {
    vocabulary = new Map();
    try {
      const file = readFileSync(join(__dirname, 'recall.bin'));
      const end = file.indexOf(0);
      if (end < 1) return;
      const words = file.toString('ascii', 0, end).split('\n');
      data = file.subarray(end + 1);
      if (data.length !== words.length * STRIDE) return;
      words.forEach((key, index) => vocabulary!.set(key, index * STRIDE));
    } catch { return; } // A partial install still has literal recall.
  }
  const offset = vocabulary.get(word);
  if (offset === undefined) return;
  const result = new Float32Array(WIDTH);
  let norm = 0;
  for (let i = 0; i < WIDTH; i++) {
    const code = (data[offset + (i >> 2)]! >> (2 * (i & 3))) & 3;
    result[i] = code - 1.5;
    norm += (code - 1.5) ** 2;
  }
  norm = Math.sqrt(norm);
  for (let i = 0; i < WIDTH; i++) result[i] = result[i]! / norm;
  return result;
}

export function termSimilarity() {
  const cache = new Map<string, Float32Array | undefined>();
  const lookup = (word: string) => {
    if (!cache.has(word)) cache.set(word, vector(word));
    return cache.get(word);
  };
  return (a: string, b: string) => {
    const x = lookup(a);
    const y = lookup(b);
    if (!x || !y) return 0;
    let score = 0;
    for (let i = 0; i < WIDTH; i++) score += x[i]! * y[i]!;
    return score;
  };
}
