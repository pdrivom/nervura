/**
 * Keeps V8's compiled code between runs (Node 22.1 and later), so a process and
 * each of its worker threads load their modules without recompiling them.
 * Import this first: the cache covers only what is compiled after it is on. The
 * cache is best-effort, and a folder it can't write costs nothing.
 */
import * as fs from 'fs';
import { makePrivateFolder, nervuraHome } from './directory';

export function enableWorkerCache(): void {
  try {
    // In Nervura's own folder, so that uninstalling takes it too, and only once
    // there is one: `nervura uninstall`, or `--help` after it, leaves nothing.
    // The grep hook writes nothing at all.
    const home = nervuraHome();
    if (fs.existsSync(home) && !['uninstall', 'grep-hook'].includes(process.argv[2]!)) {
      const dir = makePrivateFolder('compile-cache');
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      (require('node:module') as { enableCompileCache?: (dir: string) => void }).enableCompileCache?.(dir);
      // Alone in there: an uninstall took the folder after the check above, and
      // this brought it back. Node does not make it again when it exits.
      if (fs.readdirSync(home).join() === 'compile-cache') {
        fs.rmSync(dir, { recursive: true, force: true });
        fs.rmdirSync(home); // fails, as it should, once something else is in it
      }
    }
  } catch { /* cache is best-effort */ }
}

export function flushWorkerCache(): void {
  try {
    (require('node:module') as { flushCompileCache?: () => void }).flushCompileCache?.();
  } catch { /* Optional on older Node versions. */ }
}
