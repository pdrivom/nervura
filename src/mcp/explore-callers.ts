/**
 * nervura_explore's answer to "who calls X": every place that calls it, with
 * the function each stands in, and no source.
 *
 * An agent that greps a name shared by ten classes gets lines, not functions
 * or classes, and opens files to sort them out. The index already knows, so
 * this answer is a list: complete, or saying what it could not place.
 */
import type CodeGraph from '../index';
import type { Edge, Node, UnresolvedReference } from '../types';
import { filesChangedSinceIndexed } from '../graph/file-drift';
import { type ReferenceReadOptions, collectReferenceSites, memberContainer, wholeNamePattern, type ReferenceSite } from '../graph/symbol-references';
import { buildTypeHierarchy } from '../graph/type-hierarchy';
import { CALLABLE_KINDS } from './explore-one-symbol';
import { createFieldChainBudget, resolveTsFieldChainTarget } from '../resolution/ts-field-chain';
import { CALL_KINDS, clip, groupBy, listLine, MOVED_RESERVE_CHARS, shortName, type OutlineContext } from './explore-outline';
import { askedNames, isConfigNode } from './explore-targets';

/** Definitions of one name whose callers are read. */
export const MAX_DEFINITIONS = 40;
/** With more definitions than this, only those something calls get a section. */
const SECTIONS_WITHOUT_CALLERS = 3;
/** Callers whose own callers are added, and how many of those at most. */
const MAX_CALLERS_FOLLOWED = 10;
const MAX_NEXT_CALLERS = 40;
/** Calls of a caller's name that the index tied to nothing are counted up to here. */
const MAX_UNPLACED_READ = 20;
const MAX_UNLINKED = 400;
/** The resolver's score for a match on the name alone is below this. */
const CERTAIN = 0.7;
/** Kept free for the lines that say what was left out. */
const CLOSING_CHARS = 1700;

const ASKS_FOR_CALLERS = [
  /\bcallers?\b/i,
  /\bcall ?sites?\b/i,
  /\bcalls? to\b/i,
  /\b(who|what|which)( else| code| functions?| methods?| files?| places?)? (calls?|uses?|depends? on)\b/i,
  /\bwhere\b.*\b(called|used)\b/i,
  /\b(called|used) (by|from)\W*$/i,
  /\busages?\b/i,
  /\bbreaks?\b.*\b(if|when)\b/i,
  /\b(impact|blast radius|dependents)\b/i,
  /\baffect(s|ed)?\b/i,
];
/** Words that say what kind of thing the name is, or where to look. */
const SCOPE_WORDS = new Set(['function', 'functions', 'method', 'methods', 'class', 'file', 'files', 'else', 'at', 'me', 'get', 'with', 'i', 'we']);

export interface CallerTargets {
  /** As asked: `AppCursor.reset`, `reset`. */
  name: string;
  definitions: Node[];
  /** The class asked for has no such method, so these are every definition of the name. */
  ownerNotFound: boolean;
}

/** The function a query wants the callers of, or null when it asks something else or names no one function. */
export function callerTargets(cg: CodeGraph, query: string): CallerTargets | null {
  if (/\bcallees?\b/i.test(query) || !ASKS_FOR_CALLERS.some((pattern) => pattern.test(query))) return null;
  const asked = askedNames(cg, query);
  const written = asked.filter((n) => !SCOPE_WORDS.has(n.token));
  const names = written.length > 0 ? written : asked;
  const callable = (nodes: readonly Node[]) => nodes.filter((node) => CALLABLE_KINDS.has(node.kind) && !isConfigNode(node));
  const members = (nodes: readonly Node[], owner: string) =>
    callable(nodes).filter((node) => node.qualifiedName.split(/::|[.#/]/).slice(0, -1).includes(owner));
  if (names.length === 1) {
    const { token, definitions } = names[0]!;
    const all = callable(definitions);
    if (all.length === 0) return null;
    const owner = token.split(/::|[.#]/).filter(Boolean).at(-2);
    const owned = owner === undefined ? all : members(all, owner);
    return { name: token, definitions: owned.length > 0 ? owned : all, ownerNotFound: owned.length === 0 };
  }
  if (names.length !== 2) return null;
  for (const [owner, method] of [[names[0]!, names[1]!], [names[1]!, names[0]!]] as const) {
    if (/[.:#]/.test(owner.token)) continue;
    const definitions = members(method.definitions, owner.token);
    if (definitions.length > 0) return { name: `${owner.token}.${method.token}`, definitions, ownerNotFound: false };
  }
  return null;
}

/** One place that calls the definition, or names it. */
export interface Site {
  filePath: string;
  line: number;
  owner: Node | null;
  /** The method of an object literal it stands in, inside `owner`: the index holds no such method. */
  inner?: string;
  guess: boolean;
  /** The resolver's score for the call, where it gave one. */
  confidence?: number;
  /** The definition is named there, not called: passed on, or stored. */
  named: boolean;
}

/** `cursor` in `this.app.cursor.reset`; null for a bare name, `this` and an expression. */
function receiverOf(written: unknown): string | null {
  const word = typeof written === 'string' ? /([\p{L}\p{N}_$]+)[?!]*(?:\.|::|->)[\p{L}\p{N}_$]+$/u.exec(written.slice(-200))?.[1] : undefined;
  return word === undefined || /^(this|self|super|cls|parent|static)$/.test(word) ? null : word;
}

const confidenceOf = (edge: Edge | undefined): number | undefined =>
  typeof edge?.metadata?.confidence === 'number' ? edge.metadata.confidence : undefined;
const isGuess = (edge: Edge | undefined): boolean => edge?.provenance === 'heuristic' || (confidenceOf(edge) ?? 1) < CERTAIN;
const receiversOf = (edges: readonly Edge[]): Set<string> =>
  new Set(edges.filter((edge) => !isGuess(edge)).map((edge) => receiverOf(edge.metadata?.refName)).filter((r) => r !== null));

/** A failed reference as its line writes it, when the index kept the bare name of `this.app.cursor.reset()`. */
function writtenOnLine(ref: UnresolvedReference, name: string, line: string | undefined): string {
  if (line === undefined || receiverOf(ref.referenceName) !== null) return ref.referenceName;
  const at = line.slice(ref.column).search(wholeNamePattern(name));
  if (at < 0) return ref.referenceName;
  const end = ref.column + at + name.length;
  return /[\p{L}\p{N}_$.:?!>-]+$/u.exec(line.slice(Math.max(0, end - 200), end))?.[0] ?? ref.referenceName;
}

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;
const byPlace = (a: Site, b: Site) => a.filePath.localeCompare(b.filePath) || a.line - b.line;

/** A Vue or Svelte component is named after its file, which its line already says. */
const callerName = (owner: Node | null) => (owner === null ? '(top level)' : owner.kind === 'component' ? owner.name : shortName(owner));

/** `path — App.run:12,40 | ~App.stop:51`, one line a file. */
export function fileLines(sites: readonly Site[], maxChars?: number): string[] {
  return [...groupBy([...sites].sort(byPlace), (site) => site.filePath)].map(([filePath, inFile]) => {
    const label = (site: Site) => (site.guess ? '~' : '') + (site.inner ? [site.owner && callerName(site.owner), site.inner].filter(Boolean).join('.') : callerName(site.owner));
    const callers = [...groupBy(inFile, label)].map(([name, all]) => {
      const lines = [...new Set(all.map((site) => `${site.line}${site.named ? '*' : ''}`))];
      return `${name}:${lines.join(',')}`;
    });
    return listLine(filePath, callers, maxChars);
  });
}

const HAS_OBJECT_METHODS = /\.(?:[cm]?[jt]sx?|vue|svelte|astro)$/;
const OBJECT_METHOD = /^(?:(?:async|get|set)\s+)?(?:\*\s*)?(?!(?:if|for|while|switch|catch|with|function)\b)([\w$]+)\s*\([^()]*\)\s*(?::[^={]*)?\{/;
const FUNCTION_PROPERTY = /^(['"]?)([\w$]+)\1\s*:\s*(?:async\s*)?(?:function\b|\([^()]*\)\s*(?::[^=]*)?=>|[\w$]+\s*=>)/;
/** Lines read above a call for the method it stands in. */
const MAX_LINES_UP = 1000;

/** `site` with the object method its line stands in, read from the indentation above it: `visitors({ Call() { … } })`. */
function withInner(site: Site, lines: readonly string[] | null): Site {
  if (!lines || !HAS_OBJECT_METHODS.test(site.filePath)) return site;
  const indentOf = (line: string) => line.length - line.trimStart().length;
  let indent = indentOf(lines[site.line - 1] ?? '');
  const top = Math.max(site.owner?.startLine ?? 0, site.line - 1 - MAX_LINES_UP);
  for (let i = site.line - 2; i >= top && indent > 0; i--) {
    const line = lines[i]!.slice(0, 500);
    const text = line.trim();
    if (text === '' || indentOf(line) >= indent) continue;
    const name = OBJECT_METHOD.exec(text)?.[1] ?? FUNCTION_PROPERTY.exec(text)?.[2];
    if (name) return { ...site, inner: clip(name, 80) };
    indent = indentOf(line);
  }
  return site;
}

interface Section {
  def: Node;
  sites: Site[];
  testSites: Site[];
  /** Files that import it and hold no other place. */
  importedOnly: string[];
  /** A definition it overrides, whose callers may reach it. */
  inherited: Array<{ base: Node; sites: Site[] }>;
}

interface FoundCallers {
  /** One for each definition read, in the order asked. */
  sections: Section[];
  /** Calls of the name the index could not tie to any definition, with how each is written. */
  loose: Array<[Site, string]>;
  /** Such calls it holds past the ones read. */
  unread: number;
}

const readerOf = (ctx: OutlineContext) => (filePath: string): readonly string[] | null => {
  const file = ctx.readFile(filePath);
  return file.state === 'current' ? file.lines : null;
};

const TS_LANGUAGES = new Set(['typescript', 'tsx', 'javascript', 'jsx']);

/** Every place that calls one of `definitions`, each credited to one of them or to none. */
export function findCallers(ctx: OutlineContext, definitions: readonly Node[]): FoundCallers {
  const { cg, isTest } = ctx;
  const readLines = readerOf(ctx);
  const inTest = (site: Site) => isTest(site.owner ?? ({ id: `${site.filePath}:${site.line}`, filePath: site.filePath, startLine: site.line } as Node));
  const sameName = cg.getNodesByName(definitions[0]!.name);
  const incoming = groupBy(cg.getIncomingEdgesTo(sameName.map((node) => node.id), CALL_KINDS), (edge) => edge.target);

  const unlinked = cg.getUnlinkedReferencesNamed(definitions[0]!.name, MAX_UNLINKED);
  const writers = cg.getNodesByIds([...new Set(unlinked.refs.map((ref) => ref.fromNodeId))]);
  const unplaced = new Map<Site, string>();
  for (const ref of unlinked.refs) {
    const from = writers.get(ref.fromNodeId);
    const filePath = ref.filePath ?? from?.filePath;
    if (!filePath || !from || isConfigNode(from)) continue;
    const site = { filePath, line: ref.line, owner: from.kind === 'file' ? null : from, guess: true, named: false };
    unplaced.set(site, writtenOnLine(ref, definitions[0]!.name, readLines(filePath)?.[ref.line - 1]));
  }

  const receiversById = new Map(sameName.map((node) => [node.id, receiversOf(incoming.get(node.id) ?? [])]));
  const definitionsByReceiver = new Map<string, number>();
  for (const words of receiversById.values()) for (const word of words) definitionsByReceiver.set(word, (definitionsByReceiver.get(word) ?? 0) + 1);
  const mentions: ReferenceReadOptions['mentions'] = new Map();

  // Bounded on-demand TS/JS field-chain resolution (`app.cursor.reset()`, `this.app.cursor.reset()`).
  const fieldChainBudget = createFieldChainBudget();
  const hasTsMethod = definitions.some((d) => d.kind === 'method' && TS_LANGUAGES.has(d.language));
  const fieldChainHits = new Map<string, Site[]>();
  if (hasTsMethod && unplaced.size > 0) {
    for (const [site, written] of [...unplaced]) {
      if (fieldChainBudget.refsRemaining <= 0) break;
      const matched = resolveTsFieldChainTarget(cg, site.filePath, site.line, written, definitions, readLines, fieldChainBudget);
      if (!matched) continue;
      const hits = fieldChainHits.get(matched.id) ?? [];
      hits.push({ ...site, guess: false });
      fieldChainHits.set(matched.id, hits);
      unplaced.delete(site);
    }
  }

  const sitesOf = (def: Node): { sites: Site[]; imported: string[] } => {
    // An overridden definition may go by another name (a constructor's), whose mentions are its own.
    const found = collectReferenceSites(cg, def, { readLines, unlinkedLimit: 0, maxScannedFiles: 200, mentions: def.name === definitions[0]!.name ? mentions : undefined }).sites
      .filter((site) => !(site.owner && isConfigNode(site.owner)));
    const isImport = (site: ReferenceSite) => site.relation === 'imports' || site.relation === 'exports';
    const sites = found.filter((site) => !isImport(site)).map((site): Site => {
      const line = site.line || (site.owner?.startLine ?? 1);
      let guess = site.edge ? isGuess(site.edge) : true;
      // Upgrade a heuristic TS field-chain edge to confident only when on-demand resolution proves this exact target.
      if (guess && hasTsMethod && site.edge && fieldChainBudget.refsRemaining > 0) {
        const refName = typeof site.edge.metadata?.refName === 'string' ? site.edge.metadata.refName : '';
        if (receiverOf(refName) !== null || site.edge.column !== undefined) {
          const sourceLine = readLines(site.filePath)?.[line - 1];
          const written = writtenOnLine(
            { fromNodeId: site.edge.source, referenceName: refName, referenceKind: 'calls', line, column: site.edge.column ?? 0, filePath: site.filePath, language: def.language },
            def.name,
            sourceLine,
          );
          const matched = resolveTsFieldChainTarget(cg, site.filePath, line, written, definitions, readLines, fieldChainBudget);
          if (matched?.id === def.id) guess = false;
        }
      }
      return {
        filePath: site.filePath,
        line,
        owner: site.owner?.kind === 'file' ? null : site.owner,
        // Without a link only the wording says so, and two packages can both be called `subtle`.
        guess,
        confidence: confidenceOf(site.edge),
        named: site.relation !== 'calls' && site.relation !== 'instantiates',
      };
    });
    const byKey = new Map(sites.map((site) => [`${site.filePath}:${site.line}`, site]));
    for (const site of fieldChainHits.get(def.id) ?? []) {
      const key = `${site.filePath}:${site.line}`;
      const existing = byKey.get(key);
      if (existing) {
        existing.guess = false;
      } else {
        sites.push(site);
        byKey.set(key, site);
      }
    }
    const placed = new Set(byKey.keys());
    // A call the resolver gave up on, on a receiver it tied to this definition elsewhere and to no other one.
    const receivers = new Set([...(receiversById.get(def.id) ?? [])].filter((word) => definitionsByReceiver.get(word) === 1));
    for (const [site, written] of unplaced) {
      const isPlaced = placed.has(`${site.filePath}:${site.line}`);
      if (!isPlaced && !receivers.has(receiverOf(written) ?? '')) continue;
      if (!isPlaced) sites.push(site);
      placed.add(`${site.filePath}:${site.line}`);
      unplaced.delete(site);
    }
    const held = new Set(sites.map((site) => site.filePath));
    return { sites: sites.map((site) => withInner(site, readLines(site.filePath))), imported: [...new Set(found.filter(isImport).map((site) => site.filePath))].filter((file) => !held.has(file) && file !== def.filePath) };
  };

  const sections = definitions.slice(0, MAX_DEFINITIONS).map((def): Section => {
    const { sites, imported } = sitesOf(def);
    return { def, sites: sites.filter((site) => !inTest(site)), testSites: sites.filter(inTest), importedOnly: imported, inherited: [] };
  });
  if (sections.length <= SECTIONS_WITHOUT_CALLERS) {
    for (const section of sections) section.inherited = overridden(cg, section.def).map((base) => ({ base, sites: sitesOf(base).sites.filter((site) => !inTest(site)) }));
  }
  return { sections, loose: [...unplaced].filter(([site]) => !inTest(site)).map(([site, written]) => [withInner(site, readLines(site.filePath)), written]), unread: Math.max(0, unlinked.total - unlinked.refs.length) };
}

export function renderCallers(ctx: OutlineContext, targets: CallerTargets): { text: string; files: string[] } {
  const { definitions } = targets;
  const readLines = readerOf(ctx);
  const { sections: read, loose, unread } = findCallers(ctx, definitions);
  const called = read.filter((section) => section.sites.length > 0).sort((a, b) => b.sites.length - a.sites.length);
  const sections = read.length <= SECTIONS_WITHOUT_CALLERS || called.length === 0 ? read.slice(0, SECTIONS_WITHOUT_CALLERS) : called;
  const others = read.filter((section) => !sections.includes(section));
  const placesOf = (all: readonly Section[]) => all.map(({ def }) => `${shortName(def)} ${def.filePath}:${def.startLine}`);
  const onlyInTests = others.filter((section) => section.testSites.length > 0);
  const uncalled = others.filter((section) => section.testSites.length === 0);

  const out: string[] = [];
  const room = ctx.maxChars - CLOSING_CHARS - MOVED_RESERVE_CHARS;
  let used = 0;
  const leftOut: Site[] = [];
  const unnamed: Section[] = [];
  const add = (line: string): boolean => {
    if (used + line.length + 1 > room) return false;
    used += line.length + 1;
    out.push(line);
    return true;
  };
  const addSites = (sites: readonly Site[]) => {
    for (const [, inFile] of groupBy([...sites].sort(byPlace), (site) => site.filePath)) {
      // A single busy file can use the remaining answer budget. Keep the
      // smaller per-file limit for follow-up callers and grep hints.
      const available = room - used - 1;
      const line = fileLines(inFile, available > 100 ? available : undefined)[0]!;
      if (!add(line)) leftOut.push(...inFile);
    }
  };

  if (targets.ownerNotFound) add(`No \`${targets.name}\` in the index. A guess: these are the definitions of \`${definitions[0]!.name}\`.`);
  else if (definitions.length > SECTIONS_WITHOUT_CALLERS) add(`${definitions.length} definitions of \`${targets.name}\`; name its class to get one.`);
  for (const section of sections) {
    const { def, sites, testSites, importedOnly, inherited } = section;
    const line = readLines(def.filePath)?.[def.startLine - 1]?.trim();
    const listed = sites.length > 0 ? sites : testSites;
    const named = listed.filter(site => site.named).length;
    const counts = named
      ? `${plural(listed.length - named, 'call site')}, ${plural(named, 'non-call reference')}`
      : `Called from ${plural(listed.length, 'place')}`;
    const headed = add(`${out.length > 0 ? '\n' : ''}${clip(`${shortName(def)} — ${def.filePath}:${def.startLine}-${def.endLine}${line ? `  ${line}` : ''}`, 300)}\n${listed.length === 0 ? 'No call in the index is tied to it.'
      : `${counts} in ${plural(new Set(listed.map((site) => site.filePath)).size, 'file')}${sites.length === 0 ? ', all in tests' : ''}:`}`);
    // Without its heading, a place would read as a call of the definition above.
    if (!headed) {
      unnamed.push(section);
      leftOut.push(...listed);
      continue;
    }
    addSites(listed);
    if (sites.length > 0 && testSites.length > 0) {
      const byFile = groupBy(testSites, (site) => site.filePath);
      const entries = [...byFile].map(([file, calls]) => {
        const names = new Set(calls.flatMap(({ owner }) => owner ? [owner.name] : []));
        return names.size ? `${file} (${[...names].join(', ')})` : file;
      });
      const label = `Tests, ${plural(testSites.length, 'place')}`;
      const detailed = `${label} — ${entries.join(' | ')}`;
      const showNames = detailed.length <= 500 && detailed.length < room - used;
      if (!add(showNames ? detailed : listLine(label, [...byFile.keys()], 300))) leftOut.push(...testSites);
    }
    if (importedOnly.length > 0) add(listLine('Imported, with no call found', importedOnly, 300));
    for (const { base, sites: through } of inherited) {
      if (through.length === 0) continue;
      if (add(`It overrides ${shortName(base)} ${base.filePath}:${base.startLine}; calls tied to that may land here:`)) addSites(through);
      else leftOut.push(...through);
    }
  }
  // A test-only definition can share a name with several production methods.
  for (const { def, testSites } of onlyInTests) {
    if (add(`\n${shortName(def)} — ${def.filePath}:${def.startLine}, all in tests:`)) addSites(testSites);
    else leftOut.push(...testSites);
  }
  const nextLevelCut = sections.length === 1 && !nextCallers(ctx, sections[0]!.sites).every(add);

  const everySite = read.flatMap((section) => [...section.sites, ...section.inherited.flatMap((i) => i.sites)]);
  const closing = [
    uncalled.length > 0 ? listLine(`No call tied to (${uncalled.length})`, placesOf(uncalled), 300) : '',
    definitions.length > MAX_DEFINITIONS ? `Incomplete: ${definitions.length - MAX_DEFINITIONS} more definitions were not read.` : '',
    leftOut.length > 0 ? listLine(`Incomplete: ${plural(leftOut.length, 'place')} not listed, for size`,
      [...groupBy(leftOut, (site) => site.filePath)].map(([file, all]) => `${file} (${all.length})`), 200) : '',
    unnamed.length > 0 ? listLine(`Definitions with no list, for size (${unnamed.length})`, placesOf(unnamed), 200) : '',
    nextLevelCut ? 'Incomplete: who calls those is cut, for size.' : '',
    loose.length + unread > 0 ? listLine(`May or may not be it, the index cannot tell, tests left out (${loose.length}${unread > 0 ? ` of the first ${MAX_UNLINKED} read, ${unread} more` : ''})`,
      [...groupBy(loose, ([, written]) => (/^[\p{L}\p{N}_$.:?!>-]+$/u.test(written) ? `${clip(written, 60)} ` : ''))]
        .map(([written, all]) => {
          const [first] = all[0]!;
          const names = new Set(all.flatMap(([site]) => site.owner ? [site.owner.name] : []));
          return `${written}${first.filePath}:${first.line}${all.length > 1 ? ` +${all.length - 1}` : ''}${names.size ? ` (${[...names].join(', ')})` : ''}`;
        }), 400) : '',
    legend(everySite),
  ].filter(Boolean);
  const files = [...new Set([...definitions, ...everySite, ...read.flatMap((s) => s.testSites), ...loose.map(([site]) => site)].map((at) => at.filePath))]
    .filter((file) => out.some((line) => line.includes(file)) || closing.some((line) => line.includes(file)));
  const moved = filesChangedSinceIndexed(ctx.cg, files);
  if (moved.length > 0) closing.push(listLine('Changed since they were indexed, so lines given in them may have moved', moved, MOVED_RESERVE_CHARS));
  return { text: `${out.join('\n')}\n\n${closing.join('\n')}`, files };
}

function legend(sites: readonly Site[]): string {
  return [
    'Function:line for indexed callers.',
    sites.some((site) => site.guess) ? '~ = a guess, from how the call is written.' : '',
    sites.some((site) => site.named) ? '* = named there, not called.' : '',
  ].filter(Boolean).join(' ');
}

/** The methods above it that `def` overrides, nearest first. */
function overridden(cg: CodeGraph, def: Node): Node[] {
  const container = memberContainer(cg, def);
  const ancestors = container ? buildTypeHierarchy(cg, container, { overrides: false })?.ancestors ?? [] : [];
  return ancestors.flatMap(({ node }) => cg.getChildren(node.id).filter((child) => child.name === def.name && CALLABLE_KINDS.has(child.kind))).slice(0, 3);
}

/** The functions `sites` stand in, each with the places that call it, when there are few enough callers to follow. */
export function callersOfCallers(ctx: OutlineContext, sites: readonly Site[]): Array<{ caller: Node; sites: Site[]; unplaced: number }> {
  const callers = [...new Map(sites.flatMap((site) => (site.owner && !site.inner && CALLABLE_KINDS.has(site.owner.kind) ? [[site.owner.id, site.owner] as const] : []))).values()];
  if (callers.length === 0 || callers.length > MAX_CALLERS_FOLLOWED) return [];
  const { cg, isTest } = ctx;
  const readLines = readerOf(ctx);
  return callers.map((caller) => {
    const calls = collectReferenceSites(cg, caller, { readLines, unlinkedLimit: MAX_UNPLACED_READ, maxScannedFiles: 0 });
    // A call in a test's callback has no owner, so its file has to say what it is.
    const outside = (owner: Node | null | undefined, filePath: string, line: number) => {
      const from = owner ?? ({ id: `${filePath}:${line}`, filePath, startLine: line, language: cg.getFile(filePath)?.language } as Node);
      return from.id !== caller.id && !isConfigNode(from) && !isTest(from);
    };
    const sources = cg.getNodesByIds([...new Set(calls.unlinked.map((ref) => ref.fromNodeId))]);
    return {
      caller,
      sites: calls.sites.filter((site) => (site.relation === 'calls' || site.relation === 'instantiates') && outside(site.owner, site.filePath, site.line)).map((site) => withInner({
        filePath: site.filePath,
        line: site.line || (site.owner?.startLine ?? 1),
        owner: site.owner?.kind === 'file' ? null : site.owner,
        guess: site.edge ? isGuess(site.edge) : true,
        confidence: confidenceOf(site.edge),
        named: false,
      }, readLines(site.filePath))),
      unplaced: calls.unlinked.filter((ref) => ref.referenceKind === 'calls' && sources.has(ref.fromNodeId) && outside(sources.get(ref.fromNodeId), ref.filePath ?? '', ref.line)).length,
    };
  });
}

/** The calls one level up that the index could not tie to any definition, by name. */
export function unplacedLine(levels: ReadonlyArray<{ caller: Node; unplaced: number }>): string {
  const names = new Map(levels.filter(({ unplaced }) => unplaced > 0).map(({ caller, unplaced }) => [caller.name, unplaced]));
  return names.size === 0 ? '' : `Calls the index cannot place, which may be of those too: ${[...names].map(([name, count]) => `${clip(name, 60)} ${count}${count >= MAX_UNPLACED_READ ? '+' : ''}`).join(', ')}.`;
}

/** One level further up, when that is short. */
function nextCallers(ctx: OutlineContext, direct: readonly Site[]): string[] {
  const found = callersOfCallers(ctx, direct);
  const total = found.flatMap(({ sites }) => sites).length;
  if (total === 0) return [];
  if (total > MAX_NEXT_CALLERS) return [`\nThose callers are themselves called from ${total} places; ask about one of them.`];
  const lines = found.flatMap(({ caller, sites }) => (sites.length > 0 ? [`${shortName(caller)} ←`, ...fileLines(sites).map((line) => `  ${line}`)] : []));
  return ['\nWho calls those (tests left out):', ...lines, unplacedLine(found)].filter(Boolean);
}
