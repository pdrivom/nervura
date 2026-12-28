/**
 * `nervura grep-hook`: a PostToolUse hook for Claude Code and Codex. After an
 * agent's grep for a name, or a few, it adds a short note saying which function each
 * call stands in, so the agent does not open the files to find out.
 *
 * It also delivers the notes people and agents wrote (./note-hook): after a
 * search, after a file read, and, as a SessionStart hook, when a session starts.
 *
 * It only ever adds text. Whatever goes wrong (no index, a rebuild, a locked
 * database, input it does not know, its own time limit) ends in silence.
 *
 * The repository is untrusted, so the note holds names, paths and line numbers
 * and never a line of a file, and nothing in it can start a line of its own.
 * A note someone wrote is quoted, on one line.
 */
import * as fs from 'fs';
import * as path from 'path';
import { Worker, isMainThread, parentPort, workerData } from 'worker_threads';
import type CodeGraph from '../index';
import { findNearestCodeGraphRoot, isAgentMessage, isCrossSessionMessage, isPrivateFolder, isTaskNotification } from '../directory';
import type { Language, Node } from '../types';
import { plainName, plainPath } from '../utils';
import type { Site } from './explore-callers';
import type { OutlineContext, SourceFile } from './explore-outline';

/** Longest note about one name, and longest of all when the grep looked for several, in characters. */
const MAX_NOTE_CHARS = 1500;
const MAX_NOTES_CHARS = 2500;
/** With more names than this a grep is a survey, not a question about calls. */
const MAX_NAMES = 8;
/** The process gives up this long after it started. */
const TIME_LIMIT_MS = 800;
/** Where there are notes, and when a session starts: on a busy computer 800 ms lost one start in five, and a rule nobody was told is worse than a wait. */
const NOTES_TIME_LIMIT_MS = 3000;
/** A database locked for longer is not waited for: a wait inside SQLite cannot be interrupted. */
const LOCK_WAIT_MS = 100;
const MAX_INPUT_CHARS = 2_000_000;
const MAX_COMMAND_CHARS = 10_000;
/** What is read of a grep's output. */
export const MAX_OUTPUT_CHARS = 200_000;
const MAX_ROW_CHARS = 2_000;
/**
 * The resolver's score from which a call of a shared name is surely one definition's: its type, its import or its
 * own class says so. Below it the match rests on words (`form.save()` and a class named `ModelForm`).
 */
export const CERTAIN_AMONG_SEVERAL = 0.85;
const MAX_CLASS_METHODS = 25;
/** Calls that no printed line shows are listed up to here, and counted past it. */
const MAX_UNPRINTED = 40;
/** Places named in one closing sentence. */
const MAX_NAMED = 5;
/** How far below a call's first line its name can stand: `app⏎.cursor⏎.reset()`. */
const MAX_CALL_LINES = 10;

export interface Search {
  /** The names looked for. */
  names: string[];
  /** Folders a printed path may be relative to, likeliest first. */
  bases: string[];
  /** The files or folders searched, as written. */
  operands: string[];
  /** The pattern is written to find where the name is defined, so its calls are not asked for. */
  declares: boolean;
  output: string;
}

/* ---------------------------------------------------------------- the call */

/** Short options of grep and rg that take a value, and long ones that take it as the next word. */
const SHORT_WITH_VALUE = { grep: 'ABCmdDef', rg: 'ABCMmdefgtTjrE' };
const LONG_WITH_VALUE = /^--(regexp|file|include|exclude|exclude-dir|glob|iglob|type|type-not|max-count|max-depth|context|after-context|before-context)$/;

/** The words of each command in a shell line that is not fed by a pipe. Reads each character once. */
export function commandsOf(line: string): string[][] {
  const commands: string[][] = [];
  let words: string[] = [];
  let word: string | null = null;
  let quote = '';
  let redirects = false;
  let piped = false;
  const endWord = () => {
    if (word !== null && !redirects) words.push(word);
    if (word !== null) redirects = false;
    word = null;
  };
  const endCommand = (next: string) => {
    endWord();
    if (words.length > 0 && !piped) commands.push(words);
    words = [];
    redirects = false;
    piped = next === '|';
  };
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!;
    if (quote) {
      if (c === quote) quote = '';
      else if (c === '\\' && quote === '"' && /["\\$`]/.test(line[i + 1] ?? '')) word += line[++i]!;
      else word += c;
    } else if (c === '"' || c === "'") {
      quote = c;
      word ??= '';
    } else if (c === '\\') word = (word ?? '') + (line[++i] ?? '');
    else if (c === ' ' || c === '\t') endWord();
    else if (c === '>' || c === '<') {
      if (word !== null && !/^\d$/.test(word)) endWord();
      word = null;
      redirects = true;
    } else if (c === '&' && redirects) word = (word ?? '') + c;
    else if (/[;&|()\n]/.test(c)) {
      const doubled = line[i + 1] === c;
      if (doubled) i++;
      endCommand(doubled ? '' : c);
    } else word = (word ?? '') + c;
  }
  endCommand('');
  return quote ? [] : commands;
}

/** What an agent adds to see the line that opens each function: `^func \|save(`. */
const DECLARING = /^(?:export|default|async|function|func|fn|def|class|interface|const|public|private|static)$/;

/** `function save`, `^def save\b`, `class\s+Cart`. */
const declares = (pattern: string) => /^[\\^b\s(]*(?:(?:export|default|async)\s+)*(?:class|def|function|func|fn|const|interface)(?:\s|\\s|\\b)/.test(pattern);

/** The identifiers a search pattern looks for, however each is qualified or anchored. An alternative that is no name is passed over. */
export function namesInPattern(pattern: string): string[] {
  const names = pattern.split(/\\?\|/).map((part) => {
    const bare = part.replace(/\\s[*+?]?|\\[bB<>]|\\?[()^]|\$$/g, ' ').replace(/\\\./g, '.').trim()
      .replace(/^(?:async\s+)?(?:class|def|function|func|fn|const|interface)\s+/, '').replace(/^\.|\.$/g, '');
    return /^[\p{L}\p{N}_$]+(?:(?:\.|::|->)[\p{L}\p{N}_$]+)*$/u.test(bare) ? bare.split(/\.|::|->/).at(-1)! : '';
  });
  return [...new Set(names)].filter((name) => name.length >= 3 && name.length <= 200 && !/^\d/.test(name) && !DECLARING.test(name));
}

/** What a grep or rg command looks for and where, or null for any other command. */
function grepOf(words: readonly string[]): { program: string; pattern: string; operands: string[] } | null {
  let at = words.findIndex((word) => !/^\w+=/.test(word));
  if (at < 0) return null;
  const program = path.basename(words[at]!);
  if (program === 'git' && words[at + 1] === 'grep') at++;
  else if (!/^([ef]?grep|rg)$/.test(program)) return null;
  const withValue = program === 'rg' ? SHORT_WITH_VALUE.rg : SHORT_WITH_VALUE.grep;
  let pattern: string | null = null;
  const operands: string[] = [];
  for (let i = at + 1, options = true; i < words.length; i++) {
    const word = words[i]!;
    if (!options || !/^-./.test(word)) operands.push(word);
    else if (word === '--') options = false;
    else if (word.startsWith('--')) {
      const value = word.includes('=') ? word.slice(word.indexOf('=') + 1) : LONG_WITH_VALUE.test(word) ? words[++i] : '';
      if (/^--(file|invert-match)\b/.test(word)) return null;
      if (/^--regexp\b/.test(word)) pattern = value ?? null;
    } else {
      const letters = [...word.slice(1)];
      const taking = letters.findIndex((letter) => withValue.includes(letter));
      if ((taking < 0 ? letters : letters.slice(0, taking)).includes('v') || letters[taking] === 'f') return null;
      if (taking < 0) continue;
      const value = letters.slice(taking + 1).join('') || words[++i];
      if (letters[taking] === 'e') pattern = value ?? null;
    }
  }
  pattern ??= operands.shift() ?? null;
  return pattern === null ? null : { program: program === 'rg' || program === 'git' ? program : 'grep', pattern, operands };
}

export const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

export function outputOf(response: unknown): string | null {
  if (typeof response === 'string') return response;
  if (!isRecord(response)) return null;
  // Claude Code: Bash gives `stdout`; Grep gives `content`, or `filenames` alone.
  for (const field of [response.stdout, response.content]) if (typeof field === 'string' && field !== '') return field;
  return Array.isArray(response.filenames) ? response.filenames.filter((name) => typeof name === 'string').join('\n') : null;
}

/** `cd` and a plain path at the start of a command: the one folder change this follows. */
const OPENING_CD = /^\s*cd\s+(?:'([^']+)'|"([^"$`\\]+)"|([^\s'"$`\\;&|<>(){}[\]*?~#!-][^\s'"$`\\;&|<>(){}[\]*?~#!]*))\s*(&&|;|\n)/;
/** Anything else that may run a command in another folder, whose output then names files the hook cannot place. */
const OTHER_FOLDER = /(?:^|[^\w./-])(?:cd|pushd|popd|chdir|eval|git\s+(?:-c\s+\S+\s+|-\S+\s+){0,5}(?:-C|--git-dir|--work-tree))(?![\w./-])|(?:^|[^\w.-])(?:ba|z|da|k)?sh\s+-\w{0,9}c(?![\w./-])/;

/** The folders a command's paths may be relative to, likeliest first, or null when that cannot be told. */
export function foldersOf(command: string, cwd: string): string[] | null {
  if (command.length > MAX_COMMAND_CHARS) return null;
  const start = OPENING_CD.exec(command);
  if (OTHER_FOLDER.test(command.slice(start?.[0].length ?? 0))) return null;
  if (!start) return [cwd];
  // The host may give the folder from before the `cd` or from after it, which only an absolute path settles.
  const written = start[1] ?? start[2] ?? start[3]!;
  const folder = path.resolve(cwd, written);
  if (fs.existsSync(folder)) return path.isAbsolute(written) ? [folder] : [...new Set([folder, cwd])];
  return start[4] === '&&' ? [cwd] : null;
}

/**
 * The names a tool call searched for, or null when it did anything else.
 * `program` limits it to one search program: Claude Code runs one hook for each,
 * and all of them on a command it cannot split.
 */
export function searchIn(input: unknown, program?: string): Search | null {
  if (!isRecord(input) || !isRecord(input.tool_input) || typeof input.cwd !== 'string' || !path.isAbsolute(input.cwd)) return null;
  const output = outputOf(input.tool_response);
  if (!output?.trim()) return null;
  const { command, pattern, path: searched } = input.tool_input;
  if (input.tool_name === 'Grep' && typeof pattern === 'string' && pattern.length <= MAX_COMMAND_CHARS) {
    const names = namesInPattern(pattern);
    return names.length === 0 || names.length > MAX_NAMES ? null : { names, bases: [input.cwd], operands: typeof searched === 'string' ? [searched] : [], declares: declares(pattern), output };
  }
  if (input.tool_name !== 'Bash' || typeof command !== 'string') return null;
  const bases = foldersOf(command, input.cwd);
  if (!bases) return null;
  const found: Array<{ names: string[]; program: string; operands: string[]; declares: boolean }> = [];
  for (const words of commandsOf(command)) {
    const grep = grepOf(words);
    const names = grep ? namesInPattern(grep.pattern) : [];
    if (grep && names.length > 0) found.push({ names, program: grep.program, operands: grep.operands, declares: declares(grep.pattern) });
  }
  const [first] = found;
  const names = [...new Set(found.flatMap((grep) => grep.names))];
  if (!first || names.length > MAX_NAMES || (program && program !== first.program)) return null;
  return { names, bases, operands: found.flatMap((grep) => grep.operands), declares: found.every((grep) => grep.declares), output };
}

/* -------------------------------------------------------------- the output */

interface Printed {
  /** Lines of indexed files that are as the grep printed them, by `file:line`. */
  lines: Map<string, { filePath: string; line: number; text: string; isCall: boolean }>;
  /** Whether the output gives line numbers; `grep -l` does not. */
  numbered: boolean;
  /** Files changed since they were indexed that hold a printed call. */
  changed: Set<string>;
  /** Printed calls in files the index does not hold. */
  unindexed: number;
}

const at = (filePath: string, line: number) => `${filePath}:${line}`;
const pathInside = (root: string, full: string): string | null => {
  const relative = path.relative(root, full);
  return relative === '' || relative.startsWith('..') || path.isAbsolute(relative) ? null : relative.split(path.sep).join('/');
};

/** The printed lines that lie in files of the index, or null when none of them does: another project was searched. */
export function readOutput(search: Search, root: string, cg: CodeGraph, readFile: (filePath: string) => SourceFile, call: RegExp, isConfigNode: (node: Node) => boolean): Printed | null {
  const printed: Printed = { lines: new Map(), numbered: false, changed: new Set(), unindexed: 0 };
  const known = new Map<string, string | null | 'several'>();
  /** The indexed file a printed path means: null for none, 'several' when it exists below more than one folder. */
  const fileAt = (written: string): string | null | 'several' => {
    let file = known.get(written);
    if (file === undefined) {
      const full = [...new Set(search.bases.map((base) => path.resolve(base, written)))];
      const inside = full.length === 1 ? full : full.filter((place) => fs.existsSync(place) || cg.getFile(pathInside(root, place) ?? '') !== null);
      const one = inside.length === 1 ? pathInside(root, inside[0]!) : null;
      file = inside.length > 1 ? 'several' : one !== null && cg.getFile(one) !== null ? one : null;
      known.set(written, file);
    }
    return file;
  };
  const only = search.operands.length === 1 && fileAt(search.operands[0]!) !== null ? search.operands[0]! : null;
  let inProject = false;
  for (const row of search.output.slice(0, MAX_OUTPUT_CHARS).split('\n')) {
    if (row.length > MAX_ROW_CHARS) continue;
    const numbered = /^([^:]+):(\d{1,9}):([^]*)$/.exec(row);
    const alone = numbered || only === null ? null : /^(\d{1,9}):([^]*)$/.exec(row);
    const [written, number, text] = numbered ? [numbered[1]!, numbered[2]!, numbered[3]!] : alone ? [only!, alone[1]!, alone[2]!] : [row.split(':', 1)[0]!, '', ''];
    const file = written === '' ? null : fileAt(written);
    if (file !== null) inProject = true;
    if (number === '') continue;
    printed.numbered = true;
    const isCall = call.test(text);
    if (file === null) {
      if (isCall) printed.unindexed++;
      continue;
    }
    // Which of two files it shows cannot be told, and the list below would seem to answer it.
    if (file === 'several') return null;
    const line = Number(number);
    const read = readFile(file);
    if (read.state === 'current' && text.trim() !== '' && read.lines[line - 1]?.trim().startsWith(text.trim())) {
      printed.lines.set(at(file, line), { filePath: file, line, text, isCall });
    } else if (isCall && ['changed', 'missing'].includes(read.state) && !isConfigNode(cg.getFile(file)! as { language: Language } as Node)) {
      printed.changed.add(file);
    }
  }
  return inProject ? printed : null;
}

/* ---------------------------------------------------------------- the note */

/** Text of the repository as part of one line: no character in it can end the line or reorder it. */
export const clean = (text: string) => text.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, '?');
const some = (items: Iterable<string>) => {
  const all = [...items].map((item) => (item.length > 150 ? `${item.slice(0, 149)}…` : item));
  return `${all.slice(0, MAX_NAMED).join(', ')}${all.length > MAX_NAMED ? ` +${all.length - MAX_NAMED}` : ''}`;
};

/** Lines of the note that go together, and how many places they list. */
interface Block {
  lines: string[];
  places: number;
}

/** `blocks` after `head`, as far as they fit; what is left out is counted, except `extra`, which nobody asked for. */
function assemble(head: string, blocks: readonly Block[], closing: (string | false)[], limit: number, ifWhole = '', extra: readonly string[] = []): string | null {
  const text = (lines: readonly string[]) => lines.map((line) => `${clean(line)}\n`).join('');
  const end = text(closing.filter((line) => line !== false && line !== '') as string[]);
  let room = limit - head.length - end.length - Math.max(ifWhole.length, 60) - 2;
  let body = '';
  let leftOut = 0;
  let listed = 0;
  for (const { lines, places } of blocks) {
    const block = text(lines);
    if (leftOut > 0 || block.length > room) {
      leftOut += places;
      continue;
    }
    body += block;
    room -= block.length;
    listed += places;
  }
  if (listed === 0) return null;
  if (leftOut === 0 && text(extra).length <= room) body += text(extra);
  return `${head}\n${body}${end}${leftOut > 0 ? `Incomplete: ${leftOut} more places not listed, for size.` : ifWhole}`.trimEnd();
}

/* eslint-disable @typescript-eslint/no-require-imports -- loaded only once there is a search to answer */
function noteFor(cg: CodeGraph, root: string, search: Search, limit: number, listed: Map<string, string>): string | null {
  const { readSourceFile } = require('./explore-outline') as typeof import('./explore-outline');
  const files = new Map<string, SourceFile>();
  const readFile = (filePath: string) => files.get(filePath) ?? files.set(filePath, readSourceFile(cg, root, filePath)).get(filePath)!;
  let note = '';
  for (const name of search.names) {
    const more = noteOn(cg, root, search, name, readFile, Math.min(MAX_NOTE_CHARS, limit - note.length - 2), listed);
    if (more) note += `${note && '\n\n'}${more}`;
  }
  return note || null;
}

function noteOn(cg: CodeGraph, root: string, search: Search, name: string, readFile: (filePath: string) => SourceFile, limit: number, listed: Map<string, string>): string | null {
  const callers = require('./explore-callers') as typeof import('./explore-callers');
  const { groupBy, shortName } = require('./explore-outline') as typeof import('./explore-outline');
  const { isConfigNode } = require('./explore-targets') as typeof import('./explore-targets');
  const { CALLABLE_KINDS } = require('./explore-one-symbol') as typeof import('./explore-one-symbol');
  const { testCodeReading } = require('../graph/test-code') as typeof import('../graph/test-code');
  const { wholeNamePattern } = require('../graph/symbol-references') as typeof import('../graph/symbol-references');

  const isTest = testCodeReading(root);
  const definitions = cg.getNodesByName(name).filter((node) => !isConfigNode(node));
  const callable = definitions.filter((node) => CALLABLE_KINDS.has(node.kind) && !isTest(node));
  const classes = definitions.filter((node) => ['class', 'struct', 'interface', 'trait', 'protocol'].includes(node.kind) && !isTest(node));
  // Past what findCallers reads, a call of a definition left unread would pass for one the index lacks.
  if (callable.length > callers.MAX_DEFINITIONS || (callable.length === 0 && classes.length !== 1)) return null;

  const ctx: OutlineContext = { cg, maxChars: MAX_NOTE_CHARS, readFile, isTest };
  const named = wholeNamePattern(name);
  const call = new RegExp(`${named.source}\\s*(?:!|\\?\\.)?\\s*(?:<[^<>()]*>)?\\s*\\(`, 'u');
  const printed = readOutput(search, root, cg, readFile, call, isConfigNode);
  if (!printed) return null;

  const list = (...nodes: Array<Node | null>) => { for (const node of nodes) if (node) listed.set(node.id, node.name); };
  const plainNode = (node: Node): Node => ({ ...node, name: plainName(node.name), qualifiedName: plainName(shortName(node)) });
  const seen = new Set([...printed.changed, ...[...printed.lines.values()].map(({ filePath }) => filePath)]);
  const shownPath = (filePath: string) => (seen.has(filePath) ? filePath : plainPath(filePath));
  const stale = new Set(printed.changed);
  /** The calls of `called` that can be shown. An old line never is: a place in a file that changed is left out, and the file named. */
  const current = (called: Node, sites: readonly Site[]): Site[] => {
    const shared = cg.getNodesByName(called.name).length > 1;
    return sites.flatMap((site) => {
      if (readFile(site.filePath).state === 'current') return [shared && (site.confidence ?? 1) < CERTAIN_AMONG_SEVERAL ? { ...site, guess: true } : site];
      stale.add(site.filePath);
      return [];
    });
  };
  const changedLine = () => stale.size > 0 && `Changed since they were indexed, so calls in them are left out: ${some([...stale].map(shownPath))}.`;

  if (callable.length === 0) {
    const owner = classes[0]!;
    const methods = cg.getChildren(owner.id).filter((node) => node.kind === 'method' && !['constructor', '__init__'].includes(node.name));
    if (methods.length > MAX_CLASS_METHODS) return null;
    const blocks = methods.flatMap((method): Block[] => {
      const outside = current(method, callers.findCallers(ctx, [method]).sections[0]!.sites.filter((site) => site.filePath !== owner.filePath && !site.named));
      const places = [...groupBy(outside, (site) => site.filePath)]
        .map(([file, sites]) => `${shownPath(file)}:${[...new Set(sites.map((site) => `${site.guess ? '~' : ''}${site.line}`))].join(',')}`);
      if (places.length > 0) list(owner, method);
      return places.length > 0 ? [{ lines: [`${plainName(method.name)} ← ${places.join(' | ')}`], places: outside.length }] : [];
    });
    return assemble(`Nervura index: calls of the methods of \`${name}\` from other files (tests left out):`, blocks,
      [blocks.some(({ lines }) => /[:,]~/.test(lines[0]!)) && '~ = a guess.', changedLine()], limit);
  }

  const one = callable.length === 1;
  const { sections, loose, unread } = callers.findCallers(ctx, callable);
  // Calls it could not place and did not read would pass for calls it lacks.
  if (unread > 0) return null;
  /** Where a call's name is written, when that is below the line the call starts on. */
  const writtenAt = (site: Site): string => {
    const file = readFile(site.filePath);
    if (file.state !== 'current') return at(site.filePath, site.line);
    const below = file.lines.slice(site.line - 1, Math.min(site.line + MAX_CALL_LINES, site.owner?.endLine ?? Infinity)).findIndex((text) => named.test(text));
    return at(site.filePath, site.line + Math.max(0, below));
  };
  const defined = new Set(definitions.map((node) => at(node.filePath, node.startLine)));
  const isPrinted = (site: Site) => printed.lines.has(writtenAt(site)) && !defined.has(writtenAt(site));
  // Without line numbers there is no call to look up, so every caller of the one definition is listed.
  if (!printed.numbered && (callable.length > 1 || search.names.length > 1)) return null;
  const wanted = (site: Site) => !printed.numbered || isPrinted(site);
  const shown = sections.map(({ def, sites: all }) => ({ def, sites: current(def, all).filter(wanted) }))
    .filter((section) => section.sites.length > 0).sort((a, b) => b.sites.length - a.sites.length);
  const unplaced = loose.map(([site]) => site).filter((site) => readFile(site.filePath).state === 'current' && isPrinted(site));
  const sites = [...shown.flatMap((section) => section.sites), ...unplaced];

  // The silence rule. A note earns its place only by naming a function that the output does not show:
  // not when nothing calls the name, not when each call is at the top level or in a component named after
  // its file (the path says it), and not when the line that opens the function is itself printed.
  const tellsMore = (site: Site) => !site.named && (site.inner !== undefined || (site.owner !== null && site.owner.kind !== 'component'
    && !printed.lines.has(at(site.owner.filePath, site.owner.startLine))));
  // An agent that greps one folder takes what it prints for every call. The index knows the others.
  const unprinted = search.declares || !printed.numbered ? [] : sections
    .filter(({ def }) => one || shown.some((section) => section.def === def) || printed.lines.has(at(def.filePath, def.startLine)))
    .map(({ def, sites: all }) => ({ def, sites: current(def, all).filter((site) => !site.named && !(site.guess && !one) && !printed.lines.has(writtenAt(site))) }))
    .filter((section) => section.sites.length > 0);
  const elsewhere = new Set(unprinted.flatMap((section) => section.sites).map(writtenAt)).size;
  // A grep that shows only tests was about the tests.
  const onlyTests = [...printed.lines].every(([place, { filePath, line }]) => isTest({ id: place, filePath, startLine: line } as Node));
  if (!sites.some(tellsMore) && (elsewhere === 0 || onlyTests)) return null;

  // What the grep printed and the note does not list, told by the text alone: whether such a line is a comment
  // or a call the index missed is for the reader to see above, and never for this note to claim.
  const placed = new Set([...sites, ...sections.flatMap((section) => section.testSites)].map(writtenAt));
  const unlisted: string[] = [];
  let others = false;
  const calls = new RegExp(call.source, 'gu');
  for (const [place, { filePath, line, text, isCall }] of printed.lines) {
    // A line that defines the name can call it too: `save(n) { return super.save(n); }`.
    const defines = defined.has(place) && (text.match(calls)?.length ?? 0) < 2;
    if (placed.has(place) || defines || !named.test(text) || isTest({ id: place, filePath, startLine: line } as Node)) continue;
    if (isCall && !isConfigNode(cg.getFile(filePath)! as { language: Language } as Node)) unlisted.push(place);
    else others = true;
  }

  const perFile = (all: readonly Site[], indent: string): Block[] => [...groupBy(all, (site) => site.filePath).values()]
    .map((inFile) => ({ lines: [indent + callers.fileLines(inFile.map((site) => ({ ...site, filePath: shownPath(site.filePath), owner: site.owner && plainNode(site.owner) })))[0]!], places: inFile.length }));
  /** A heading goes with its first file, so that no place is read as a call of the definition above. */
  const under = (heading: string, [first, ...rest]: Block[]): Block[] => [{ lines: [heading, ...first!.lines], places: first!.places }, ...rest];
  const heading = (def: Node) => `${shortName(plainNode(def))} (${shownPath(def.filePath)}${readFile(def.filePath).state === 'current' ? `:${def.startLine}` : ''}) ←`;
  const blocks = shown.flatMap(({ def, sites: all }) => (one ? perFile(all, '') : under(heading(def), perFile(all, '  '))));
  if (unplaced.length > 0) blocks.push(...under(`The index cannot tell which \`${name}\` these call:`, perFile(unplaced, '  ')));
  const next = one ? callers.callersOfCallers(ctx, [...sites, ...unprinted.flatMap((section) => section.sites)]).map((level) => ({ ...level, sites: current(level.caller, level.sites) })) : [];
  const further = next.filter((level) => level.sites.length > 0).flatMap(({ caller, sites: all }) => under(`${shortName(plainNode(caller))} ←`, perFile(all, '  ')).flatMap(({ lines }) => lines));
  list(...shown.map(({ def }) => def), ...sites.map((site) => site.owner));
  if (elsewhere <= MAX_UNPRINTED) {
    list(...unprinted.flatMap(({ def, sites: all }) => [def, ...all.map((site) => site.owner)]));
    blocks.push(...unprinted.flatMap(({ def, sites: all }) => under(one ? 'Other calls in the index:' : `Other calls in the index, ${heading(def)}`, perFile(all, '  '))));
  }
  return assemble(`Nervura index: the function each call of \`${name}\` stands in, as function:line (tests left out).`, blocks, [
    [...sites, ...unprinted.flatMap((section) => section.sites), ...next.flatMap((level) => level.sites)].some((site) => site.guess) && '~ = the call may be of another definition; the function it stands in is certain.',
    sites.some((site) => site.named) && '* = named there, not called.',
    unlisted.length > 0 && `Printed above, and not listed here: ${some(unlisted)}.`,
    others && 'Other lines printed above hold the name and are not listed.',
    printed.unindexed > 0 && `Calls printed above in files that are not indexed: ${printed.unindexed}.`,
    elsewhere > MAX_UNPRINTED && `Other calls of ${one ? 'it' : 'these'} in the index: ${elsewhere}.`,
    changedLine(),
  ], limit, stale.size > 0 ? '' : 'These files have not changed since they were indexed.',
  further.length > 0 ? ['Who calls those:', ...further, callers.unplacedLine(next.map((level) => ({ ...level, caller: plainNode(level.caller) })))].filter(Boolean) : []);
}

/* ------------------------------------------------------------- the process */

// Above the thread's entry, which runs while this file is still loading.
/** The tools that change a file: Claude Code's, and Codex's. */
const EDITS = new Set(['Edit', 'Write', 'apply_patch']);

/** A message the user typed, not one a program sent in their place. */
const isFromUser = (prompt: unknown): boolean => typeof prompt === 'string' && !isTaskNotification(prompt) && !isAgentMessage(prompt) && !isCrossSessionMessage(prompt);

if (!isMainThread && isRecord(workerData) && workerData.grepHook) {
  const { raw, program, command } = workerData.grepHook as { raw: string; program?: string; command?: string };
  const input = JSON.parse(raw) as unknown;
  void answer(input, program, command).then(async (result) => {
    parentPort!.postMessage(result);
    // After the session has its notes: the turns an earlier stop could not import.
    if (!isRecord(input) || input.hook_event_name !== 'SessionStart' || typeof input.cwd !== 'string' || !path.isAbsolute(input.cwd)) return;
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    await (require('../agent-history') as typeof import('../agent-history')).refreshPending(input.cwd);
  }).catch(() => { /* silent by contract */ }).finally(() => parentPort!.close());
}

/** What the hook says, as the hosts' output, or null. */
async function answer(input: unknown, program?: string, command?: string): Promise<object | null> {
  if (!isRecord(input)) return null;
  if (input.hook_event_name === 'Stop' || program === 'stop') {
    if (process.env.NERVURA_NO_CAPTURE === '1') return null;
    try {
      if (typeof input.cwd === 'string' && path.isAbsolute(input.cwd)) {
        const agent = command === 'codex' || input.turn_id ? 'codex' : 'claude';
        (require('../sessions') as typeof import('../sessions')).recordSession(input.cwd, input, agent);
        if (isPrivateFolder('history')) {
          await (require('../agent-history') as typeof import('../agent-history')).refreshStoppedTranscript(
            input.cwd, agent, input.transcript_path, input.last_assistant_message,
          );
        }
      }
    } catch { /* silent by contract */ }
    return null;
  }
  const isStart = input.hook_event_name === 'SessionStart';
  const isPrompt = input.hook_event_name === 'UserPromptSubmit' || program === 'prompt';
  const event = isStart ? 'SessionStart' : isPrompt ? 'UserPromptSubmit' : 'PostToolUse';
  const text = isStart ? answerStart(input, command) : isPrompt ? await answerPrompt(input) : EDITS.has(String(input.tool_name)) ? await answerEdit(input) : answerCall(input, program);
  return text === null ? null : { hookSpecificOutput: { hookEventName: event, additionalContext: text } };
}

function answerStart(input: Record<string, unknown>, command?: string): string | null {
  if (typeof input.cwd !== 'string' || !path.isAbsolute(input.cwd)) return null;
  const { notesForSession, transcriptTail } = require('./note-hook') as typeof import('./note-hook');
  const notes = notesForSession(input.cwd, command);
  if (input.source !== 'compact') return notes;
  let opened: string | null = null;
  try {
    const record = transcriptTail(input);
    if (record) {
      opened = withIndex(findNearestCodeGraphRoot(input.cwd), (cg, root) =>
        (require('./compact-hook') as typeof import('./compact-hook')).openedBefore(cg, root, record));
    }
  } catch { /* the notes stand without it */ }
  return [opened, notes].filter(Boolean).join('\n\n') || null;
}

/** What `use` makes of the project's index, or null when there is none to read. */
function withIndex(root: string | null, use: (cg: CodeGraph, root: string) => string | null): string | null {
  const { isRebuildInProgress } = require('./writer-lock') as typeof import('./writer-lock');
  if (!root || isRebuildInProgress(root)) return null;
  const { CodeGraph } = require('../index') as typeof import('../index');
  const cg = CodeGraph.openSync(root, { readOnly: true, busyTimeoutMs: LOCK_WAIT_MS });
  try { return use(cg, root); } finally { cg.close(); }
}

async function answerPrompt(input: Record<string, unknown>): Promise<string | null> {
  if (typeof input.cwd !== 'string' || !path.isAbsolute(input.cwd)) return null;
  const notes = (require('./note-hook') as typeof import('./note-hook')).notesForPrompt(input.cwd, input, withIndex);
  let left: string | null = null;
  try {
    if (process.env.NERVURA_NO_IMPACT !== '1' && isPrivateFolder('edits') && isFromUser(input.prompt)) {
      const impact = require('./impact-hook') as typeof import('./impact-hook');
      if (await impact.editsToRecall(input)) left = withIndex(findNearestCodeGraphRoot(input.cwd), (cg, root) => impact.impactReminder(cg, root, input));
    }
  } catch { /* the notes stand without it */ }
  return [left, notes].filter(Boolean).join('\n\n') || null;
}

async function answerEdit(input: Record<string, unknown>): Promise<string | null> {
  if (process.env.NERVURA_NO_IMPACT === '1') return null;
  const impact = require('./impact-hook') as typeof import('./impact-hook');
  const edits = await impact.editToCheck(input);
  const root = edits?.map(({ file }) => findNearestCodeGraphRoot(path.dirname(file))).find((found) => found !== null);
  return root ? withIndex(root, (cg) => impact.impactOfEdit(cg, root, input, edits!)) : null;
}

function answerCall(input: Record<string, unknown>, program?: string): string | null {
  const search = searchIn(input, program);
  const hook = require('./note-hook') as typeof import('./note-hook');
  const notes = isPrivateFolder('notes') ? hook : null;
  const impact = process.env.NERVURA_NO_IMPACT === '1' ? null : require('./impact-hook') as typeof import('./impact-hook');
  const read = notes || impact ? hook.readIn(input, program) : null;
  const root = (search?.bases ?? read?.files.map((file) => path.dirname(file)) ?? []).map(findNearestCodeGraphRoot).find((found) => found !== null);
  if (!root || (!search && !impact && (require('../notes') as typeof import('../notes')).storedNotes(root).length === 0)) return null;
  return withIndex(root, (cg) => {
    const limit = (search?.names.length ?? 0) > 1 ? MAX_NOTES_CHARS : MAX_NOTE_CHARS;
    const listed = new Map<string, string>();
    const calls = search && noteFor(cg, root, search, limit, listed);
    let written: string | null = null;
    try {
      written = notes && notes.notesOnCall(cg, root, input, search, listed, read);
    } catch { /* what the index says stands without them */ }
    let affects: string | null = null;
    try {
      affects = impact && read && impact.impactOfRead(cg, root, input, read);
    } catch { /* the rest stands without it */ }
    const room = limit - (written?.length ?? 0) - 2;
    const rest = !written || !calls || calls.length <= room ? calls : noteFor(cg, root, search!, room, listed);
    return [written, rest, affects].filter(Boolean).join('\n\n') || null;
  });
}
/* eslint-enable @typescript-eslint/no-require-imports */

/** Everything on stdin, or null past the limit, which leaves the host's write unbroken all the same. */
function readStdin(): Promise<string | null> {
  return new Promise((resolve) => {
    let data: string | null = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk: string) => { data = data === null || data.length + chunk.length > MAX_INPUT_CHARS ? null : data + chunk; });
    process.stdin.on('end', () => resolve(data));
    process.stdin.on('error', () => resolve(null));
  });
}

/** Run the hook, for one `program` when the host runs it once for each; `command` is how the agent starts Nervura. A note on stdout as the hosts' JSON, or nothing. Never fails, and ends the process. */
export async function runGrepHook(program?: string, command?: string): Promise<void> {
  // Killed, not ended: an exit waits for the thread, which can be stuck reading a file.
  const limit = program === 'session' || program === 'prompt' || program === 'stop' || program === 'edit' || isPrivateFolder('notes') ? NOTES_TIME_LIMIT_MS : TIME_LIMIT_MS;
  setTimeout(() => process.kill(process.pid, 'SIGKILL'), Math.max(1, limit - process.uptime() * 1000));
  try {
    const answered = process.env.CODEGRAPH_NO_GREP_HOOK === '1' || process.stdin.isTTY ? null : await answerInTime(program, command);
    if (answered?.note) await new Promise((resolve) => process.stdout.write(JSON.stringify(answered.note), resolve));
    if (program === 'session') await answered?.ended;
  } catch { /* silent by contract */ }
  process.exit(0);
}

/** On a thread of its own, so that the time limit holds whatever the search runs into. */
async function answerInTime(program?: string, command?: string): Promise<{ note: object | null; ended: Promise<unknown> } | null> {
  const raw = await readStdin();
  if (raw === null) return null;
  const worker = new Worker(__filename, { workerData: { grepHook: { raw, program, command } }, stderr: true });
  const ended = new Promise<void>((resolve) => {
    worker.on('error', () => resolve());
    worker.on('exit', () => resolve());
  });
  const note = await Promise.race([new Promise<object | null>((resolve) => worker.on('message', resolve)), ended.then(() => null)]);
  return { note, ended };
}
