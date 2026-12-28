/**
 * The facts of a one-screen map of a project: its main folders, what each says
 * it does, which others it uses, and where the program starts.
 *
 * Everything comes from the index or from a comment or README, named beside it.
 * A folder nothing describes is reported as that. Configuration files and
 * manifests are never read here: their lines hold values (#383).
 */
import * as fs from 'fs';
import * as path from 'path';
import type CodeGraph from '../index';
import { readSourceText } from '../file-limits';
import { isTestFile } from '../search/query-utils';
import type { Language, NodeKind } from '../types';
import { CONFIG_LEAF_LANGUAGES, validatePathWithinRoot } from '../utils';
import { isVendoredPath } from './dead-code';
import { filesThatRun } from './entry-files';
import { openingSentence, readmeSentence } from './file-description';
import { fileDrift } from './file-drift';
import { MAP_EDGE_KINDS, UNCERTAIN_BELOW, groupIntoModules, passThroughDirs } from './module-map';

/** A folder holding more than this part of the code is opened to show the folders in it. */
const OPENED_SHARE = 0.4;
/** A folder holding this much of the folder above it stands for it. */
const ONLY_CHILD_SHARE = 0.95;
const MAX_LEVELS = 3;
const MAX_USES = 3;
/** Links between two folders it takes to say one uses the other, in a project of some size. */
const MIN_LINKS = 3;
const SMALL_PROJECT_FILES = 500;
const NAMES_SHOWN = 3;
const LOOSE_SHOWN = 4;
const MAX_STARTS = 5;
/** A file reaching less than this part of what the widest start reaches is a helper script. */
const START_SHARE = 0.1;
const ROUTE_FILES_SHOWN = 3;
const ROUTES_SHARE = 0.005;
/** Most used definitions read to name what a folder is used for. */
const HUBS_READ = 1000;
/** Files of one folder whose opening comment is read, at most. */
const COMMENTS_READ = 12;

const MAIN_STEMS = ['index', 'main', 'lib', 'mod', '__init__', 'init', 'doc', 'package-info'];
const READMES = ['README.md', 'README.rst', 'README.txt', 'README', 'readme.md', 'Readme.md'];
/** Languages a program of which starts at a function named `main`. */
const MAIN_FUNCTION: ReadonlySet<Language> = new Set<Language>(['go', 'rust', 'c', 'cpp', 'java', 'kotlin', 'swift', 'csharp', 'dart', 'scala']);
/** Names people give the file a program starts from. */
const START_STEMS: ReadonlySet<string> = new Set(['main', '__main__', 'cli', 'manage', 'server', 'app', 'program']);
/** Any import runs a Python file from top to bottom; one meant to be run says so. */
const PYTHON_RUNS = /^if\s+__name__\s*==/m;
/** Files named like a start, and users of one, looked at in a very large project. */
const NAMED_STARTS_READ = 400;
/**
 * Above this many files two scans take seconds each. Starts are then found by
 * name and `main` function alone, and "most used" counts uses, not users.
 */
const LARGE_PROJECT_FILES = 5000;
const TEST_USERS_READ = 20;
const TEST_FOLDER = /test|spec|e2e|bench/i;
const NAMED_KINDS: ReadonlySet<NodeKind> = new Set<NodeKind>([
  'function', 'method', 'class', 'struct', 'interface', 'trait', 'protocol', 'enum', 'union', 'type_alias', 'component', 'constant', 'variable', 'module',
]);

export interface Description { text: string; source: string }

export interface MapFolder {
  /** Project-relative, with no slash at the end. */
  path: string;
  files: number;
  symbols: number;
  description: Description | null;
  /** Its most used definitions, for a folder with no description. */
  names: string[];
  /** Its largest files, when it has no such definition either. */
  fileNames: string[];
  /** Folders of this map it uses most, most links first. */
  uses: string[];
  /** Nothing links it to another folder, either way. */
  unlinked: boolean;
  /** The folders in it, when it holds a large part of the code. */
  inside: MapFolder[];
  /** For an opened folder: the files directly in it, most used first. */
  loose: { count: number; names: string[] } | null;
}

export interface MapStart { file: string; description: string | null }

export interface ProjectMap {
  files: number;
  about: Description | null;
  folders: MapFolder[];
  /** Files in the project's top folder. */
  loose: MapFolder['loose'];
  tests: Array<{ path: string; files: number }>;
  starts: MapStart[];
  routes: { count: number; files: string[] };
  /** The most used definitions of the project. */
  mostUsed: Array<{ name: string; file: string; line: number }>;
  uncertainLinks: number;
  /** Source files too large to index. */
  tooLarge: number;
}

interface MappedFile { path: string; symbols: number; language: Language; test: boolean; generated: boolean }
interface Folder { path: string; files: MappedFile[]; symbols: number; inside: Folder[]; loose: MappedFile[] | null }

const parentOf = (file: string) => (file.includes('/') ? file.slice(0, file.lastIndexOf('/')) : '');
const topOf = (file: string) => (file.includes('/') ? file.slice(0, file.indexOf('/')) : '');
const stemOf = (file: string) => path.posix.basename(file).replace(/\.[^.]*$/, '');
const symbolsOf = (files: readonly MappedFile[]) => files.reduce((sum, file) => sum + (file.generated ? 0 : file.symbols), 0);
const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** A file of settings, whose comments can hold a value as its lines do. */
const holdsSettings = (file: MappedFile) => CONFIG_LEAF_LANGUAGES.has(file.language) || /\.(?:xml|json|jsonc|toml|ini|env|tfvars|plist|config)$/i.test(file.path);

/** The folders directly under `root`, largest first, each opened if it holds much of the `total`. */
function foldersIn(files: readonly MappedFile[], root: string, total: number, passThrough: ReadonlySet<string>, level: number): { folders: Folder[]; loose: MappedFile[] } {
  const { moduleOf } = groupIntoModules(files.map((file) => file.path), root, 1, passThrough);
  const groups = new Map<string, MappedFile[]>();
  const loose: MappedFile[] = [];
  for (const file of files) {
    const module = moduleOf.get(file.path);
    // A file directly in `root` is grouped as `root` itself, or as its own module.
    if (!module || module.id === root || !file.path.startsWith(`${module.id}/`)) {
      loose.push(file);
      continue;
    }
    const group = groups.get(module.id);
    if (group) group.push(file);
    else groups.set(module.id, [file]);
  }
  const folders = [...groups].map(([folder, own]): Folder => {
    const symbols = symbolsOf(own);
    const opened = { path: folder, files: own, symbols, inside: [] as Folder[], loose: null as MappedFile[] | null };
    if (symbols <= total * OPENED_SHARE || level >= MAX_LEVELS) return opened;
    const inner = foldersIn(own, folder, total, passThrough, level + 1);
    const only = inner.folders[0];
    // `src/main/java/…` beside `src/main/resources`: the folder that has the code stands for the rest.
    if (only && inner.loose.length === 0 && only.symbols >= symbols * ONLY_CHILD_SHARE) {
      const again = foldersIn(own.filter((file) => file.path.startsWith(`${only.path}/`)), folder, total, passThrough, level).folders[0]!;
      return again;
    }
    return inner.folders.length === 0 ? opened : { ...opened, inside: inner.folders, loose: inner.loose };
  });
  folders.sort((a, b) => b.symbols - a.symbols || b.files.length - a.files.length || byText(a.path, b.path));
  return { folders, loose };
}

const flatten = (folders: readonly Folder[]): Folder[] => folders.flatMap((folder) => [folder, ...flatten(folder.inside)]);

/** Reads what the project says about itself; each file at most once. */
class Descriptions {
  private readonly byFile = new Map<string, string | null>();
  constructor(private readonly cg: CodeGraph, private readonly root: string) {}

  text(file: string): string | null {
    try {
      const absolute = validatePathWithinRoot(this.root, file);
      return absolute === null ? null : readSourceText(absolute);
    } catch {
      return null;
    }
  }

  /** The opening comment of an indexed file that has not changed since. */
  ofFile(file: string): string | null {
    let known = this.byFile.get(file);
    if (known === undefined) {
      const text = fileDrift(this.cg, file) === 'current' ? this.text(file) : null;
      known = text === null ? null : openingSentence(text);
      this.byFile.set(file, known);
    }
    return known;
  }

  ofReadme(folder: string): Description | null {
    for (const name of READMES) {
      const file = folder ? `${folder}/${name}` : name;
      // Never through a link: it could lead to a file of settings.
      if (!fs.lstatSync(path.join(this.root, file), { throwIfNoEntry: false })?.isFile()) continue;
      const text = this.text(file);
      const sentence = text === null ? null : readmeSentence(text);
      if (sentence) return { text: sentence, source: name };
    }
    return null;
  }

  ofFolder(folder: Folder): Description | null {
    const readable = folder.files.filter((file) => !file.test && !file.generated && !holdsSettings(file));
    const direct = readable.filter((file) => parentOf(file.path) === folder.path);
    const inSrc = readable.filter((file) => parentOf(file.path) === `${folder.path}/src`);
    const from = (files: readonly MappedFile[]): Description | null => {
      for (const file of files) {
        const text = this.ofFile(file.path);
        if (text) return { text, source: path.posix.basename(file.path) };
      }
      return null;
    };
    const mainFiles = [direct, inSrc].flatMap((files) => MAIN_STEMS.flatMap((stem) => files.filter((file) => stemOf(file.path) === stem)));
    const folderName = path.posix.basename(folder.path).toLowerCase();
    return from(mainFiles)
      ?? this.ofPackage(direct)
      ?? this.ofReadme(folder.path)
      ?? from(direct.filter((file) => stemOf(file.path).toLowerCase() === folderName))
      ?? (readable.length === 1 ? from(readable) : null);
  }

  /** A Go package's comment may open any of its files. */
  private ofPackage(files: readonly MappedFile[]): Description | null {
    for (const file of files.filter((f) => f.language === 'go').slice(0, COMMENTS_READ)) {
      const text = this.ofFile(file.path);
      if (text?.startsWith('Package ')) return { text, source: path.posix.basename(file.path) };
    }
    return null;
  }
}

/** TypeScript and JavaScript import each other, so they count as one language here. */
const family = (language: Language): string => (/^(?:tsx|javascript|jsx)$/.test(language) ? 'typescript' : language);

/** The language most of the folder's code is in. */
function mainLanguage(files: readonly MappedFile[]): string {
  const counts = new Map<string, number>();
  for (const file of files) {
    const language = family(file.language);
    counts.set(language, (counts.get(language) ?? 0) + file.symbols);
  }
  return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] ?? '';
}

/** Which folders of the map use which, and how many links were too uncertain to count. */
function linksBetween(cg: CodeGraph, files: readonly MappedFile[], folders: readonly Folder[]) {
  const deepest = [...folders].sort((a, b) => a.path.length - b.path.length);
  const folderOf = new Map<string, string>();
  for (const folder of deepest) for (const file of folder.files) folderOf.set(file.path, folder.path);
  for (const file of files) if (file.test) folderOf.delete(file.path);

  // Where a language's imports are in the index, only they count: any other
  // link can be a name that happens to match. Go's are not in it, so its links
  // rest on what its calls and types resolved to.
  const imports = cg.getFileLinks('imports', UNCERTAIN_BELOW);
  const language = new Map(folders.map((folder) => [folder.path, mainLanguage(folder.files)]));
  const between = (link: { source: string; target: string }) => {
    const [source, target] = [folderOf.get(link.source), folderOf.get(link.target)];
    return source !== undefined && target !== undefined && source !== target ? { source, target } : null;
  };
  const languageOf = new Map(files.map((file) => [file.path, family(file.language)]));
  const importing = new Set(imports.filter((link) => link.declared > 0).map((link) => languageOf.get(link.source)));
  const importless = [...folderOf].filter(([, folder]) => !importing.has(language.get(folder))).map(([file]) => file);
  const others = importless.length > 0 ? cg.getFileLinks({ files: importless, kinds: MAP_EDGE_KINDS }, UNCERTAIN_BELOW) : [];

  const counts = new Map<string, Map<string, number>>();
  const linked = new Set<string>();
  let uncertain = 0;
  const count = (link: { source: string; target: string; declared: number; uncertain: number }): void => {
    const ends = between(link);
    if (!ends) return;
    uncertain += link.uncertain;
    if (link.declared === 0) return;
    const { source, target } = ends;
    linked.add(source).add(target);
    // Everything uses the files directly in `src/`; saying so of each folder tells nothing.
    if (source.startsWith(`${target}/`) || target.startsWith(`${source}/`)) return;
    const from = counts.get(source) ?? new Map<string, number>();
    counts.set(source, from.set(target, (from.get(target) ?? 0) + link.declared));
  };
  for (const link of imports) if (importing.has(language.get(folderOf.get(link.source) ?? ''))) count(link);
  for (const link of others) count(link);
  const least = files.length < SMALL_PROJECT_FILES ? 1 : MIN_LINKS;
  const uses = (folder: string) => [...(counts.get(folder) ?? [])]
    .filter(([, links]) => links >= least)
    .sort((a, b) => b[1] - a[1] || byText(a[0], b[0]))
    .slice(0, MAX_USES)
    .map(([target]) => target);
  return { uses, linked, uncertain };
}

/** Files the program starts from: a `main` function's, and those that run and that nothing else uses. */
function startsOf(cg: CodeGraph, large: boolean, ours: ReadonlyMap<string, MappedFile>, descriptions: Descriptions): MapStart[] {
  const withMain = cg.getNodesByName('main')
    .filter((node) => (node.kind === 'function' || node.kind === 'method') && MAIN_FUNCTION.has(node.language))
    .map((node) => node.filePath);
  const named = (file: string) => START_STEMS.has(stemOf(file).toLowerCase());
  const running = [...new Set([
    ...(large ? [] : filesThatRun(cg, (file) => descriptions.text(file)).map((row) => row.filePath)),
    ...[...ours.keys()].filter(named).slice(0, NAMED_STARTS_READ),
  ])].filter((file) => ours.has(file));
  const dependents = cg.getFileDependentCounts(running);
  /** Nothing uses it, or only its tests do. */
  const unused = (file: string) => {
    const count = dependents.get(file) ?? 0;
    return count === 0 || (count <= TEST_USERS_READ && cg.getFileDependents(file).every((user) => isTestFile(user)));
  };
  const meantToRun = (file: string) => ours.get(file)!.language !== 'python' || named(file) || PYTHON_RUNS.test(descriptions.text(file) ?? '');
  const alone = running.filter((file) => meantToRun(file) && unused(file));
  const files = [...new Set([...withMain, ...alone])].filter((file) => ours.has(file) && !ours.get(file)!.generated && !isVendoredPath(file) && path.posix.basename(file) !== 'build.rs');
  const reach = cg.getFileReachCounts(files);
  const reaches = (file: string) => reach.get(file)?.reaches ?? 0;
  const least = files.reduce((most, file) => Math.max(most, reaches(file)), 0) * START_SHARE;
  const first = (file: string) => (withMain.includes(file) || named(file) ? 0 : 1);
  return files.filter((file) => reaches(file) >= least)
    .sort((a, b) => first(a) - first(b) || reaches(b) - reaches(a) || byText(a, b))
    .slice(0, MAX_STARTS)
    .map((file) => ({ file, description: descriptions.ofFile(file) }));
}

/** Top folders named for tests that hold mostly tests: their helpers are part of the tests too. */
function testFolders(paths: readonly string[]): Set<string> {
  const counts = new Map<string, { tests: number; files: number }>();
  for (const file of paths) {
    const top = topOf(file);
    if (!top || !TEST_FOLDER.test(top)) continue;
    const count = counts.get(top) ?? { tests: 0, files: 0 };
    count.files++;
    if (isTestFile(file)) count.tests++;
    counts.set(top, count);
  }
  return new Set([...counts].filter(([, count]) => count.tests * 2 > count.files).map(([top]) => top));
}

export function buildProjectMap(cg: CodeGraph): ProjectMap {
  const records = cg.getFiles().map((file) => ({ ...file, path: file.path.replace(/\\/g, '/') }));
  const testFolder = testFolders(records.map((file) => file.path));
  const all = records.map((file): MappedFile => ({
    path: file.path,
    // The keys of a settings file are symbols in the index, but not code.
    symbols: CONFIG_LEAF_LANGUAGES.has(file.language) ? 0 : file.nodeCount ?? 0,
    language: file.language,
    test: isTestFile(file.path) || testFolder.has(topOf(file.path)),
    generated: file.generated === true,
  }));
  // A project of nothing but examples is still a project.
  const files = all.some((file) => !file.test && file.symbols > 1) ? all : all.map((file) => ({ ...file, test: false }));
  const code = files.filter((file) => !file.test && file.symbols > 0);
  const ours = new Map(code.map((file) => [file.path, file]));
  const descriptions = new Descriptions(cg, cg.getProjectRoot());

  const passThrough = passThroughDirs(files.map((file) => file.path));
  const { folders, loose } = foldersIn(code, '', symbolsOf(code), passThrough, 1);
  const shown = flatten(folders);
  const { uses, linked, uncertain } = linksBetween(cg, files, shown);

  const large = files.length > LARGE_PROJECT_FILES;
  const used = large ? cg.getMostUsedNodeIds(HUBS_READ) : cg.getTopDependedOn(HUBS_READ).map((row) => row.nodeId);
  const hubs = used.flatMap((nodeId) => {
    const node = cg.getNode(nodeId);
    const file = node && ours.get(node.filePath);
    return node && file && !file.generated && NAMED_KINDS.has(node.kind) && !CONFIG_LEAF_LANGUAGES.has(node.language) && node.name.length > 2 ? [node] : [];
  });
  const mostUsedFirst = (own: readonly MappedFile[]): string[] => {
    const counts = cg.getFileDependentCounts(own.map((file) => file.path));
    return [...own].sort((a, b) => (counts.get(b.path) ?? 0) - (counts.get(a.path) ?? 0) || b.symbols - a.symbols || byText(a.path, b.path))
      .slice(0, LOOSE_SHOWN).map((file) => path.posix.basename(file.path));
  };
  const looseOf = (own: readonly MappedFile[] | null) => (own && own.length > 0 ? { count: own.length, names: mostUsedFirst(own) } : null);

  const describe = (folder: Folder): MapFolder => {
    const description = descriptions.ofFolder(folder);
    const names = description || folder.inside.length > 0 ? [] : [...new Set(hubs.filter((node) => node.filePath.startsWith(`${folder.path}/`)).map((node) => node.name))].slice(0, NAMES_SHOWN);
    return {
      path: folder.path,
      files: folder.files.length,
      symbols: folder.symbols,
      description,
      names,
      fileNames: description || folder.inside.length > 0 || names.length > 0 ? [] : [...folder.files].sort((a, b) => b.symbols - a.symbols || byText(a.path, b.path))
        .slice(0, NAMES_SHOWN).map((file) => path.posix.basename(file.path)),
      uses: folder.inside.length > 0 ? [] : uses(folder.path),
      unlinked: shown.length > 1 && folder.inside.length === 0 && !linked.has(folder.path),
      inside: folder.inside.map(describe),
      loose: looseOf(folder.loose),
    };
  };

  const testCounts = new Map<string, number>();
  for (const file of files) {
    const top = topOf(file.path);
    if (file.test && top && !folders.some((folder) => folder.path.split('/')[0] === top)) testCounts.set(top, (testCounts.get(top) ?? 0) + 1);
  }
  const routeFiles = new Map<string, number>();
  for (const route of cg.getNodesByKind('route')) {
    if (ours.has(route.filePath)) routeFiles.set(route.filePath, (routeFiles.get(route.filePath) ?? 0) + 1);
  }
  const routeCount = [...routeFiles.values()].reduce((a, b) => a + b, 0);
  const ranked = (counts: ReadonlyMap<string, number>) => [...counts].sort((a, b) => b[1] - a[1] || byText(a[0], b[0]));
  const seen = new Set<string>();

  return {
    files: all.length,
    about: descriptions.ofReadme(''),
    folders: folders.map(describe),
    loose: looseOf(loose),
    tests: ranked(testCounts).map(([folder, count]) => ({ path: folder, files: count })),
    starts: startsOf(cg, large, ours, descriptions),
    // A handful among thousands of files are samples, not what the project is.
    routes: { count: routeCount >= code.length * ROUTES_SHARE ? routeCount : 0, files: ranked(routeFiles).slice(0, ROUTE_FILES_SHOWN).map(([file]) => file) },
    mostUsed: hubs.filter((node) => !seen.has(node.name) && seen.add(node.name)).slice(0, LOOSE_SHOWN)
      .map((node) => ({ name: node.name, file: node.filePath, line: node.startLine })),
    uncertainLinks: uncertain,
    tooLarge: cg.getIndexHealth().oversize.length,
  };
}

const kept = new WeakMap<CodeGraph, { stamp: string; map: ProjectMap }>();

/** {@link buildProjectMap}, kept until the index changes. */
export function projectMap(cg: CodeGraph): ProjectMap {
  const hit = kept.get(cg);
  if (hit && hit.stamp === cg.getChangeStamp()) return hit.map;
  const map = buildProjectMap(cg);
  kept.set(cg, { stamp: cg.getChangeStamp(), map });
  return map;
}
