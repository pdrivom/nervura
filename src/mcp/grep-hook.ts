/**
 * `nervura grep-hook`: a PostToolUse hook for Claude Code and Codex. After an
 * agent's grep for a name, or a few, it adds a short note saying which function each
 * call stands in, so the agent does not open the files to find out.
 *
 * It only ever adds text. Whatever goes wrong (no index, a rebuild, a locked
 * database, input it does not know, its own time limit) ends in silence.
 *
 * The repository is untrusted, so the note holds names, paths and line numbers
 * and never a line of a file, and nothing in it can start a line of its own.
 */
import * as path from 'path';
import { Worker, isMainThread, parentPort, workerData } from 'worker_threads';
import type CodeGraph from '../index';
import { findNearestCodeGraphRoot } from '../directory';
import { templateLiteralTextAt, blankStringContents, stripCommentsForRegex } from '../resolution/strip-comments';
import type { Language, Node } from '../types';
import type { Site } from './explore-callers';
import type { OutlineContext, SourceFile } from './explore-outline';

/** Longest note about one name, and longest of all when the grep looked for several, in characters. */
const MAX_NOTE_CHARS = 1500;
const MAX_NOTES_CHARS = 2500;
/** With more names than this a grep is a survey, not a question about calls. */
const MAX_NAMES = 8;
/** The process gives up this long after it started. */
const TIME_LIMIT_MS = 800;
/** A database locked for longer is not waited for: a wait inside SQLite cannot be interrupted. */
const LOCK_WAIT_MS = 100;
const MAX_INPUT_CHARS = 2_000_000;
const MAX_COMMAND_CHARS = 10_000;
/** What is read of a grep's output. */
const MAX_OUTPUT_CHARS = 200_000;
const MAX_ROW_CHARS = 2_000;
/**
 * The resolver's score from which a call of a shared name is surely one definition's: its type, its import or its
 * own class says so. Below it the match rests on words (`form.save()` and a class named `ModelForm`).
 */
const CERTAIN_AMONG_SEVERAL = 0.85;
const MAX_CLASS_METHODS = 25;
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
  output: string;
}

/* ---------------------------------------------------------------- the call */

/** Short options of grep and rg that take a value, and long ones that take it as the next word. */
const SHORT_WITH_VALUE = { grep: 'ABCmdDef', rg: 'ABCMmdefgtTjrE' };
const LONG_WITH_VALUE = /^--(regexp|file|include|exclude|exclude-dir|glob|iglob|type|type-not|max-count|max-depth|context|after-context|before-context)$/;

/** The words of each command in a shell line that is not fed by a pipe. Reads each character once. */
function commandsOf(line: string): string[][] {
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

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

function outputOf(response: unknown): string | null {
  if (typeof response === 'string') return response;
  if (!isRecord(response)) return null;
  // Claude Code: Bash gives `stdout`; Grep gives `content`, or `filenames` alone.
  for (const field of [response.stdout, response.content]) if (typeof field === 'string' && field !== '') return field;
  return Array.isArray(response.filenames) ? response.filenames.filter((name) => typeof name === 'string').join('\n') : null;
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
    return names.length === 0 || names.length > MAX_NAMES ? null : { names, bases: [input.cwd], operands: typeof searched === 'string' ? [searched] : [], output };
  }
  if (input.tool_name !== 'Bash' || typeof command !== 'string' || command.length > MAX_COMMAND_CHARS) return null;
  let folder = input.cwd;
  const found: Array<{ names: string[]; program: string; folder: string; operands: string[] }> = [];
  for (const words of commandsOf(command)) {
    if (words[0] === 'cd' && words[1]) folder = path.resolve(folder, words[1]);
    const grep = grepOf(words);
    const names = grep ? namesInPattern(grep.pattern) : [];
    if (grep && names.length > 0) found.push({ names, program: grep.program, folder, operands: grep.operands });
  }
  const [first] = found;
  const names = [...new Set(found.flatMap((grep) => grep.names))];
  if (!first || names.length > MAX_NAMES || (program && program !== first.program)) return null;
  // The host may give the folder from before a `cd` or from after it.
  const bases = [...new Set([...found.map((grep) => grep.folder), input.cwd])];
  return { names, bases, operands: found.flatMap((grep) => grep.operands), output };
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
  /** Whether some of the output was not read, or is not what the file says. */
  partial: boolean;
}

const at = (filePath: string, line: number) => `${filePath}:${line}`;
const pathInside = (root: string, base: string, printed: string): string | null => {
  const relative = path.relative(root, path.resolve(base, printed));
  return relative === '' || relative.startsWith('..') || path.isAbsolute(relative) ? null : relative.split(path.sep).join('/');
};

/** The printed lines that lie in files of the index, or null when none of them does: another project was searched. */
function readOutput(search: Search, root: string, cg: CodeGraph, readFile: (filePath: string) => SourceFile, call: RegExp): Printed | null {
  const printed: Printed = { lines: new Map(), numbered: false, changed: new Set(), unindexed: 0, partial: search.output.length > MAX_OUTPUT_CHARS };
  const known = new Map<string, string[]>();
  /** The indexed files a printed path can mean. */
  const filesAt = (written: string): string[] => {
    let files = known.get(written);
    if (!files) {
      files = [...new Set(search.bases.map((base) => pathInside(root, base, written)))].filter((file) => file !== null && cg.getFile(file) !== null) as string[];
      known.set(written, files);
    }
    return files;
  };
  const only = search.operands.length === 1 && filesAt(search.operands[0]!).length > 0 ? search.operands[0]! : null;
  let inProject = false;
  for (const row of search.output.slice(0, MAX_OUTPUT_CHARS).split('\n')) {
    if (row.length > MAX_ROW_CHARS) {
      printed.partial = true;
      continue;
    }
    const numbered = /^([^:]+):(\d{1,9}):([^]*)$/.exec(row);
    const alone = numbered || only === null ? null : /^(\d{1,9}):([^]*)$/.exec(row);
    const [written, number, text] = numbered ? [numbered[1]!, numbered[2]!, numbered[3]!] : alone ? [only!, alone[1]!, alone[2]!] : [row.split(':', 1)[0]!, '', ''];
    const files = written === '' ? [] : filesAt(written);
    if (files.length > 0) inProject = true;
    if (number === '') continue;
    printed.numbered = true;
    const isCall = call.test(text);
    if (files.length === 0) {
      if (isCall) printed.unindexed++;
      continue;
    }
    const line = Number(number);
    const same = files.find((file) => {
      const read = readFile(file);
      return read.state === 'current' && text.trim() !== '' && read.lines[line - 1]?.trim().startsWith(text.trim());
    });
    if (same) printed.lines.set(at(same, line), { filePath: same, line, text, isCall });
    else if (isCall) {
      printed.partial = true;
      for (const file of files) if (['changed', 'missing'].includes(readFile(file).state)) printed.changed.add(file);
    }
  }
  return inProject ? printed : null;
}

/** Whether a line surely names `call` only in a comment or a string. */
function onlyInText(file: SourceFile, line: number, language: Language, call: RegExp, syntaxes: typeof import('./code-lines')): boolean {
  if (file.state !== 'current') return false;
  const syntax = language === 'python' ? 'python' : syntaxes.COMMENT_SYNTAX[language];
  if (!syntax || (language !== 'python' && syntaxes.UNREADABLE_STRING.test(file.content))) return false;
  const source = file.lines.join('\n');
  const stripped = stripCommentsForRegex(source, syntax).split('\n')[line - 1] ?? '';
  if (!call.test(stripped)) return true;
  if (call.test(blankStringContents(stripped))) return false;
  // Code can stand in a string: `${total()}`, f"{total()}", "#{total}", "\(total())".
  if (syntax === 'typescript' || syntax === 'javascript') {
    const start = file.lines.slice(0, line - 1).reduce((sum, text) => sum + text.length + 1, 0);
    return !stripped.includes('`') && !stripped.includes('${') || templateLiteralTextAt(source)?.(start + stripped.search(call)) === true;
  }
  return !/[{(]/.test(stripped.slice(0, stripped.search(call)).replace(/^[^"'`]*/, ''));
}

/* ---------------------------------------------------------------- the note */

/** Text of the repository as part of one line: no character in it can end the line or reorder it. */
const clean = (text: string) => text.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, '?');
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
export function noteFor(cg: CodeGraph, root: string, search: Search): string | null {
  const { readSourceFile } = require('./explore-outline') as typeof import('./explore-outline');
  const files = new Map<string, SourceFile>();
  const readFile = (filePath: string) => files.get(filePath) ?? files.set(filePath, readSourceFile(cg, root, filePath)).get(filePath)!;
  let note = '';
  for (const name of search.names) {
    const more = noteOn(cg, root, search, name, readFile, Math.min(MAX_NOTE_CHARS, (search.names.length > 1 ? MAX_NOTES_CHARS : MAX_NOTE_CHARS) - note.length - 2));
    if (more) note += `${note && '\n\n'}${more}`;
  }
  return note || null;
}

function noteOn(cg: CodeGraph, root: string, search: Search, name: string, readFile: (filePath: string) => SourceFile, limit: number): string | null {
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
  const call = new RegExp(`${named.source}\\s*(?:<[^<>()]*>)?\\(`, 'u');
  const printed = readOutput(search, root, cg, readFile, call);
  if (!printed) return null;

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
  const changedLine = () => stale.size > 0 && `Changed since they were indexed, so calls in them are left out: ${some(stale)}.`;

  if (callable.length === 0) {
    const owner = classes[0]!;
    const methods = cg.getChildren(owner.id).filter((node) => node.kind === 'method' && !['constructor', '__init__'].includes(node.name));
    if (methods.length > MAX_CLASS_METHODS) return null;
    const blocks = methods.flatMap((method): Block[] => {
      const outside = current(method, callers.findCallers(ctx, [method]).sections[0]!.sites.filter((site) => site.filePath !== owner.filePath && !site.named));
      const places = [...groupBy(outside, (site) => site.filePath)]
        .map(([file, sites]) => `${file}:${[...new Set(sites.map((site) => `${site.guess ? '~' : ''}${site.line}`))].join(',')}`);
      return places.length > 0 ? [{ lines: [`${method.name} ← ${places.join(' | ')}`], places: outside.length }] : [];
    });
    return assemble(`Nervura index: calls of the methods of \`${name}\` from other files (tests left out):`, blocks,
      [blocks.some(({ lines }) => /[:,]~/.test(lines[0]!)) && '~ = a guess.', changedLine()], limit);
  }

  const { sections, loose, unread } = callers.findCallers(ctx, callable);
  // Calls it could not place and did not read would pass for calls it lacks.
  if (unread > 0) return null;
  /** Where a call's name is written, when that is below the line the call starts on. */
  const writtenAt = (site: Site): string => {
    const file = readFile(site.filePath);
    if (file.state !== 'current') return at(site.filePath, site.line);
    const below = file.lines.slice(site.line - 1, site.line + MAX_CALL_LINES).findIndex((text) => named.test(text));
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
  if (!sites.some(tellsMore)) return null;

  const codeLines = require('./code-lines') as typeof import('./code-lines');
  const held = new Set([...sections.flatMap((section) => [...section.sites, ...section.testSites]), ...loose.map(([site]) => site)].map(writtenAt));
  const listed = new Set(sites.map(writtenAt));
  const lacking: string[] = [];
  let accounted = 0; // calls printed above that the note lists
  for (const [place, { filePath, line, isCall }] of printed.lines) {
    if (!isCall || defined.has(place)) continue;
    if (listed.has(place)) accounted++;
    if (held.has(place)) continue;
    const { language } = cg.getFile(filePath)!;
    if (isConfigNode({ language } as Node) || isTest({ id: place, filePath, startLine: line } as Node)) continue;
    if (!onlyInText(readFile(filePath), line, language, call, codeLines)) lacking.push(place);
  }

  const one = callable.length === 1;
  const perFile = (all: readonly Site[], indent: string): Block[] => [...groupBy(all, (site) => site.filePath).values()]
    .map((inFile) => ({ lines: [indent + callers.fileLines(inFile)[0]!], places: inFile.length }));
  /** A heading goes with its first file, so that no place is read as a call of the definition above. */
  const under = (heading: string, [first, ...rest]: Block[]): Block[] => [{ lines: [heading, ...first!.lines], places: first!.places }, ...rest];
  const blocks = shown.flatMap(({ def, sites: all }) => {
    const line = readFile(def.filePath).state === 'current' ? `:${def.startLine}` : '';
    return one ? perFile(all, '') : under(`${shortName(def)} (${def.filePath}${line}) ←`, perFile(all, '  '));
  });
  if (unplaced.length > 0) blocks.push(...under(`The index cannot tell which \`${name}\` these call:`, perFile(unplaced, '  ')));
  const next = one ? callers.callersOfCallers(ctx, sites).map(({ caller, sites: all }) => ({ caller, sites: current(caller, all) })).filter((level) => level.sites.length > 0) : [];
  const further = next.flatMap(({ caller, sites: all }) => under(`${shortName(caller)} ←`, perFile(all, '  ')).flatMap(({ lines }) => lines));
  const elsewhere = new Set(sections.filter(({ def }) => shown.some((section) => section.def === def)).flatMap((section) => section.sites)
    .filter((site) => !site.named && !wanted(site) && readFile(site.filePath).state === 'current').map(writtenAt)).size;
  const complete = !printed.partial && printed.unindexed === 0 && lacking.length === 0 && accounted > 0;
  return assemble(`Nervura index: the function each call of \`${name}\` stands in, as function:line (tests left out).`, blocks, [
    [...sites, ...next.flatMap((level) => level.sites)].some((site) => site.guess) && '~ = the call may be of another definition; the function it stands in is certain.',
    sites.some((site) => site.named) && '* = named there, not called.',
    lacking.length > 0 && `Printed above, and not a call the index holds: ${some(lacking)}.`,
    printed.unindexed > 0 && `Calls printed above in files that are not indexed: ${printed.unindexed}.`,
    elsewhere > 0 && `Calls of ${one ? 'it' : 'these'} in the index that are not printed above: ${elsewhere}.`,
    changedLine(),
  ], limit, stale.size > 0 ? '' : `These files have not changed since they were indexed${complete ? ', and every call printed above outside tests is in this list' : ''}.`,
  further.length > 0 ? ['Who calls those:', ...further] : []);
}

/* ------------------------------------------------------------- the process */

if (!isMainThread && isRecord(workerData) && workerData.grepHook) {
  const { root, search } = workerData.grepHook as { root: string; search: Search };
  const { CodeGraph } = require('../index') as typeof import('../index');
  const cg = CodeGraph.openSync(root, { readOnly: true, busyTimeoutMs: LOCK_WAIT_MS });
  let note: string | null = null;
  try { note = noteFor(cg, root, search); } finally { cg.close(); }
  parentPort!.postMessage(note);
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

/** Run the hook: a note on stdout as the hosts' JSON, or nothing. Never fails, and ends the process. */
export async function runGrepHook(program?: string): Promise<void> {
  setTimeout(() => process.exit(0), Math.max(1, TIME_LIMIT_MS - process.uptime() * 1000));
  try {
    const note = process.env.CODEGRAPH_NO_GREP_HOOK === '1' || process.stdin.isTTY ? null : await answer(program);
    if (note) {
      const json = JSON.stringify({ hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: note } });
      await new Promise((resolve) => process.stdout.write(json, resolve));
    }
  } catch { /* silent by contract */ }
  process.exit(0);
}

async function answer(program?: string): Promise<string | null> {
  const raw = await readStdin();
  const search = raw === null ? null : searchIn(JSON.parse(raw), program);
  const root = search?.bases.map(findNearestCodeGraphRoot).find((found) => found !== null);
  if (!search || !root) return null;
  const { isRebuildInProgress } = await import('./writer-lock');
  if (isRebuildInProgress(root)) return null;
  // On a thread of its own, so that the time limit holds whatever the search runs into.
  return new Promise((resolve) => {
    const worker = new Worker(__filename, { workerData: { grepHook: { root, search } }, stderr: true });
    worker.on('message', resolve);
    worker.on('error', () => resolve(null));
    worker.on('exit', () => resolve(null));
  });
}
