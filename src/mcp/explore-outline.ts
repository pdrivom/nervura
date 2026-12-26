/**
 * nervura_explore's default answer: an outline of the definitions a query is
 * about, instead of the source around them.
 *
 * Every character of an answer is paid for again on each later turn, and an
 * agent following a flow reads three things in a body: what it calls, under
 * which condition, and what it returns. So a body is shown in full, without its
 * comments, when it is short enough for its share of the answer, and otherwise
 * as those lines, each call with the place it leads to.
 */
import { readFileSync } from 'fs';
import type CodeGraph from '../index';
import type { Edge, EdgeKind, Node, NodeKind } from '../types';
import { guardLabel, guardsForFile, siteKey } from '../graph/branch-guards';
import { fileDrift, filesChangedSinceIndexed } from '../graph/file-drift';
import { validatePathWithinRoot } from '../utils';
import { codeLines } from './code-lines';
import type { ExploreLineRange } from './explore-session-state';
import { isConfigNode, type ExploreTargets } from './explore-targets';

/**
 * What an answer is built to, below the 8,000-character cap it may never pass.
 * The room between the two is for a query with many names: each keeps its
 * heading and first lines, where a fixed 3,000 would have to drop some.
 */
const TARGET_CHARS = 3000;
/** A definition's least share of the source, while the cap allows it. */
const MIN_SHARE_CHARS = 450;
/** Kept free for the line naming the definitions that did not fit, and for the one naming files that changed. */
const OVERFLOW_RESERVE_CHARS = 400;
export const MOVED_RESERVE_CHARS = 300;
const MAX_SITES = 8;
/** What one line of a cut body takes, with where its call leads. */
const SITE_CHARS = 105;
const MAX_METHODS = 25;
/** Callers read to find two worth naming; a hub has thousands. */
const CALLERS_READ = 40;
const PLACES_PER_NAME = 4;
/** The longest any one line of places under the source may be. */
const LIST_CHARS = 1200;
const MAX_BRIDGES = 3;
/** A function nobody asked for is added to spare room only whole, and only when it is this short. */
const HELPER_CHARS = 400;
const MAX_HELPERS = 3;
/** Past this many callers, a callee is treated as a shared utility rather than a domain step. */
const UTILITY_FAN_IN = 15;
/** High-fan-in helpers are never inlined unsolicited under `Called above:`. */
const HELPER_MAX_FAN_IN = 5;
/** Maximum direct callees listed in one compact `→ ...` summary line. */
const MAX_CALLEES = 8;
const CALLEES_LINE_CHARS = 260;

export const CALL_KINDS: EdgeKind[] = ['calls', 'instantiates', 'navigates'];
const CONTAINER_KINDS: ReadonlySet<NodeKind> = new Set<NodeKind>([
  'class', 'interface', 'struct', 'trait', 'protocol', 'union', 'enum', 'module', 'namespace',
]);
const RAISES = /^\s*(raise|throw|panic!?)\b/;
const BRANCHES = /^\s*((\}\s*)?(else if|catch|rescue)|elif|elsif|if|unless|guard|return|switch|match|when|case|except)\b/;

/** A definition's file as it is on disk now. */
export type SourceFile =
  | { state: 'current'; content: string; lines: readonly string[]; absolutePath: string }
  | { state: 'missing' }
  | { state: 'changed' }
  | { state: 'unreadable' };

/** Reads a definition's file, and trusts it only while the index's line numbers still hold (#1474). */
export function readSourceFile(cg: CodeGraph, projectRoot: string, filePath: string): SourceFile {
  try {
    const drift = fileDrift(cg, filePath);
    if (drift === 'changed' || drift === 'missing') return { state: drift };
    const absolutePath = validatePathWithinRoot(projectRoot, filePath);
    if (!absolutePath) return { state: 'unreadable' };
    const content = readFileSync(absolutePath, 'utf-8');
    return { state: 'current', content, lines: content.split(/\r?\n/), absolutePath };
  } catch {
    return { state: 'unreadable' };
  }
}

export interface OutlineContext {
  cg: CodeGraph;
  /** The longest the answer may be. */
  maxChars: number;
  /** The most files to show source from, when the caller set one. */
  maxFiles?: number;
  readFile: (filePath: string) => SourceFile;
  isTest: (node: Node) => boolean;
}

export interface OutlineAnswer {
  text: string;
  /** Source shown line for line. */
  shown: Array<{ filePath: string; ranges: ExploreLineRange[]; chars: number }>;
  /** Every file the answer cites. */
  files: string[];
}

/** The graph around the definitions, read once for the whole answer. */
interface Surroundings {
  asked: ReadonlySet<string>;
  calls: Map<string, Edge[]>;
  callers: Map<string, Edge[]>;
  nodes: Map<string, Node>;
  fanIn: Map<string, number>;
}

export const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);
export const shortName = (node: Node) => (node.qualifiedName || node.name).split(/::|\./).slice(-2).join('.');
const place = (node: Node) => `${node.filePath}:${node.startLine}`;
const numbered = (lines: readonly string[], line: number) => `${line}\t${lines[line - 1]}`;
const guess = (edge: Edge) => (edge.provenance === 'heuristic' ? '~' : '');

export function groupBy<T>(items: readonly T[], keyOf: (item: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const group = groups.get(keyOf(item));
    if (group) group.push(item);
    else groups.set(keyOf(item), [item]);
  }
  return groups;
}

function readSurroundings(cg: CodeGraph, shown: readonly Node[]): Surroundings {
  const ids = shown.map((node) => node.id);
  const calls = groupBy(cg.getOutgoingEdgesFrom(ids, CALL_KINDS), (edge) => edge.source);
  const callers = groupBy(cg.getIncomingEdgesTo(ids, CALL_KINDS), (edge) => edge.target);
  for (const [id, edges] of callers) {
    callers.set(id, [...new Map(edges.filter((e) => e.source !== id).map((e) => [e.source, e])).values()]);
  }
  const calleeIds = [...new Set([...calls.values()].flat().map((edge) => edge.target))];
  const nodes = cg.getNodesByIds([
    ...calleeIds,
    ...[...callers.values()].flatMap((edges) => edges.slice(0, CALLERS_READ)).map((edge) => edge.source),
  ]);
  for (const [id, node] of nodes) if (isConfigNode(node)) nodes.delete(id);
  const fanInIds = calleeIds.filter((id) => nodes.has(id));
  const fanIn = fanInIds.length > 0 ? cg.getFanIn(fanInIds) : new Map<string, number>();
  return { asked: new Set(ids), calls, callers, nodes, fanIn };
}

/** `(called from A :12; B b.ts:40; 7 callers)`, or nothing when the index has no caller. */
function calledFrom(def: Node, around: Surroundings, isTest: (node: Node) => boolean): string {
  const callers = around.callers.get(def.id) ?? [];
  if (callers.length === 0) return '';
  const named = callers.slice(0, CALLERS_READ).flatMap((edge) => {
    const caller = around.nodes.get(edge.source);
    if (!caller || isTest(caller)) return [];
    const at = `${caller.filePath === def.filePath ? '' : caller.filePath}:${edge.line ?? caller.startLine}`;
    return [caller.kind === 'file' ? `${caller.filePath}:${edge.line ?? 1}` : `${guess(edge)}${shortName(caller)} ${at}`];
  }).slice(0, 2);
  const count = callers.length > named.length ? [`${callers.length} caller${callers.length === 1 ? '' : 's'}`] : [];
  if (named.length === 0) return `  (${count[0]}${callers.length <= CALLERS_READ ? ', all in tests' : ''})`;
  return `  (called from ${[...named, ...count].join('; ')})`;
}

const heading = (def: Node, around: Surroundings, isTest: (node: Node) => boolean) =>
  `${shortName(def)} — ${def.filePath}:${def.startLine}-${def.endLine}${calledFrom(def, around, isTest)}`;

/** Where a call leads: `name file:line`, `name :line` in the same file, or the name alone when it is outlined too. */
function destination(edge: Edge, from: Node, around: Surroundings): string | null {
  const target = around.nodes.get(edge.target);
  if (!target) return null;
  if (around.asked.has(target.id)) return `${guess(edge)}${target.name}`;
  return `${guess(edge)}${target.name} ${target.filePath === from.filePath ? '' : target.filePath}:${target.startLine}`;
}

/** A line of a body worth showing when the rest is cut. */
interface Site {
  line: number;
  edges: Edge[];
  /** Lower is kept first. */
  rank: number;
}

/** A plain line fills what room is left; a call already shown above adds nothing. */
const RANK = { asked: 0, domainCall: 1, utilityCall: 2, branch: 3, plain: 4, repeated: 5 } as const;

function sitesOf(def: Node, lines: readonly string[], isCode: readonly boolean[], around: Surroundings): Site[] {
  const inBody = (edge: Edge) => edge.line !== undefined && edge.line > def.startLine && edge.line <= def.endLine;
  const callsAt = groupBy((around.calls.get(def.id) ?? []).filter(inBody), (edge) => String(edge.line));
  const sites: Site[] = [];
  const called = new Set<string>();
  for (let line = def.startLine + 1; line <= Math.min(def.endLine, lines.length); line++) {
    const edges = callsAt.get(String(line)) ?? [];
    const text = lines[line - 1]!;
    if (edges.length > 0) {
      const rank = edges.every((edge) => called.has(edge.target)) ? RANK.repeated
        : edges.some((edge) => around.asked.has(edge.target)) ? RANK.asked
        : edges.some((edge) => around.nodes.has(edge.target) && (around.fanIn.get(edge.target) ?? 0) <= UTILITY_FAN_IN) ? RANK.domainCall
        : RANK.utilityCall;
      for (const edge of edges) called.add(edge.target);
      sites.push({ line, edges, rank });
    } else if (isCode[line - 1] && /[\p{L}\p{N}]/u.test(text)) {
      sites.push({ line, edges, rank: RAISES.test(text) ? RANK.domainCall : BRANCHES.test(text) ? RANK.branch : RANK.plain });
    }
  }
  return sites;
}

/** The nearest condition over each site; an early exit before it is a line of its own above. */
async function conditionsOf(def: Node, absolutePath: string, sites: readonly Site[]): Promise<string[]> {
  const positions = sites.map((site) => ({ line: site.line, column: site.edges[0]?.column ?? null }));
  const guards = await guardsForFile(absolutePath, def.language, positions);
  return positions.map((position) => {
    const all = guards.get(siteKey(position)) ?? [];
    const nearest = all.filter((guard) => !guard.exit).at(-1) ?? all.at(-1);
    return nearest ? guardLabel([nearest]) : '';
  });
}

/** A body too long for its share: its calls, raises, branches and returns first, and what was left out. */
async function cutBody(
  def: Node,
  file: SourceFile & { state: 'current' },
  isCode: readonly boolean[],
  share: number,
  around: Surroundings,
  isTest: (node: Node) => boolean,
): Promise<string[]> {
  const all = sitesOf(def, file.lines, isCode, around);
  const room = Math.min(MAX_SITES, Math.max(1, Math.floor(share / SITE_CHARS)));
  const kept = all.filter((site) => site.rank !== RANK.repeated)
    .sort((a, b) => a.rank - b.rank || a.line - b.line).slice(0, room).sort((a, b) => a.line - b.line);
  const conditions = await conditionsOf(def, file.absolutePath, kept);
  const out = [clip(`${def.startLine}\t${file.lines[def.startLine - 1]!.trim()}`, 160)];
  const annotatedTargets = new Set<string>();
  kept.forEach((site, i) => {
    const text = file.lines[site.line - 1]!.trim();
    const shownDests = new Set<string>();
    const leadsTo: string[] = [];
    for (const edge of site.edges) {
      const dest = destination(edge, def, around);
      if (dest === null) continue;
      if (!shownDests.has(dest)) {
        if (shownDests.size >= 3) continue;
        shownDests.add(dest);
        leadsTo.push(dest);
      }
      annotatedTargets.add(edge.target);
    }
    const condition = conditions[i]!;
    const when = !condition || site.rank === RANK.branch || site.rank === RANK.plain || text.includes(condition) ? ''
      : condition === conditions[i - 1] ? '  [same]' : `  [if ${clip(condition, 45)}]`;
    out.push(`${site.line}\t${clip(text, 100)}${leadsTo.length > 0 ? `  → ${leadsTo.join(', ')}` : ''}${when}`);
  });
  out.push(...calleeSummary(def, around, annotatedTargets, isTest));
  const calls = (sites: readonly Site[]) => sites.filter((site) => site.edges.length > 0).length;
  const callsLeft = calls(all) - calls(kept);
  out.push(`… cut: ${kept.length + 1} of ${def.endLine - def.startLine + 1} lines shown${callsLeft > 0 ? `, ${callsLeft} more with calls` : ''}`);
  return out;
}

/**
 * Compact `→ name file:line, ...` line for direct callees not already annotated
 * in the body above. Heuristic/guessed calls and low-fan-in domain calls come
 * before high-fan-in utilities, each in source line order.
 */
function calleeSummary(
  def: Node,
  around: Surroundings,
  annotatedTargets: ReadonlySet<string>,
  isTest: (node: Node) => boolean,
): string[] {
  const byTarget = new Map<string, Edge>();
  const ordered = [...(around.calls.get(def.id) ?? [])].sort((a, b) => (a.line ?? 0) - (b.line ?? 0));
  for (const edge of ordered) {
    if (edge.target === def.id || around.asked.has(edge.target) || annotatedTargets.has(edge.target)) continue;
    const target = around.nodes.get(edge.target);
    if (!target || isTest(target)) continue;
    const prev = byTarget.get(edge.target);
    if (!prev || (prev.provenance === 'heuristic' && edge.provenance !== 'heuristic')) byTarget.set(edge.target, edge);
  }
  const ranked = [...byTarget.values()].sort((a, b) => {
    const tier = (edge: Edge) =>
      edge.provenance === 'heuristic' || (around.fanIn.get(edge.target) ?? 0) <= UTILITY_FAN_IN ? 0 : 1;
    return tier(a) - tier(b) || (a.line ?? 0) - (b.line ?? 0);
  });
  const places: string[] = [];
  const seen = new Set<string>();
  for (const edge of ranked) {
    const dest = destination(edge, def, around);
    if (dest === null || seen.has(dest)) continue;
    seen.add(dest);
    places.push(dest);
  }
  if (places.length === 0) return [];
  const budget = CALLEES_LINE_CHARS - 2 - 12;
  let line = clip(places[0]!, budget);
  let count = 1;
  while (count < Math.min(places.length, MAX_CALLEES) && line.length + places[count]!.length + 2 <= budget) {
    line += `, ${places[count++]}`;
  }
  const more = places.length - count;
  return [`→ ${line}${more > 0 ? ` +${more}` : ''}`];
}

function methodsOf(cg: CodeGraph, def: Node): string | null {
  const methods = cg.getChildren(def.id).filter((node) => node.kind === 'method' || node.kind === 'function')
    .sort((a, b) => a.startLine - b.startLine);
  if (methods.length === 0) return null;
  const more = methods.length > MAX_METHODS ? ` +${methods.length - MAX_METHODS}` : '';
  return `methods: ${methods.slice(0, MAX_METHODS).map((node) => `${node.name}:${node.startLine}`).join(' ')}${more}`;
}

/** What is known of one definition before the budget is shared out. */
interface Section {
  def: Node;
  heading: string;
  file: SourceFile;
  /** The body's lines that are code, 1-based. */
  code: number[];
  isCode: boolean[];
  fullText: string;
  methods: string | null;
}

const NOT_SHOWN: Record<Exclude<SourceFile['state'], 'current'>, string> = {
  missing: 'This file is no longer on disk; the index still lists it.',
  changed: 'This file changed after it was indexed, so its lines may have moved: source left out.',
  unreadable: 'This file could not be read: source left out.',
};

function runsOf(lines: readonly number[]): ExploreLineRange[] {
  const runs: ExploreLineRange[] = [];
  for (const line of lines) {
    const last = runs.at(-1);
    if (last && last.end === line - 1) last.end = line;
    else runs.push({ start: line, end: line });
  }
  return runs;
}

/** A section's text under its heading, and whether it is the whole body. */
async function renderBody(
  section: Section,
  share: number,
  around: Surroundings,
  isTest: (node: Node) => boolean,
): Promise<{ text: string; whole: boolean }> {
  const { def, file, code, isCode, fullText, methods } = section;
  if (file.state !== 'current') return { text: NOT_SHOWN[file.state], whole: false };
  const isContainer = CONTAINER_KINDS.has(def.kind);
  if (fullText.length <= (isContainer ? Math.min(share, MIN_SHARE_CHARS) : share)) {
    return { text: [fullText, ...calleeSummary(def, around, new Set(), isTest)].join('\n'), whole: true };
  }
  if (!isContainer) return { text: (await cutBody(def, file, isCode, share, around, isTest)).join('\n'), whole: false };
  const first = clip(`${def.startLine}\t${file.lines[def.startLine - 1]!.trim()}`, 160);
  if (methods) return { text: `${first}\n${methods}`, whole: false };
  const opening = [first];
  let used = first.length;
  for (const line of code.slice(1)) {
    const text = numbered(file.lines, line);
    used += text.length + 1;
    if (used > share) break;
    opening.push(text);
  }
  opening.push(`… cut: ${opening.length} of ${def.endLine - def.startLine + 1} lines shown`);
  return { text: opening.join('\n'), whole: false };
}

/** The characters each section may take. Shortest first, so what a short body leaves goes to the long ones. */
function shareOut(sections: readonly Section[], room: number, ceiling: number): Map<Section, number> {
  const least = Math.min(MIN_SHARE_CHARS, Math.max(0, Math.floor(ceiling / sections.length)));
  const cost = (section: Section) => {
    if (section.file.state !== 'current') return 0;
    return CONTAINER_KINDS.has(section.def.kind)
      ? Math.min(section.fullText.length, section.methods?.length ?? MIN_SHARE_CHARS) : section.fullText.length;
  };
  const shares = new Map<Section, number>();
  let left = room;
  [...sections].sort((a, b) => cost(a) - cost(b)).forEach((section, i) => {
    const share = Math.max(least, Math.floor(left / (sections.length - i)));
    shares.set(section, share);
    left -= Math.min(cost(section), share);
  });
  return shares;
}

/** `label — a | b | c`, as many as fit in `max`, and how many did not. */
export function listLine(label: string, entries: readonly string[], max = LIST_CHARS): string {
  // 12 characters for ` | +N more`. A name can be as long as its author likes, so the first is cut to fit too.
  let line = clip(`${label} — ${entries[0]}`, max - 12);
  let count = 1;
  while (count < entries.length && line.length + entries[count]!.length + 3 <= max - 12) line += ` | ${entries[count++]}`;
  return count < entries.length ? `${line} | +${entries.length - count} more` : line;
}

/** `name: a.ts:3, b.ts:9 +2` for each name of definitions that are listed and not shown. */
function placesByName(nodes: readonly Node[]): string[] {
  return [...groupBy(nodes, (node) => node.name)].map(([name, all]) => {
    const more = all.length > PLACES_PER_NAME ? ` +${all.length - PLACES_PER_NAME}` : '';
    return `${name}: ${all.slice(0, PLACES_PER_NAME).map(place).join(', ')}${more}`;
  });
}

/** `a → step file:line → b` where one function the query did not name joins two it did. */
function bridges(kept: readonly Node[], around: Surroundings): string[] {
  const byId = new Map(kept.map((node) => [node.id, node]));
  const callersOf = (id: string) => around.callers.get(id) ?? [];
  const found = kept.flatMap((to) => callersOf(to.id).slice(0, CALLERS_READ).flatMap((last) => {
    const step = around.nodes.get(last.source);
    if (!step || byId.has(step.id)) return [];
    return kept.flatMap((from) => {
      if (from.id === to.id || callersOf(to.id).some((edge) => edge.source === from.id)) return [];
      const first = around.calls.get(from.id)?.find((edge) => edge.target === step.id);
      return first ? [`${shortName(from)} → ${guess(first)}${shortName(step)} ${place(step)} → ${guess(last)}${shortName(to)}`] : [];
    });
  }));
  return found.slice(0, MAX_BRIDGES);
}

function footer(targets: ExploreTargets, joined: readonly string[], showsSource: boolean): string[] {
  const { alsoMatching, elsewhere, undefinedNames, configKeys } = targets;
  return [
    joined.length > 0 ? listLine('Joined by', joined) : '',
    alsoMatching.length > 0 ? listLine('Also matching', alsoMatching.map((node) => `${node.name} ${place(node)}`)) : '',
    elsewhere.length > 0 ? listLine('Other definitions', placesByName(elsewhere)) : '',
    undefinedNames.length > 0 ? listLine('No definition in the index', undefinedNames) : '',
    configKeys.length > 0 ? listLine('Config keys, whose values are never shown', configKeys) : '',
    showsSource ? 'Current source, comments left out. → is where a call leads (:N = same file, ~ = a guess).' : '',
  ].filter(Boolean);
}

/** Which lines of a file in `language` are code. */
type CodeReader = (language: Node['language']) => (path: string, lines: readonly string[]) => boolean[];

function readSection(ctx: OutlineContext, def: Node, around: Surroundings, codeOf: ReturnType<CodeReader>): Section {
  const file = ctx.readFile(def.filePath);
  const section: Section = { def, heading: heading(def, around, ctx.isTest), file, code: [], isCode: [], fullText: '', methods: null };
  if (file.state !== 'current') return section;
  section.isCode = codeOf(def.filePath, file.lines);
  for (let line = def.startLine; line <= Math.min(def.endLine, file.lines.length); line++) {
    if (section.isCode[line - 1] || line === def.startLine) section.code.push(line);
  }
  section.fullText = section.code.map((line) => numbered(file.lines, line)).join('\n');
  if (CONTAINER_KINDS.has(def.kind)) section.methods = methodsOf(ctx.cg, def);
  return section;
}

/** Its code is no longer than a helper may be. Read no further than that: a body can hold every function it calls. */
function isShort(ctx: OutlineContext, def: Node, codeIn: CodeReader): boolean {
  const file = ctx.readFile(def.filePath);
  if (file.state !== 'current') return false;
  const isCode = codeIn(def.language)(def.filePath, file.lines);
  let size = 0;
  for (let line = def.startLine; line <= Math.min(def.endLine, file.lines.length) && size <= HELPER_CHARS; line++) {
    if (isCode[line - 1] || line === def.startLine) size += file.lines[line - 1]!.length;
  }
  return size <= HELPER_CHARS;
}

/**
 * The short functions the shown bodies call, then the ones those call, whole,
 * for as long as they fit in `room`: the next thing an agent opens a file for.
 */
function helpersOf(ctx: OutlineContext, kept: readonly Node[], around: Surroundings, room: number, codeIn: CodeReader): Section[] {
  const seen = new Set(kept.map((node) => node.id));
  const helpers: Section[] = [];
  let left = room;
  let from = kept;
  let near = around;
  for (let step = 0; step < 2 && from.length > 0; step++) {
    if (step > 0) near = readSurroundings(ctx.cg, from);
    const called = from.flatMap((node) => [...(near.calls.get(node.id) ?? [])].sort((a, b) => (a.line ?? 0) - (b.line ?? 0)))
      .filter((edge) => edge.kind === 'calls' && edge.provenance !== 'heuristic');
    const added: Node[] = [];
    for (const { target } of called) {
      const def = near.nodes.get(target);
      if (!def || seen.has(target) || helpers.length >= MAX_HELPERS) continue;
      seen.add(target);
      if ((def.kind !== 'function' && def.kind !== 'method') || (near.fanIn.get(target) ?? 0) > HELPER_MAX_FAN_IN || !isShort(ctx, def, codeIn) || ctx.isTest(def)) continue;
      const section = readSection(ctx, def, { ...near, callers: new Map() }, codeIn(def.language));
      const cost = section.heading.length + section.fullText.length + 3;
      if (section.file.state !== 'current' || section.fullText.length > HELPER_CHARS || cost > left) continue;
      left -= cost;
      helpers.push(section);
      added.push(def);
    }
    from = added;
  }
  return helpers;
}

/** The first `maxFiles` files' definitions, and the rest. */
function withinFiles(nodes: readonly Node[], maxFiles: number | undefined): { kept: Node[]; left: Node[] } {
  if (maxFiles === undefined) return { kept: [...nodes], left: [] };
  const files = new Set([...new Set(nodes.map((node) => node.filePath))].slice(0, maxFiles));
  return { kept: nodes.filter((node) => files.has(node.filePath)), left: nodes.filter((node) => !files.has(node.filePath)) };
}

export async function renderOutline(ctx: OutlineContext, targets: ExploreTargets): Promise<OutlineAnswer> {
  const { kept, left } = withinFiles(targets.shown, ctx.maxFiles);
  const around = readSurroundings(ctx.cg, kept);
  const codeByFile = new Map<string, boolean[]>();
  const codeIn: CodeReader = (language) => (path, lines) => {
    if (!codeByFile.has(path)) codeByFile.set(path, codeLines(lines, language));
    return codeByFile.get(path)!;
  };
  const sections = kept.map((def) => readSection(ctx, def, around, codeIn(def.language)));
  let end = footer(targets, bridges(kept, around), sections.some((section) => section.file.state === 'current'));
  const frame = [...sections.map((section) => section.heading), ...end].join('\n\n').length;
  const ceiling = ctx.maxChars - OVERFLOW_RESERVE_CHARS - MOVED_RESERVE_CHARS;
  const shares = shareOut(sections, Math.min(TARGET_CHARS, ceiling) - frame, ceiling - frame);

  const out: string[] = [];
  const shown: OutlineAnswer['shown'] = [];
  const notShown = [...left];
  let anyCut = false;
  let used = end.join('\n\n').length;
  for (const section of sections) {
    const body = await renderBody(section, shares.get(section)!, around, ctx.isTest);
    const text = `${section.heading}\n${body.text}`;
    const opening = section.code.length > 0 && section.file.state === 'current'
      ? `${section.heading}\n${clip(numbered(section.file.lines, section.def.startLine), 160)}\n… cut: 1 of ${section.def.endLine - section.def.startLine + 1} lines shown`
      : section.heading;
    const fitting = [text, opening].find((candidate) => used + candidate.length + 2 <= ceiling);
    if (fitting === undefined) {
      notShown.push(section.def);
      continue;
    }
    used += fitting.length + 2;
    out.push(fitting);
    if (fitting === text && body.whole) {
      shown.push({ filePath: section.def.filePath, ranges: runsOf(section.code), chars: section.fullText.length });
    } else if (section.file.state === 'current') {
      anyCut = true;
    }
  }
  if (!anyCut && notShown.length === 0 && ctx.maxFiles === undefined && kept.length > 0) {
    const label = 'Called above:';
    const helpers = helpersOf(ctx, kept, around, Math.min(TARGET_CHARS, ceiling) - used - label.length - 2, codeIn);
    if (helpers.length > 0) {
      out.push(label, ...helpers.map((helper) => `${helper.heading}\n${helper.fullText}`));
      for (const helper of helpers) shown.push({ filePath: helper.def.filePath, ranges: runsOf(helper.code), chars: helper.fullText.length });
      const alsoMatching = targets.alsoMatching.filter((node) => !helpers.some((helper) => helper.def.id === node.id));
      end = footer({ ...targets, alsoMatching }, bridges(kept, around), true);
    }
  }
  if (notShown.length > 0) out.push(listLine('Not shown, for size', placesByName(notShown), OVERFLOW_RESERVE_CHARS));
  const text = [...out, ...end].join('\n\n');
  const nodes = [...targets.shown, ...targets.alsoMatching, ...targets.elsewhere, ...around.nodes.values()];
  const cited = [...new Set(nodes.map((node) => node.filePath))].filter((file) => text.includes(file));
  const moved = filesChangedSinceIndexed(ctx.cg, cited);
  const warning = moved.length > 0 ? `\n\n${listLine('Changed since they were indexed, so lines given in them may have moved', moved, MOVED_RESERVE_CHARS)}` : '';
  return { text: text + warning, shown, files: cited };
}
