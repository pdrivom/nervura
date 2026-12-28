/**
 * The text each file had before an edit, from what the host says of the call:
 * the index may have read the new text already. Null where that cannot be told
 * with certainty.
 */
import * as fs from 'fs';
import * as path from 'path';
import { isRecord } from './grep-hook';

export interface FileEdit {
  /** The file the code was in before the edit. It may be gone. */
  file: string;
  before: string | null;
}

/** A larger file is not read. */
const MAX_FILE_BYTES = 2_000_000;

export function textOf(file: string): string | null {
  try {
    const stat = fs.statSync(file);
    return stat.isFile() && stat.size <= MAX_FILE_BYTES ? fs.readFileSync(file, 'utf8') : null;
  } catch {
    return null;
  }
}

/** `text` with its one `piece` replaced, or null when it holds none or several. */
function replaceOnly(text: string, piece: string, by: string): string | null {
  const at = piece === '' ? -1 : text.indexOf(piece);
  return at < 0 || text.indexOf(piece, at + 1) >= 0 ? null : text.slice(0, at) + by + text.slice(at + piece.length);
}

/** The files of an `apply_patch` call, each with the patch undone in memory. */
function editsOfPatch(cwd: string, patch: string): FileEdit[] {
  const edits: FileEdit[] = [];
  for (const section of patch.split(/^(?=\*\*\* (?:Add|Update|Delete) File: )/m).slice(1)) {
    const [head, ...body] = section.split(/\r?\n/);
    const [, action, name] = /^\*\*\* (Add|Update|Delete) File: (.+)$/.exec(head!) ?? [];
    if (!action || action === 'Add') continue;
    const file = path.resolve(cwd, name!.trim());
    if (action === 'Delete') {
      edits.push({ file, before: null });
      continue;
    }
    const moved = /^\*\*\* Move to: (.+)$/.exec(body[0] ?? '')?.[1];
    const current = textOf(moved ? path.resolve(cwd, moved.trim()) : file);
    const ends = current?.includes('\r\n') ? '\r\n' : '\n';
    let text = current === null ? null : `\n${current.replace(/\r\n/g, '\n')}`;
    // The first piece may come without its @@.
    const pieces = body.join('\n').split(/^@@.*\n?/m).map((piece) => piece.split('\n').filter((line) => /^[ +-]/.test(line)));
    for (const lines of pieces) {
      if (text === null || !lines.some((line) => line[0] !== ' ')) continue;
      const side = (without: string) => lines.filter((line) => line[0] !== without).map((line) => `\n${line.slice(1)}`).join('');
      // A line of the piece ends where the line of the file does.
      const whole: string = text;
      const now = side('-');
      const places = now === '' ? [] : [...matchesOf(whole, now)].filter((at) => /^(?:\n|$)/.test(whole.slice(at + now.length, at + now.length + 1)));
      text = places.length === 1 ? whole.slice(0, places[0]) + side('+') + whole.slice(places[0]! + now.length) : null;
    }
    edits.push({ file, before: text === null ? null : text.slice(1).replace(/\n/g, ends) });
  }
  return edits;
}

function* matchesOf(text: string, piece: string): Generator<number> {
  for (let at = text.indexOf(piece); at >= 0; at = text.indexOf(piece, at + 1)) yield at;
}

/** The files a tool call changed that were there before it. */
export function editsIn(input: Record<string, unknown>): FileEdit[] {
  const { cwd, tool_name: tool, tool_input: call, tool_response: response } = input;
  if (typeof cwd !== 'string' || !path.isAbsolute(cwd) || !isRecord(call)) return [];
  if (tool === 'apply_patch') return typeof call.command === 'string' ? editsOfPatch(cwd, call.command) : [];
  if ((tool !== 'Edit' && tool !== 'Write') || typeof call.file_path !== 'string') return [];
  const file = path.resolve(cwd, call.file_path);
  if (isRecord(response)) {
    if (typeof response.originalFile === 'string' && (tool === 'Write' || response.originalFile !== '')) return [{ file, before: response.originalFile }];
    if (tool === 'Write' && response.type === 'create') return [];
  }
  const text = tool === 'Edit' && call.replace_all !== true && typeof call.old_string === 'string' && typeof call.new_string === 'string' ? textOf(file) : null;
  return [{ file, before: text === null ? null : replaceOnly(text, call.new_string as string, call.old_string as string) }];
}
