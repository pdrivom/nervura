/**
 * Keeps V8's compiled code between runs (Node 22.1 and later), so a process and
 * each of its worker threads load their modules without recompiling them.
 * Import this first: the cache covers only what is compiled after it is on. The
 * cache is best-effort, and a folder it can't write costs nothing.
 */
import * as fs from 'fs';
import { makePrivateFolder, nervuraHome } from './directory';

try {
  // In Nervura's own folder, so that uninstalling takes it too, and only once
  // there is one: `nervura uninstall`, or `--help` after it, leaves nothing.
  // The grep hook writes nothing at all.
  if (fs.existsSync(nervuraHome()) && !['uninstall', 'grep-hook'].includes(process.argv[2]!)) {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    (require('node:module') as { enableCompileCache?: (dir: string) => void }).enableCompileCache?.(makePrivateFolder('compile-cache'));
  }
} catch { /* cache is best-effort */ }
