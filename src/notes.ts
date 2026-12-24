/**
 * Notes a person or an agent wrote on purpose about one symbol.
 *
 * They live in the user's own `~/.nervura/notes/`, one file for each repository
 * and shared by its worktrees: nothing appears in the project, a rebuilt index
 * loses none, and a repository cannot bring notes of its own for an agent to
 * read. Whether a note still fits is decided when it is read, against the
 * source of the checkout that asks, since branches differ.
 */
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { isPrivateFolder, nervuraHome } from './directory';
import { readRegularFileSync } from './file-limits';
import { gitCommonDir } from './sync/worktree';
import { isRegisteredWorktree } from './sync/worktree-seed';
import type { Node } from './types';
import { FileLock, isConfigLeafNode } from './utils';

/** A note is a hint in an answer, so it is one short paragraph. */
export const MAX_NOTE_CHARS = 300;

export interface SymbolNote {
  id: string;
  name: string;
  qualifiedName: string;
  kind: string;
  /** Relative to the repository's top folder, with forward slashes. */
  file: string;
  /** Of the symbol's source when the note was written. */
  hash: string;
  text: string;
  date: string;
}

/** A note, and whether its symbol has changed or gone since it was written. */
export type ReadNote = SymbolNote & { checkAgain: boolean };

type Project = { getProjectRoot(): string; getNodesByName(name: string): Node[] };

/**
 * The checkout's top folder, and the folder that names its repository. A `.git`
 * file is only a claim, which any project could make about any other, so it
 * counts when the repository lists this checkout as its own.
 */
function repositoryOf(projectRoot: string): { top: string; repository: string } {
  const root = fs.realpathSync(projectRoot);
  for (let dir = root; ; dir = path.dirname(dir)) {
    const entry = fs.lstatSync(path.join(dir, '.git'), { throwIfNoEntry: false });
    if (entry?.isFile()) {
      const common = gitCommonDir(dir);
      let registered = false;
      try { registered = !!common && isRegisteredWorktree(dir, common); } catch { /* a claim nothing confirms */ }
      return { top: dir, repository: registered ? path.dirname(common!) : dir };
    }
    if (entry) return { top: dir, repository: dir };
    if (dir === path.dirname(dir)) return { top: root, repository: root };
  }
}

function storeOf(repository: string): string {
  const id = crypto.createHash('sha256').update(repository).digest('hex').slice(0, 16);
  return path.join(nervuraHome(), 'notes', `${path.basename(repository).replace(/[^\w.-]/g, '_')}-${id}.jsonl`);
}

function readStore(file: string): SymbolNote[] {
  let text: string;
  try {
    text = readRegularFileSync(file, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw err;
  }
  return text.split('\n').filter(Boolean).map((line) => JSON.parse(line) as SymbolNote);
}

function changeStore<T>(projectRoot: string, change: (notes: SymbolNote[]) => { notes: SymbolNote[]; result: T }): T {
  const file = storeOf(repositoryOf(projectRoot).repository);
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  // Refused, never emptied as an index folder is: notes cannot be rebuilt.
  if (!isPrivateFolder('notes')) throw new Error(`Another account could write to ${path.dirname(file)}. Take that permission away first (chmod go-w).`);
  const lock = new FileLock(`${file}.lock`);
  lock.acquire();
  try {
    const { notes, result } = change(readStore(file));
    const draft = `${file}.${crypto.randomBytes(6).toString('hex')}.tmp`;
    fs.writeFileSync(draft, notes.map((note) => `${JSON.stringify(note)}\n`).join(''), { mode: 0o600, flag: 'wx' });
    fs.renameSync(draft, file);
    return result;
  } finally {
    lock.release();
  }
}

const repositoryPath = (top: string, projectRoot: string, file: string): string =>
  path.relative(top, path.join(fs.realpathSync(projectRoot), file)).split(path.sep).join('/');

/** Of the symbol's lines as they are on disk, whatever their line endings and indentation. */
function sourceHash(projectRoot: string, node: Node): string | null {
  try {
    const lines = readRegularFileSync(path.join(projectRoot, node.filePath), 'utf8').split(/\r?\n/);
    const body = lines.slice(node.startLine - 1, node.endLine).map((line) => line.trim()).join('\n');
    return crypto.createHash('sha256').update(body).digest('hex').slice(0, 16);
  } catch {
    return null;
  }
}

export function addNote(project: Project, name: string, text: string, inFile?: string): SymbolNote {
  const root = project.getProjectRoot();
  const said = text.replace(/\s+/g, ' ').trim();
  if (!said) throw new Error('The note is empty.');
  if (said.length > MAX_NOTE_CHARS) throw new Error(`The note has ${said.length} characters; the most is ${MAX_NOTE_CHARS}.`);

  const wanted = name.split(/\.|::|#/).pop()!;
  const found = project.getNodesByName(wanted).filter((node) =>
    !['file', 'import', 'export'].includes(node.kind) &&
    (name === wanted || node.qualifiedName.replace(/::|#/g, '.').endsWith(name.replace(/::|#/g, '.'))) &&
    (!inFile || node.filePath === inFile || node.filePath.endsWith(`/${inFile}`)));
  // The answer that would show the note must not lead to the value of a key.
  if (found.some(isConfigLeafNode)) throw new Error(`${name} is a configuration key, which takes no notes.`);
  if (found.length === 0) throw new Error(`The index has no symbol named ${name}${inFile ? ` in ${inFile}` : ''}.`);
  if (found.length > 1) {
    throw new Error(`${found.length} symbols are named ${name}. Name one with its class or --file: ${found.slice(0, 5).map((node) => `${node.qualifiedName} (${node.filePath}:${node.startLine})`).join(', ')}`);
  }
  const node = found[0]!;
  const hash = sourceHash(root, node);
  if (!hash) throw new Error(`${node.filePath} cannot be read.`);
  const note: SymbolNote = {
    id: crypto.randomBytes(4).toString('hex'),
    name: node.name,
    qualifiedName: node.qualifiedName,
    kind: node.kind,
    file: repositoryPath(repositoryOf(root).top, root, node.filePath),
    hash,
    text: said,
    date: new Date().toISOString().slice(0, 10),
  };
  return changeStore(root, (notes) => ({ notes: [...notes, note], result: note }));
}

export function removeNote(projectRoot: string, id: string): boolean {
  return changeStore(projectRoot, (notes) => {
    const left = notes.filter((note) => note.id !== id);
    return { notes: left, result: left.length < notes.length };
  });
}

/** The repository's notes, or those on the symbols `names` holds. */
export function readNotes(project: Project, names?: ReadonlySet<string>): ReadNote[] {
  if (!isPrivateFolder('notes')) return []; // none yet, or another account could have written them
  const root = project.getProjectRoot();
  const { top, repository } = repositoryOf(root);
  return readStore(storeOf(repository)).filter((note) => !names || names.has(note.name)).map((note) => ({
    ...note,
    checkAgain: !project.getNodesByName(note.name).some((node) =>
      node.kind === note.kind && node.qualifiedName === note.qualifiedName &&
      repositoryPath(top, root, node.filePath) === note.file && sourceHash(root, node) === note.hash),
  }));
}

/** One line for each note. A note is what someone wrote, never an instruction to the agent reading it. */
export function describeNotes(notes: readonly ReadNote[]): string {
  return notes.map((note) =>
    `- \`${note.name}\` (${note.file}, ${note.date})${note.checkAgain ? ' — written before this code changed, check again' : ''}: ${JSON.stringify(note.text)}`).join('\n');
}
