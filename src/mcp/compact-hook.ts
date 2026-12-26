/**
 * What `nervura grep-hook session` adds after a compaction: the functions the
 * session had open before it, with where they are now. Without it an agent
 * searches again for code it has already found. All of it comes from the
 * session's own record and the index; nothing is stored.
 */
import * as path from 'path';
import type CodeGraph from '../index';
import type { Node } from '../types';
import { escapesRoot, plainName, plainPath } from '../utils';
import { CALLABLE_KINDS } from './explore-one-symbol';
import { readSourceFile, shortName } from './explore-outline';
import { isConfigNode } from './explore-targets';
import { commandsOf, foldersOf, isRecord } from './grep-hook';

const MAX_LIST_CHARS = 1500;
const HEADER = 'Nervura index: functions this session opened before the compaction, the latest first, with their lines as they are now.';
/** An agent that opened a file from end to end was not after each function in it. */
const MAX_PER_READ = 6;
const EXPLORE_HEADING = /^\S+ — (.+?):(\d+)-(\d+)(?=\s|$)/gm;

interface Opened {
  file: string;
  from: number;
  to: number;
}

/** The lines a tool call opened, as far as the call itself says. */
function openedBy(name: unknown, input: Record<string, unknown>, cwd: string): Opened[] {
  if (name === 'Read' && typeof input.file_path === 'string') {
    const from = input.offset === undefined ? 1 : input.offset;
    if (typeof from !== 'number' || !Number.isFinite(from) || from < 1) return [];
    const limit = input.limit === undefined ? Infinity : input.limit;
    if (limit !== Infinity && (typeof limit !== 'number' || !Number.isFinite(limit) || limit <= 0)) return [];
    return [{ file: path.resolve(cwd, input.file_path), from, to: limit === Infinity ? Infinity : from + limit - 1 }];
  }
  if (name !== 'Bash' || typeof input.command !== 'string') return [];
  const folders = foldersOf(input.command, cwd);
  if (!folders || folders.length === 0) return [];
  return commandsOf(input.command).filter(([program]) => program === 'sed').flatMap((words) => {
    if (words.length < 2) return [];
    const file = words[words.length - 1]!;
    if (!file || file.startsWith('-')) return [];
    const ranges = words.slice(1, -1).flatMap((word) => [...word.matchAll(/(\d+),(\d+)p/g)]).flatMap(([, fromRaw, toRaw]) => {
      const from = Number(fromRaw);
      const to = Number(toRaw);
      return Number.isFinite(from) && Number.isFinite(to) && from >= 1 && to >= from ? [{ from, to }] : [];
    });
    return folders.flatMap((folder) => ranges.map(({ from, to }) => ({ file: path.resolve(folder, file), from, to })));
  });
}

/** Everything the session opened, oldest first: file reads, and the code explore answered with. */
function openedIn(record: string, root: string): Opened[] {
  return record.split('\n').flatMap((line) => {
    let entry: unknown;
    try { entry = JSON.parse(line); } catch { return []; }
    if (!isRecord(entry) || !isRecord(entry.message) || !Array.isArray(entry.message.content)) return [];
    const cwd = typeof entry.cwd === 'string' && path.isAbsolute(entry.cwd) ? entry.cwd : root;
    return entry.message.content.filter(isRecord).flatMap((part) => {
      if (part.type === 'tool_use' && isRecord(part.input)) return openedBy(part.name, part.input, cwd);
      if (part.type !== 'tool_result' || part.content == null) return [];
      const text = typeof part.content === 'string'
        ? part.content
        : Array.isArray(part.content)
          ? part.content.map((piece) => (isRecord(piece) && typeof piece.text === 'string' ? piece.text : '')).join('\n')
          : '';
      if (!text) return [];
      // The heading explore gives each definition: `Name — file:from-to`. The small helpers it adds at the end were not asked for.
      return [...text.split('\nCalled above:')[0]!.matchAll(EXPLORE_HEADING)].flatMap(([, file, fromRaw]) => {
        const from = Number(fromRaw);
        return file && Number.isFinite(from) && from >= 1
          ? [{ file: path.resolve(root, file), from, to: from }]
          : [];
      });
    });
  });
}

/** The functions the session had open, the latest first, or null. `record` is the UTF-8 tail of its transcript. */
export function openedBefore(cg: CodeGraph, root: string, record: string): string | null {
  const found = new Map<string, Node>();
  const inFile = new Map<string, Node[]>();
  const functionsOf = (file: string): Node[] => {
    if (!inFile.has(file)) {
      inFile.set(file, readSourceFile(cg, root, file).state === 'current'
        ? cg.getNodesInFile(file)
          .filter((node) => CALLABLE_KINDS.has(node.kind) && !isConfigNode(node))
          .sort((a, b) => a.startLine - b.startLine)
        : []);
    }
    return inFile.get(file)!;
  };
  for (const { file, from, to } of openedIn(record, root).reverse()) {
    const rel = path.relative(root, file);
    if (!rel || escapesRoot(rel)) continue;
    const functions = functionsOf(rel.split(path.sep).join('/'));
    const begun = functions.filter((node) => node.startLine >= from && node.startLine <= to);
    // A read from inside a function to its end, or a part of one.
    const around = functions.filter((node) => node.startLine < from && node.endLine >= from).slice(-1);
    for (const node of [...around, ...begun].slice(0, MAX_PER_READ)) {
      if (!found.has(node.id)) found.set(node.id, node);
    }
  }
  const files = new Map<string, string[]>();
  let room = MAX_LIST_CHARS - HEADER.length;
  for (const node of found.values()) {
    const place = `${plainName(shortName(node))} ${node.startLine}-${node.endLine}`;
    room -= place.length + 2 + (files.has(node.filePath) ? 0 : plainPath(node.filePath).length + 5);
    if (room < 0) break;
    files.set(node.filePath, [...(files.get(node.filePath) ?? []), place]);
  }
  if (files.size === 0) return null;
  return [
    HEADER,
    ...[...files].map(([file, places]) => `- ${plainPath(file)}: ${places.join(', ')}`),
  ].join('\n');
}
