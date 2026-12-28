/**
 * Whether a question is about the project as a whole ("project architecture
 * overview", "where do I start"), which `nervura_explore` answers with a map.
 *
 * A question about specific code must never be taken for one, so every word has
 * to be on a short list here, and one unknown word ("auth architecture") is
 * enough to leave the question to the other answers. English only.
 */
import { splitIdentifierSegments } from './identifier-segments';

export interface AskedProject {
  /** The name of the folder the project is in. */
  folderName: string;
  /** Whether the index holds a definition with exactly this name. */
  defines(name: string): boolean;
}

/** Words that ask, or that say how much is wanted. They name nothing. */
const ASKING = new Set((
  'a an the of to in on for and or with from at about is are do does did can could should would i we you me us my our '
  + 'what whats which how where give show tell explain describe draw list get find see understand need want have has '
  + 'this that it its there here all each every between together main key major important overall general high top level '
  + 'big picture quick short brief simple basic please first read reading looking look new whole entire'
).split(' '));

/** Words for the project, for its parts and for their arrangement. */
const SUBJECT = new Set((
  'project codebase repo repository monorepo code app application program software system '
  + 'architecture architectural overview organised organized organisation organization structure structured layout laid out '
  + 'entry point points entrypoint entrypoints map tour summary design start started begin work works do '
  + 'module modules folder folders directory directories component components package packages part parts area areas '
  + 'fit connect connected connects built set up put'
).split(' '));

const PROJECT = '(?:project|codebase|repo|repository|monorepo)';
const PROGRAM = `(?:${PROJECT}|code|app|application|program|software|system)`;
const PARTS = '(?:modules|folders|directories|components|packages|parts|areas)';

/** What makes a question of known words a broad one. */
const BROAD = [
  /\barchitectur(?:e|al)\b/,
  /\boverview\b/,
  /\borgani[sz]ed\b/,
  /\bentry ?points?\b/,
  new RegExp(`\\b(?:main|key|major|important|top level) ${PARTS}\\b`),
  new RegExp(`\\b(?:${PROJECT}|code) map\\b`),
  new RegExp(`\\b(?:${PROGRAM}|folder|directory|module|package) structure\\b`),
  /\b(?:folder|directory|code) layout\b/,
  new RegExp(`\\b${PROJECT}\\b.*\\b(?:structured?|layout|laid out|organi[sz]ation|map|tour|design|${PARTS})\\b`),
  new RegExp(`\\b(?:structure|layout|organi[sz]ation|map|tour|summary|design|${PARTS})\\b.*\\b${PROJECT}\\b`),
  new RegExp(`\\bhow (?:does|do) (?:this|the|our|my) (?:whole |entire )?${PROGRAM} work\\b`),
  new RegExp(`\\bwhat (?:is|does) (?:this|the|our|my) ${PROJECT}(?: do| about)?$`),
  /\bwhere (?:do|should|can|could|to)(?: i| we| you)? (?:start|begin)\b/,
  new RegExp(`\\bwhere does (?:this|the|our|my) ${PROJECT} (?:start|begin)\\b`),
];

/**
 * A question that opens by saying it wants the project ("project overview:
 * main entry point, crates"). After that opening these ordinary kinds of parts
 * name no code, and neither does the project's own name.
 */
const OPENS_BROAD = new RegExp(`^\\s*(?:${PROJECT} (?:architecture )?overview|overview of (?:the|this) ${PROJECT}(?: architecture)?)\\s*[:,]`, 'i');
const KINDS = new Set((
  'crate crates layer layers core root library libraries service services controller controllers route routes handler handlers '
  + 'model models entity entities repositories view views command commands class classes type types'
).split(' '));

/** Beside one of these, the project's own name stands for the project. */
const TAKES_A_PROJECT_NAME = /\b(?:architecture|overview|organi[sz]ed|structured?)\b/;

/** Punctuation that belongs to code: `a_b`, `a.b`, `a/b`, `a::b`, `f()`. */
const WRITTEN_AS_CODE = /[_#$@<>{}()[\]=\\`*]|[^\s][./:][^\s]/;

/** Small words that carry no name. */
const FILLER = new Set('a an the of to in on for and or with from at about is are do does did this that it its me my our us i we you please'.split(' '));

/**
 * A word that asks, standing where a name would: `main` in "overview of main",
 * `list` in "list architecture". Not `list` in "list the main modules".
 */
function standsForAName(words: readonly string[], defines: AskedProject['defines']): boolean {
  if (words.filter((word) => !FILLER.has(word)).length > 2) return false;
  return words.some((word, i) => ASKING.has(word) && !FILLER.has(word) && !FILLER.has(words[i + 1] ?? '') && defines(word));
}

/** The ways a definition could be named with these words. */
function namesFor(words: readonly string[]): string[] {
  const capital = words.map((word) => word[0]!.toUpperCase() + word.slice(1));
  return [...new Set([
    words.join(''), words.join('_'), words.join('-'), words.join('_').toUpperCase(),
    capital.join(''), words[0]! + capital.slice(1).join(''),
  ])];
}

/** A capital inside a sentence names something; a title has one on every word. */
function namesSomething(written: readonly string[], projectName: string): boolean {
  const rest = written.slice(1).filter((word) => word.toLowerCase() !== projectName);
  const capitals = rest.filter((word) => /^\p{Lu}/u.test(word) && word !== 'I');
  const words = rest.filter((word) => word !== 'I' && !ASKING.has(word));
  return capitals.length > 0 && (capitals.length < words.length || /^\p{Ll}/u.test(written[0]!));
}

export function isBroadQuestion(query: string, project: AskedProject): boolean {
  if (WRITTEN_AS_CODE.test(query)) return false;
  const written = query.replace(/['’]s\b/g, 's').match(/[\p{L}\p{N}\p{M}]+/gu) ?? [];
  if (written.length === 0) return false;
  const projectName = project.folderName.toLowerCase();
  if (written.some((word) => splitIdentifierSegments(word).length > 1) || namesSomething(written, projectName)) return false;

  let words = written.map((word) => word.toLowerCase());
  const opensBroad = OPENS_BROAD.test(query);
  const known = (word: string) => ASKING.has(word) || SUBJECT.has(word) || (opensBroad && KINDS.has(word));
  if (!known(projectName) && words.includes(projectName)) {
    if (!opensBroad && (!TAKES_A_PROJECT_NAME.test(words.join(' ')) || namesFor([projectName]).some((name) => project.defines(name)))) return false;
    words = words.map((word) => (word === projectName ? 'project' : word));
  }
  if (!words.every(known)) return false;
  const text = words.join(' ');
  if (!BROAD.some((pattern) => pattern.test(text))) return false;

  if (standsForAName(words, project.defines)) return false;
  const naming = words.filter((word) => !ASKING.has(word));
  return naming.length === 0 || naming.length > 3 || !namesFor(naming).some((name) => project.defines(name));
}
