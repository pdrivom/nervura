import { expect, it } from 'vitest';
import { once } from 'node:events';
import * as path from 'node:path';
import { Worker } from 'node:worker_threads';

it.each(['vue', 'svelte', 'astro'])('retries the first %s script without the native parser', async language => {
  const worker = new Worker(path.resolve(__dirname, '../dist/extraction/parse-worker.js'), {
    env: { ...process.env, CODEGRAPH_KERNEL: '0' },
  });
  try {
    worker.postMessage({ type: 'load-grammars', languages: [language, 'typescript', 'javascript'] });
    await once(worker, 'message');
    const fn = 'export function hello() { return 1 }';
    const content = language === 'astro' ? `---\n${fn}\n---\n<div/>` : `<script lang="ts">${fn}</script>`;
    worker.postMessage({ type: 'parse', id: 1, filePath: `example.${language}`, content, language });
    const [{ result }] = await once(worker, 'message');
    expect(result.errors).toEqual([]);
    expect(result.nodes).toContainEqual(expect.objectContaining({ name: 'hello' }));
  } finally {
    await worker.terminate();
  }
});
