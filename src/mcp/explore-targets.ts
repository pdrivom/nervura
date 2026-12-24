/**
 * Which definitions an outline answer is about (see explore-outline.ts): the
 * ones the query names and, when it is a question rather than a list of names,
 * the best matches for its words.
 */
import type CodeGraph from '../index';
import type { Edge, Node } from '../types';
import { meetsQueryWordFloor, splitAtCjkSwitches } from '../search/query-utils';
import { CONFIG_LEAF_LANGUAGES } from '../utils';
import { ANCHOR_KINDS, QUESTION_WORDS } from './explore-one-symbol';

/** Definitions shown for one name; the rest are listed by place. */
const SHOWN_PER_NAME = 3;
/** Definitions a question is answered with, and how many of them are found by its words at least. */
const QUESTION_DEFINITIONS = 6;
const QUESTION_MATCHES = 2;
/** Matches ranked for a question: past the shown ones they are listed in one line. */
const RANKED_MATCHES = 16;
const LISTED_FIELDS = 3;

export interface ExploreTargets {
  /** The definitions to outline, in order. */
  shown: Node[];
  /** Those of them the query names, as opposed to found by its words. */
  named: Node[];
  /** Further matches for the question's words. */
  alsoMatching: Node[];
  /** Definitions of the names asked for that are not shown. */
  elsewhere: Node[];
  /** Names written like code that have no definition in the index. */
  undefinedNames: string[];
  /** Config keys asked for: never shown, because their line holds the value (#383). */
  configKeys: string[];
}

export interface AskedName {
  token: string;
  definitions: Node[];
  /** Could only be code: `save_base`, `getUser`, `sha256`, or `App.run` where an `App` has a `run`. */
  isCode: boolean;
  /** Code if the index says so: the above, a capital (`Router`) or any qualified name. */
  mayBeCode: boolean;
}

const ONLY_CODE = /_|\p{Ll}\p{Lu}|\p{L}\p{N}|\p{Lu}{2}\p{Ll}/u;

/**
 * Whether a node's file may hold config values. Such a file is never named or
 * read here: a key's line is `key = <secret>` (#383).
 */
export const isConfigNode = (node: Node): boolean => CONFIG_LEAF_LANGUAGES.has(node.language);

const uniqueNodes = (nodes: readonly Node[]): Node[] => [...new Map(nodes.map((node) => [node.id, node])).values()];

/** What a name defines. */
function definitionsOf(cg: CodeGraph, name: string): Node[] {
  const all = cg.getNodesByName(name).filter((node) => ANCHOR_KINDS.has(node.kind));
  if (all.length > 0 || !ONLY_CODE.test(name)) return all;
  // A field of a settings object is in the index without a node of its own (#3408).
  return cg.findObjectMembers(name, { limit: SHOWN_PER_NAME }).map((r) => r.node).filter((node) => node.name === name);
}

const belongsTo = (node: Node, owner: string): boolean =>
  node.qualifiedName.split(/::|[.#/]/).includes(owner) || node.filePath.includes(`${owner}.`);

export function askedNames(cg: CodeGraph, query: string): AskedName[] {
  const tokens = query.split(/[^\p{L}\p{N}\p{M}_$.:#]+/u)
    .flatMap(splitAtCjkSwitches)
    .map((token) => token.replace(/^[.:#]+|[.:#]+$/g, ''));
  return [...new Set(tokens)].flatMap((token) => {
    const parts = token.split(/::|[.#]/).filter(Boolean);
    const name = parts.at(-1);
    const owner = parts.at(-2);
    if (!name || !meetsQueryWordFloor(name) || QUESTION_WORDS.has(token)) return [];
    const all = definitionsOf(cg, name);
    // `Where` opens a question; `User` is a name when the index has one.
    if (all.length === 0 && QUESTION_WORDS.has(token.toLowerCase())) return [];
    const owned = owner === undefined ? [] : all.filter((node) => belongsTo(node, owner));
    const isCode = owned.length > 0 || ONLY_CODE.test(name);
    return [{
      token,
      definitions: owned.length > 0 ? owned : all,
      isCode,
      mayBeCode: isCode || owner !== undefined || /\p{Lu}/u.test(name),
    }];
  });
}

/**
 * The definitions that belong with the others asked for: in one file with
 * another name asked for, joined to one by an edge, or called by such a
 * definition of the same name (a method that wraps the function it is named after).
 */
function linkedDefinitions(cg: CodeGraph, names: readonly AskedName[]): Set<string> {
  const nameOf = new Map(names.flatMap((n) => n.definitions.map((node) => [node.id, node.name] as const)));
  const linked = new Set<string>();
  const edges = cg.getOutgoingEdgesFrom([...nameOf.keys()]).filter((edge) => nameOf.has(edge.target));
  const sameName = (edge: Edge) => nameOf.get(edge.source) === nameOf.get(edge.target);
  for (const edge of edges) if (!sameName(edge)) linked.add(edge.source).add(edge.target);
  const namesInFile = new Map<string, Set<string>>();
  const all = names.flatMap((n) => n.definitions);
  for (const node of all) namesInFile.set(node.filePath, (namesInFile.get(node.filePath) ?? new Set()).add(node.name));
  for (const node of all) if (namesInFile.get(node.filePath)!.size > 1) linked.add(node.id);
  const wrapped = edges.filter((edge) => sameName(edge) && linked.has(edge.source)).map((edge) => edge.target);
  for (const id of wrapped) linked.add(id);
  return linked;
}

/** Hand-written code before tests and generated code, then what is used most. */
function byImportance(cg: CodeGraph, nodes: readonly Node[], isTest: (node: Node) => boolean): Node[] {
  const uses = cg.getFanIn(nodes.map((node) => node.id));
  const isGenerated = cg.generatedFilePredicate(nodes.map((node) => node.filePath));
  const isSecondary = (node: Node) => Number(isTest(node) || isGenerated(node.filePath));
  return [...nodes].sort((a, b) =>
    isSecondary(a) - isSecondary(b) || (uses.get(b.id) ?? 0) - (uses.get(a.id) ?? 0));
}

/** A query that is mostly names: each name's definitions, those linked to the other names first. */
function namedTargets(cg: CodeGraph, names: readonly AskedName[], isTest: (node: Node) => boolean) {
  const linked = linkedDefinitions(cg, names);
  const shown: Node[] = [];
  const elsewhere: Node[] = [];
  for (const { definitions, mayBeCode } of names) {
    const joined = definitions.filter((node) => linked.has(node.id) && !isTest(node));
    // A plain word with many definitions (`update`) is a word, unless one of them is part of what is asked.
    if (joined.length === 0 && !mayBeCode && definitions.length > SHOWN_PER_NAME) continue;
    const ranked = byImportance(cg, joined.length > 0 ? joined : definitions, isTest);
    shown.push(...ranked.slice(0, SHOWN_PER_NAME));
    elsewhere.push(...ranked.slice(SHOWN_PER_NAME), ...definitions.filter((node) => !ranked.includes(node)));
  }
  return { shown, named: shown, alsoMatching: [], elsewhere };
}

/** A question: the definitions of its code-shaped names, then the best matches for its words. */
function questionTargets(cg: CodeGraph, query: string, names: readonly AskedName[], isTest: (node: Node) => boolean) {
  const named: Node[] = [];
  const elsewhere: Node[] = [];
  for (const { definitions } of names.filter((n) => n.isCode)) {
    const own = definitions.filter((node) => !isTest(node));
    const chosen = own.length > 0 ? own : definitions;
    // With more definitions than that, the question's other words say which is meant.
    if (chosen.length <= SHOWN_PER_NAME) named.push(...chosen);
    else elsewhere.push(...chosen);
  }
  const matches = cg.findForQuestion(query, RANKED_MATCHES).filter((node) => !named.some((n) => n.id === node.id));
  const room = Math.max(QUESTION_MATCHES, QUESTION_DEFINITIONS - named.length);
  const shown = [...named, ...matches.slice(0, room)];
  const listed = new Set(matches.map((node) => node.id));
  const fields = cg.findFieldsForQuestion(query, LISTED_FIELDS).filter((node) => !isConfigNode(node));
  return { shown, named, alsoMatching: [...fields, ...matches.slice(room)], elsewhere: elsewhere.filter((node) => !listed.has(node.id)) };
}

/**
 * What `query` asks for, or null when it is one word or nothing in the index
 * matches it.
 */
export function exploreTargets(cg: CodeGraph, query: string, isTest: (node: Node) => boolean): ExploreTargets | null {
  if (!/\S\s+\S/.test(query)) return null;
  const asked = askedNames(cg, query);
  const configKeys = asked.filter((n) => n.definitions.some(isConfigNode)).map((n) => n.token);
  const names = asked.map((n) => ({ ...n, definitions: n.definitions.filter((node) => !isConfigNode(node)) }));
  const code = names.filter((n) => n.mayBeCode && n.definitions.length > 0);
  const targets = code.length >= 2 && code.length * 2 >= names.length
    ? namedTargets(cg, names, isTest)
    : questionTargets(cg, query, names, isTest);
  if (targets.shown.length === 0) return null;
  const undefinedNames = asked.filter((n) => (n.isCode || /[.:#]/.test(n.token)) && n.definitions.length === 0).map((n) => n.token);
  const shown = uniqueNodes(targets.shown);
  const elsewhere = uniqueNodes(targets.elsewhere).filter((node) => !shown.some((s) => s.id === node.id));
  return { ...targets, shown, elsewhere, undefinedNames, configKeys };
}
