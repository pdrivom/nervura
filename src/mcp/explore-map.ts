/**
 * nervura_explore's answer to a broad question: a map of the project on one
 * screen (see graph/project-map.ts for where each fact comes from).
 */
import type { MapFolder, ProjectMap } from '../graph/project-map';

/** What the map is built to, as every default answer is. */
const TARGET_CHARS = 3000;
const SHORT_SENTENCE = 80;
const TESTS_SHOWN = 4;

const plural = (count: number, one: string, many = `${one}s`) => `${count.toLocaleString('en-US')} ${count === 1 ? one : many}`;
const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text);

/** A folder named from beside it (`db` in `src/`), or in full from elsewhere. */
const shortPath = (target: string, parent: string) => (parent && target.startsWith(`${parent}/`) ? target.slice(parent.length + 1) : target);

function about(folder: MapFolder, sentence: number): string {
  if (folder.description) return ` - ${clip(folder.description.text, sentence)} [${folder.description.source}]`;
  if (folder.names.length > 0) return ` no description found; most used: ${folder.names.join(', ')}.`;
  return ` no description found${folder.fileNames.length > 0 ? `; files: ${folder.fileNames.join(', ')}` : ''}.`;
}

function folderLines(folder: MapFolder, parent: string, indent: string, keep: ReadonlySet<MapFolder>, sentence: number): string[] {
  if (!keep.has(folder)) return [];
  const uses = folder.uses.length > 0 ? ` uses ${folder.uses.map((target) => shortPath(target, parent)).join(', ')}`
    : folder.unlinked ? ' no links to other folders found' : '';
  const inside = folder.inside.flatMap((child) => folderLines(child, folder.path, `${indent}  `, keep, sentence));
  const loose = folder.loose ? [`${indent}  directly in ${folder.path}/ (${folder.loose.count}), most used: ${folder.loose.names.join(', ')}`] : [];
  return [`${indent}${folder.path}/ (${folder.files.toLocaleString('en-US')})${about(folder, sentence)}${uses}`, ...inside, ...loose];
}

const allFolders = (folders: readonly MapFolder[]): MapFolder[] => folders.flatMap((folder) => [folder, ...allFolders(folder.inside)]);

function write(map: ProjectMap, keep: ReadonlySet<MapFolder>, sentence: number): string {
  const lines = [
    `Map of this project: ${plural(map.files, 'indexed file')}. A folder's number counts its indexed code files without the tests inside it, so the folder can hold more. Text after a dash is quoted from the file in brackets. "uses" lists up to 3 folders by resolved imports, most first, without tests; one can be missing.`,
  ];
  if (map.about) lines.push(`About: ${map.about.text} [${map.about.source}]`);
  lines.push('', ...map.folders.flatMap((folder) => folderLines(folder, '', '', keep, sentence)));
  if (map.loose) lines.push(`in the project's top folder (${map.loose.count}), most used: ${map.loose.names.join(', ')}`);
  if (map.tests.length > 0) {
    const more = map.tests.length - TESTS_SHOWN;
    lines.push(`tests: ${map.tests.slice(0, TESTS_SHOWN).map((t) => `${t.path}/ (${t.files.toLocaleString('en-US')})`).join(', ')}${more > 0 ? `, ${more} more` : ''}`);
  }

  lines.push('');
  if (map.starts.length > 0) {
    lines.push('Start here (files with a main function, or that nothing but tests uses and that run code or are named like a start):');
    for (const start of map.starts) lines.push(`  ${start.file}${start.description ? ` - ${clip(start.description, sentence)}` : ''}`);
  } else {
    lines.push('No file that starts a program was found.');
  }
  if (map.routes.count > 0) lines.push(`${plural(map.routes.count, 'route')}, most in: ${map.routes.files.join(', ')}`);
  if (map.mostUsed.length > 0) lines.push(`Most used: ${map.mostUsed.map((m) => `${m.name} ${m.file}:${m.line}`).join(', ')}`);

  const left = allFolders(map.folders).length - keep.size;
  const missing = [
    left > 0 ? plural(left, 'smaller folder') : '',
    map.uncertainLinks > 0 ? plural(map.uncertainLinks, 'uncertain link') : '',
    map.tooLarge > 0 ? `${plural(map.tooLarge, 'file')} too large to index` : '',
  ].filter(Boolean);
  const examples = map.mostUsed.slice(0, 2).map((m) => m.name).join(' ');
  lines.push('', `${missing.length > 0 ? `Not shown: ${missing.join(', ')}. ` : ''}For more, ask about names${examples ? `, e.g. "${examples}"` : ''}.`);
  return lines.join('\n');
}

/** The map as text, within `maxChars`: shorter sentences first, then without the smallest folders. */
export function renderProjectMap(map: ProjectMap, maxChars: number): string {
  const limit = Math.min(TARGET_CHARS, maxChars);
  const folders = allFolders(map.folders);
  const keep = new Set(folders);
  let text = write(map, keep, Infinity);
  if (text.length > limit) text = write(map, keep, SHORT_SENTENCE);
  const smallestFirst = [...folders].sort((a, b) => a.symbols - b.symbols || a.files - b.files);
  while (text.length > limit && smallestFirst.length > 0) {
    // Several at a time while far over, so a project of thousands of folders is quick.
    const drop = Math.max(1, Math.floor((text.length - limit) / 250));
    for (const folder of smallestFirst.splice(0, drop)) keep.delete(folder);
    text = write(map, keep, SHORT_SENTENCE);
  }
  return text.length > maxChars ? text.slice(0, maxChars) : text;
}
