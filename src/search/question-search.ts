/**
 * Finds the definitions a question asked in words is about ("where is the
 * installed-apps override undone?"), from what the index already holds.
 *
 * Each word is looked for in a definition's name, its docstring or signature,
 * the names it uses, and its file's path. A word that few definitions match
 * counts for more. A definition also gets part of its file's score, so one that
 * matches half the question in a file about the other half still ranks.
 */
import type { DefinitionRow, QueryBuilder } from '../db/queries';
import type { Node, NodeKind } from '../types';
import { splitIdentifierSegments } from './identifier-segments';
import { CONFIG_LEAF_LANGUAGES } from '../utils';
import { isTestFile, splitAtCjkSwitches } from './query-utils';

const KINDS: readonly NodeKind[] = [
  'function', 'method', 'component', 'class', 'struct', 'interface', 'trait', 'protocol', 'enum', 'union', 'type_alias', 'constant', 'variable',
];

/** What a word is worth by where it matched. */
const IN_NAME = 1;
const IN_PATH = 0.5;
const IN_USED_NAME = 0.35;
const IN_DESCRIPTION = 0.3;
/** The part of its file's score a definition gets. */
const FILE_SHARE = 0.3;
/** Test and generated code rank below the code they stand for, and still answer when nothing else does. */
const SECONDARY_FACTOR = 0.3;

const MAX_WORDS = 16;
/**
 * Rows read for one word's uses or descriptions. A word with more says little
 * about any one definition, and on a large index reading them all takes seconds.
 */
const COMMON_WORD_ROWS = 2000;
/** Parts of a path that are compared: the file's name and its nearest folders. */
const PATH_SEGMENTS = 6;

const NOT_ASKED_FOR = new Set((
  'a an the of to in on for and or is are be as at by with from that this it its if when where which who what how '
  + 'not no any all each into than then so such only also can may will should must do does done has have had was were '
  + 'been one two given return returns returned get gets set sets used uses use using whether same other new between'
).split(' '));

const SUFFIXES = ['ations', 'ation', 'ings', 'ing', 'ers', 'ies', 'ed', 'es', 'er', 's', 'e'];

/** `word` without its English ending: `rendering`, `renders` and `renderer` are all `render`. */
function stem(word: string): string {
  const suffix = SUFFIXES.find((s) => word.endsWith(s) && word.length - s.length >= 3);
  const base = suffix ? word.slice(0, -suffix.length) : word;
  return base.length > 4 && base.at(-1) === base.at(-2) ? base.slice(0, -1) : base;
}

/** The words of a question that say something about code, in small letters. */
function questionWords(question: string): string[] {
  const words = (question.match(/[\p{L}\p{N}]+/gu) ?? []).flatMap(splitAtCjkSwitches).flatMap(splitIdentifierSegments);
  return [...new Set(words.filter((word) => !NOT_ASKED_FOR.has(word)))].slice(0, MAX_WORDS);
}

/** For each stem, the files with it in the end of their path. */
function filesByStem(paths: readonly string[], stems: readonly string[]): Map<string, string[]> {
  const files = new Map<string, string[]>(stems.map((word) => [word, []]));
  for (const path of paths) {
    const segments = path.replace(/\.\w+$/, '').split('/').flatMap(splitIdentifierSegments).slice(-PATH_SEGMENTS);
    for (const word of new Set(segments.map(stem))) files.get(word)?.push(path);
  }
  return files;
}

/** Test code by its file, or by a name that says it is there for tests. */
const isForTests = (row: DefinitionRow) => isTestFile(row.filePath) || /ForTest(s|ing)?$|_for_tests?$/.test(row.name);

const raise = (scores: Map<string, number>, key: string, value: number) => {
  if ((scores.get(key) ?? 0) < value) scores.set(key, value);
};
const add = (scores: Map<string, number>, key: string, value: number) => {
  scores.set(key, (scores.get(key) ?? 0) + value);
};

/** The definitions that best match `question`, best first. Empty when none of its words is in the index. */
export function findForQuestion(queries: QueryBuilder, question: string, limit: number): Node[] {
  const stems = [...new Set(questionWords(question).map(stem))];
  if (stems.length === 0) return [];
  const total = queries.countDefinitions(KINDS);
  const pathMatches = filesByStem(queries.getAllFilePaths(), stems);
  const rows = new Map<string, DefinitionRow>();
  const scores = new Map<string, number>();
  const fileScores = new Map<string, number>();

  for (const word of stems) {
    const matched = new Map<string, number>();
    const collect = (found: DefinitionRow[], worth: number) => {
      for (const row of found) {
        if (CONFIG_LEAF_LANGUAGES.has(row.language)) continue; // its line holds a config value (#383)
        rows.set(row.id, row);
        raise(matched, row.id, worth);
      }
    };
    const names = [...new Set(
      queries.getNamesWithSegmentPrefix(word).filter((r) => stem(r.segment) === word).map((r) => r.name),
    )];
    collect(queries.getDefinitionsNamed(names, KINDS), IN_NAME);
    let unread = 0;
    const collectUnlessCommon = (found: DefinitionRow[], worth: number) => {
      if (found.length < COMMON_WORD_ROWS) collect(found, worth);
      else unread += found.length;
    };
    collectUnlessCommon(queries.getDefinitionsUsing(names, KINDS, COMMON_WORD_ROWS), IN_USED_NAME);
    collectUnlessCommon(queries.getDefinitionsDescribedBy(word, KINDS, COMMON_WORD_ROWS), IN_DESCRIPTION);
    if (matched.size === 0) continue;

    const rarity = Math.log(1 + total / (matched.size + unread + 0.5));
    const files = new Map<string, number>();
    for (const [id, worth] of matched) {
      add(scores, id, worth * rarity);
      raise(files, rows.get(id)!.filePath, worth);
    }
    for (const file of pathMatches.get(word)!) raise(files, file, IN_PATH);
    for (const [file, worth] of files) add(fileScores, file, worth * rarity);
  }

  const isGenerated = queries.generatedPredicateFor(new Set([...rows.values()].map((row) => row.filePath)));
  const ranked = [...scores].map(([id, score]) => {
    const row = rows.get(id)!;
    const withFile = score + FILE_SHARE * (fileScores.get(row.filePath) ?? 0);
    return { id, score: isForTests(row) || isGenerated(row.filePath) ? withFile * SECONDARY_FACTOR : withFile };
  });
  ranked.sort((a, b) => b.score - a.score || (a.id < b.id ? -1 : 1));
  const top = ranked.slice(0, limit).map((r) => r.id);
  const nodes = queries.getNodesByIds(top);
  return top.flatMap((id) => nodes.get(id) ?? []);
}

/** Fields of settings-style objects named with two or more of the question's words; they have no node to rank (#3408). */
export function findFieldsForQuestion(queries: QueryBuilder, question: string, limit: number): Node[] {
  return queries.findObjectMembersHoldingTwo(questionWords(question), { limit }).map((result) => result.node);
}
