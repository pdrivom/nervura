/**
 * What a function takes, what a call gives it, and whether the two still fit
 * after an edit. Read from the text of the definition and of the call, because
 * the index keeps a signature for some languages only and none for a call.
 *
 * It answers "broken" only where the text settles it. Whatever it cannot read,
 * such as `sync(...args)`, a function passed on, or a method called on its type,
 * is "unsure".
 */
import { blankStringContents, stripCommentsForRegex, type CommentLang } from '../resolution/strip-comments';
import { blankRustCode } from '../resolution/rust-scopes';
import type { Language } from '../types';
import { escapeRegExp } from '../utils';

export interface Input {
  name: string;
  /** Empty where the language or the author writes none. */
  type: string;
  required: boolean;
  /** Takes any number of values. */
  rest: boolean;
}

export interface Inputs {
  params: Input[];
  language: Language;
  /** Something other than the definition can give an input: a decorator, or a default written in a header. */
  loose: boolean;
  /** It has a receiver that a call on the type passes as a value (`Type::method(&x)`). */
  receiver: boolean;
}

/** The values a call gives, or null when the name is there without a list that can be read. */
export interface Call {
  args: string[] | null;
  /** Another reading of the same list: `a < b, c > (d)` is two values or one. */
  otherCount?: number;
  onType: boolean;
  language: Language;
}

const JS: ReadonlySet<Language> = new Set<Language>(['typescript', 'tsx', 'javascript', 'jsx', 'vue', 'svelte', 'astro']);
const COMMENTS: Partial<Record<Language, CommentLang>> = {
  python: 'python', go: 'go', java: 'java', kotlin: 'java', scala: 'java', csharp: 'csharp', php: 'php', ruby: 'ruby', swift: 'swift', dart: 'javascript', c: 'c', cpp: 'cpp',
};
/** Languages in which a call may name the input it gives. */
const NAMED: ReadonlySet<Language> = new Set<Language>(['python', 'kotlin', 'swift', 'csharp', 'php', 'ruby', 'dart', 'scala']);
/** Languages in which a block after the list is one more value. */
const TRAILING_BLOCK: ReadonlySet<Language> = new Set<Language>(['kotlin', 'swift', 'scala', 'ruby']);
/** Languages whose definitions write the type first: `int sync(int a)`. */
const TYPE_FIRST: ReadonlySet<Language> = new Set<Language>(['java', 'csharp', 'php', 'dart', 'c', 'cpp']);
const NAME_FIRST: ReadonlySet<Language> = new Set<Language>(['python', 'kotlin', 'swift', 'rust', 'scala']);
/** The longest list read, for a definition or a call. */
const MAX_LIST_CHARS = 20_000;

/** Whether the inputs of a function in this language can be read. */
export const readsInputs = (language: Language): boolean => JS.has(language) || language === 'go' || language === 'ruby' || TYPE_FIRST.has(language) || NAME_FIRST.has(language);

/** Languages with a quote that runs over lines, or takes no escapes. */
const LONG_QUOTES: ReadonlySet<Language> = new Set<Language>(['python', 'kotlin', 'java', 'scala', 'swift', 'csharp', 'cpp']);

/** `text` with each such quote as one word of the same length, its lines kept. */
function withoutLongQuotes(text: string, language: Language): string {
  if (!/"""|'''|@"|R"/.test(text)) return text;
  const opener = language === 'python' ? /#|"""|'''|"|'/g : /\/\/|\/\*|"""|@\$?"|\bR"[^()\\\s]{0,16}\(|"|'/g;
  const parts: string[] = [];
  let kept = 0;
  for (let found = opener.exec(text); found; found = opener.exec(text)) {
    const at = found.index;
    const [quote] = found;
    let end: number;
    let long = false;
    if (quote === '#' || quote === '//') end = text.indexOf('\n', at);
    else if (quote === '/*') end = text.indexOf('*/', at + 2) + 1;
    else if (quote === '"' || quote === "'") {
      end = at + 1;
      while (end < text.length && text[end] !== quote && text[end] !== '\n') end += text[end] === '\\' ? 2 : 1;
      // A quote that is no string: a character's name in Scala, a digit separator in C++.
      if (text[end] !== quote) end = at;
    } else {
      long = true;
      if (quote[0] === '@') {
        end = at + quote.length;
        while (end < text.length && (text[end] !== '"' || text[end + 1] === '"')) end += text[end] === '"' ? 2 : 1;
      } else {
        const close = quote[0] === 'R' ? `)${quote.slice(2, -1)}"` : quote;
        end = text.indexOf(close, at + quote.length);
        if (end >= 0) end += close.length - 1;
        while (close === '"""' && end >= 0 && text[end + 1] === '"') end++;
      }
    }
    if (end < at || end >= text.length) break;
    if (long) {
      parts.push(text.slice(kept, at), '_', text.slice(at + 1, end + 1).replace(/[^\r\n]/g, ' '));
      kept = end + 1;
    }
    opener.lastIndex = end + 1;
  }
  return parts.join('') + text.slice(kept);
}

/** `text` with its comments, strings and regular expressions as spaces: every offset and line stays. */
export function maskCode(source: string, language: Language): string {
  if (language === 'rust') return blankRustCode(source);
  const text = LONG_QUOTES.has(language) ? withoutLongQuotes(source, language) : source;
  const slashes: number[] = [];
  const masked = blankStringContents(stripCommentsForRegex(text, COMMENTS[language] ?? 'javascript'), JS.has(language) ? slashes : undefined);
  if (slashes.length === 0) return masked;
  const parts: string[] = [];
  let from = 0;
  for (let i = 0; i < slashes.length; i += 2) {
    parts.push(masked.slice(from, slashes[i]! + 1), ' '.repeat(Math.max(0, slashes[i + 1]! - slashes[i]! - 1)));
    from = slashes[i + 1]!;
  }
  return parts.join('') + masked.slice(from);
}

const CLOSES: Record<string, string> = { '(': ')', '[': ']', '{': '}' };

/** The offset of the bracket that closes the one at `open`, or -1. */
function closing(text: string, open: number): number {
  const waiting: string[] = [];
  for (let i = open; i < text.length && i - open < MAX_LIST_CHARS; i++) {
    const c = text[i]!;
    if (CLOSES[c]) waiting.push(CLOSES[c]!);
    else if (c === ')' || c === ']' || c === '}') {
      if (waiting.pop() !== c) return -1;
      if (waiting.length === 0) return i;
    }
  }
  return -1;
}

/** `text` at its outermost `separator`s. With `angles`, what stands between `<` and `>` is one piece; null when they do not pair up. */
function split(text: string, separator: string, angles: boolean): string[] | null {
  const parts: string[] = [];
  let depth = 0;
  let angle = 0;
  let from = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (CLOSES[c]) depth++;
    else if (c === ')' || c === ']' || c === '}') depth--;
    else if (angles && c === '<' && text[i + 1] !== '=') angle++;
    else if (angles && c === '>' && !/[=-]/.test(text[i - 1] ?? '')) angle--;
    else if (c === separator && depth === 0 && angle === 0) {
      parts.push(text.slice(from, i));
      from = i + 1;
    }
    if (angle < 0) return null;
  }
  if (angle !== 0) return null;
  parts.push(text.slice(from));
  // A comma may end the list.
  if (parts.at(-1)!.trim() === '') parts.pop();
  return parts.map((part) => part.trim());
}

const oneSpace = (text: string) => text.replace(/\s+/g, ' ').trim();

/** A default value starts at the first outermost `=`. */
function beforeDefault(text: string): { head: string; optional: boolean } {
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (CLOSES[c]) depth++;
    else if (c === ')' || c === ']' || c === '}') depth--;
    else if (c === '=' && depth === 0 && text[i + 1] !== '>' && text[i + 1] !== '=' && !/[=!<>]/.test(text[i - 1] ?? '')) return { head: text.slice(0, i).trim(), optional: true };
  }
  return { head: text.trim(), optional: false };
}

/** One input as written, `'skip'` for what is no input of a call, or null when it cannot be read. */
function readInput(written: string, language: Language, first: boolean): Input | 'skip' | 'receiver' | null {
  const { head: full, optional } = beforeDefault(written);
  let head = full;
  if (language === 'csharp') head = head.replace(/^(?:\[[^\]]*\]\s*)+/, '');
  else if (language === 'rust' || language === 'php') head = head.replace(/^(?:#\[[^\]]*\]\s*)+/, '');
  else if (language !== 'ruby') head = head.replace(/^(?:@[\w.]+\s*(?:\((?:[^()]|\([^()]*\))*\))?\s*)+/, '');
  if (JS.has(language)) {
    const found = /^(?:(?:public|private|protected|readonly|override)\s+)*(\.\.\.\s*)?([[{][^]*?[}\]](?=\s*(?::|$))|[\p{L}\p{N}_$]+)\s*(\?)?\s*(?::([^]*))?$/u.exec(head);
    if (!found) return null;
    if (first && found[2] === 'this') return 'skip';
    return { name: oneSpace(found[2]!), type: oneSpace(found[4] ?? ''), required: !optional && !found[3] && !found[1], rest: !!found[1] };
  }
  if (language === 'python') {
    if (head === '*' || head === '/') return 'skip';
    const found = /^(\*{0,2})([\p{L}\p{N}_]+)\s*(?::([^]*))?$/u.exec(head);
    if (!found) return null;
    return { name: found[2]!, type: oneSpace(found[3] ?? ''), required: !optional && !found[1], rest: !!found[1] };
  }
  if (language === 'ruby') {
    if (head.startsWith('&')) return 'skip';
    const found = /^(\*{0,2})([\p{L}\p{N}_]+)(:)?\s*([^]*)$/u.exec(head);
    if (!found || (!found[3] && found[4])) return null;
    return { name: found[2]!, type: '', required: !optional && !found[1] && !(found[3] && found[4]), rest: !!found[1] };
  }
  if (NAME_FIRST.has(language)) {
    if (language === 'rust' && first && /^(?:&\s*(?:'\w+\s+)?)?(?:mut\s+)?self\b/.test(head)) return 'receiver';
    if (language === 'scala' && /^(?:implicit|using)\b/.test(head)) return null;
    const found = /^((?:(?:vararg|noinline|crossinline|mut|ref|val|var|override|private|inout)\s+)*)([\p{L}\p{N}_]+)(?:\s+[\p{L}\p{N}_]+)?\s*:([^]*)$/u.exec(head);
    if (!found) return null;
    const type = oneSpace(found[3]!);
    const rest = /\bvararg\b/.test(found[1]!) || (language === 'swift' && type.endsWith('...')) || (language === 'scala' && type.endsWith('*'));
    return { name: found[2]!, type, required: !optional && !rest, rest };
  }
  if (language === 'csharp' && /^this\b/.test(head)) return null;
  if ((language === 'c' || language === 'cpp') && head === 'void') return 'skip';
  if (head === '...') return { name: '...', type: '', required: false, rest: true };
  const rest = head.includes('...') || (language === 'csharp' && /^params\b/.test(head));
  const found = /^([^]*?)\$?([\p{L}\p{N}_]+)\s*((?:\[[^\]]*\]\s*)*)$/u.exec(head.replace(/^(?:final|required|covariant|const)\s+/, ''));
  return { name: found?.[2] ?? oneSpace(head), type: oneSpace(`${found?.[1] ?? ''}${found?.[3] ?? ''}`), required: !optional && !rest, rest };
}

/** Go writes a type once for several names: `a, b int`. */
function readGo(parts: readonly string[]): Input[] {
  const inputs = parts.map((part): Input => {
    const found = /^([\p{L}\p{N}_]+)\s+([^]+)$/u.exec(part);
    return { name: found?.[1] ?? part, type: oneSpace(found?.[2] ?? ''), required: !part.includes('...'), rest: part.includes('...') };
  });
  for (let i = inputs.length - 2; i >= 0; i--) if (inputs[i]!.type === '') inputs[i]!.type = inputs[i + 1]!.type;
  return inputs;
}

/** Python decorators that leave the inputs as they are written. */
const PLAIN_DECORATOR = /^@(?:[\w.]+\.)?(?:staticmethod|classmethod|property|abstractmethod|override|overload|final|cache|lru_cache|cached_property|wraps|contextmanager|asynccontextmanager|setter)\b/;

const WORD = /[\p{L}\p{N}_$]/u;
const MODIFIERS = /^\s*(?:(?:export|default|declare|public|private|protected|readonly|static|override|abstract|async|get|set|const|let|var|function)\b\s*|\*\s*)*#?/;

/** Where the list of a definition opens, or null; `single` is the one name of an arrow function without brackets. */
function openingOf(code: string, start: number, language: Language, name: string): { open: number } | { single: string } | null {
  const head = code.slice(start, start + MAX_LIST_CHARS);
  /** Past `<T extends Map<string, number>>`, to the bracket after it. */
  const list = (at: number): number | null => {
    let i = at;
    while (/\s/.test(head[i] ?? '')) i++;
    if (head[i] === '<') {
      let depth = 0;
      for (; i < head.length; i++) {
        if (head[i] === '<') depth++;
        else if (head[i] === '>' && !/[=-]/.test(head[i - 1]!) && --depth === 0) break;
      }
      i++;
      while (/\s/.test(head[i] ?? '')) i++;
    }
    return head[i] === '(' ? start + i : null;
  };
  if (JS.has(language)) {
    const lead = MODIFIERS.exec(head)![0].length;
    const declared = head.startsWith(name, lead) && !WORD.test(head[lead + name.length] ?? '') ? lead + name.length + /^\s*[?!]?/.exec(head.slice(lead + name.length, lead + name.length + 20))![0].length : null;
    let at = 0;
    if (declared !== null) {
      const open = list(declared);
      if (open !== null) return { open };
      const assigned = /^\s*(?::[^]*?)?(?<![=!<>])=(?![=>])/.exec(head.slice(declared));
      if (!assigned) return null;
      at = declared + assigned[0].length;
    }
    const value = /^\s*(?:async\b\s*)?(?:function\b\s*\*?\s*[\p{L}\p{N}_$]*)?/u.exec(head.slice(at))![0];
    const open = list(at + value.length);
    if (open !== null) return { open };
    const single = /^\s*([\p{L}\p{N}_$]+)\s*=>/u.exec(head.slice(at + value.length));
    return single ? { single: single[1]! } : null;
  }
  // What follows the name of a definition is its list; a body holds calls of the same name.
  for (let found = head.indexOf(name); found >= 0; found = head.indexOf(name, found + 1)) {
    if (/[{;]/.test(head.slice(0, found))) return null;
    if (WORD.test(head[found - 1] ?? '') || WORD.test(head[found + name.length] ?? '')) continue;
    let after = found + name.length;
    if (language === 'go' || language === 'scala' || language === 'python') after += /^\s*\[[^\]]*\]/.exec(head.slice(after))?.[0].length ?? 0;
    const open = list(after);
    return open === null ? null : { open };
  }
  return null;
}

/** Where each line starts, kept for the last text: a file is asked about once for each of its functions. */
let lastStarts: { code: string; starts: number[] } | null = null;
function lineStarts(code: string): number[] {
  if (lastStarts?.code !== code) {
    const starts = [0];
    for (let at = code.indexOf('\n'); at >= 0; at = code.indexOf('\n', at + 1)) starts.push(at + 1);
    lastStarts = { code, starts };
  }
  return lastStarts!.starts;
}

/** What the function defined at `startLine` takes, or null when that cannot be read. `code` is {@link maskCode}'s. */
export function inputsOf(code: string, language: Language, def: { name: string; startLine: number; startColumn: number; isMethod: boolean }): Inputs | null {
  if (!readsInputs(language)) return null;
  const starts = lineStarts(code);
  const start = starts[def.startLine - 1];
  if (start === undefined) return null;
  let loose = language === 'cpp';
  for (let above = def.startLine - 2; language === 'python' && above >= 0; above--) {
    const line = code.slice(starts[above]!, starts[above + 1]!).trim();
    if (!line.startsWith('@')) break;
    if (!PLAIN_DECORATOR.test(line)) loose = true;
  }
  const opening = openingOf(code, start + def.startColumn, language, def.name);
  if (!opening) return null;
  if ('single' in opening) return { params: [{ name: opening.single, type: '', required: true, rest: false }], language, loose, receiver: false };
  const end = closing(code, opening.open);
  if (end < 0) return null;
  // `(a: Int)(implicit c: Int)`: a second list.
  if (language === 'scala' && /^\s*\(/.test(code.slice(end + 1, end + 50))) return null;
  const list = code.slice(opening.open + 1, end);
  let parts = split(list, ',', true) ?? split(list, ',', false)!;
  if (language === 'go') return { params: readGo(parts), language, loose, receiver: false };
  /** Which of `parts` a call may leave out because of the group they are in. */
  const optional = new Set<string>();
  if (language === 'dart') {
    parts = parts.flatMap((part) => {
      if (!/^[[{]/.test(part)) return [part];
      const inner = split(part.slice(1, -1), ',', true) ?? [];
      for (const one of inner) if (!/^required\b/.test(one)) optional.add(one);
      return inner;
    });
  }
  const params: Input[] = [];
  let receiver = false;
  for (const [i, part] of parts.entries()) {
    const input = readInput(part, language, i === 0);
    if (input === null) return null;
    if (input === 'receiver' || (language === 'python' && i === 0 && def.isMethod && typeof input === 'object' && /^(self|cls)$/.test(input.name))) receiver = true;
    else if (input !== 'skip') params.push(optional.has(part) ? { ...input, required: false } : input);
  }
  return { params, language, loose, receiver };
}

/* ------------------------------------------------------------------ calls */

const BEFORE_CALL = /(?:^|[^\p{L}\p{N}_$])(?:return|new|await|throw|else|yield|case|in|of|not|and|or|do|if|when|unless|while|until|typeof|void|delete|defer|go|try|is|as|then|raise|print|echo|assert|elif|const|co_await|co_return|instanceof)\s+$/u;

/** What stands outside every bracket of a list. */
function outermost(list: string): string {
  let depth = 0;
  let out = '';
  for (const c of list) {
    if (CLOSES[c]) depth++;
    else if (c === ')' || c === ']' || c === '}') depth--;
    else if (depth === 0) out += c;
  }
  return out;
}

/** Whether a comma in the list may stand inside a value: in a closure, a generator, or a quote that was not read. */
function unclear(list: string, language: Language): boolean {
  if (language === 'rust') return /\|[^|]*,[^|]*\|/.test(outermost(list));
  if (language === 'python') return /\blambda\b[^:]*,|\bfor\b/.test(outermost(list));
  if (language === 'ruby') return /[/%]/.test(list) || list.includes('<<');
  return language === 'php' && list.includes('<<<');
}

/** The lines on which `name(` stands inside a text that can hold code, such as `${sync(1)}`: they are blank in `code`. */
export function hiddenCalls(text: string, code: string, name: string): number[] {
  const lines: number[] = [];
  let line = 1;
  let counted = 0;
  for (let at = text.indexOf(name); at >= 0; at = text.indexOf(name, at + name.length)) {
    for (let next = text.indexOf('\n', counted); next >= 0 && next < at; next = text.indexOf('\n', counted)) {
      line++;
      counted = next + 1;
    }
    if (code.startsWith(name, at) || WORD.test(text[at - 1] ?? '') || !/^\s{0,20}\(/.test(text.slice(at + name.length, at + name.length + 24))) continue;
    // An open brace before it, or the value of an attribute in a template.
    if (/(?:\{[^{}@]*|[@:][\w.:-]+=["'][^"']*)$/.test(text.slice(Math.max(counted, at - 200), at)) && lines.at(-1) !== line) lines.push(line);
  }
  return lines;
}

/** Each place in `code` that names `name`: the calls, and with `args: null` where it is only named. Not its definition or import. */
export function callsIn(code: string, language: Language, name: string): Array<{ line: number; call: Call }> {
  const found: Array<{ line: number; call: Call }> = [];
  let line = 1;
  let counted = 0;
  for (const match of code.matchAll(new RegExp(`(?<![\\p{L}\\p{N}_$])${escapeRegExp(name)}(?![\\p{L}\\p{N}_$])`, 'gu'))) {
    const at = match.index;
    for (let next = code.indexOf('\n', counted); next >= 0 && next < at; next = code.indexOf('\n', counted)) {
      line++;
      counted = next + 1;
    }
    const before = code.slice(Math.max(0, at - 120), at);
    const lineBefore = before.slice(before.lastIndexOf('\n') + 1);
    const after = code.slice(at + name.length, at + name.length + 400);
    if (/(?:^|[^\p{L}\p{N}_$])(?:function|def|fn|func|fun|class)\s*\*?\s*$/u.test(lineBefore) || /^\s*(?:import|from|use|using|require|include)\b/.test(lineBefore)) continue;
    const bare = { line, call: { args: null, onType: false, language } };
    const opens = /^\s*(?:!|\?\.)?\s*(?:(?:::)?<[^;(){}]*>\s*)?\(/.exec(after) ?? (language === 'go' ? /^\[[^\]\n]*\]\(/.exec(after) : null);
    if (!opens) {
      found.push(bare);
      continue;
    }
    const open = at + name.length + opens[0].length - 1;
    const end = closing(code, open);
    if (end < 0) {
      found.push(bare);
      continue;
    }
    // `int sync(…)`, and `sync() {` in a class.
    if (/[\p{L}\p{N}_$]\s+$/u.test(lineBefore) && !BEFORE_CALL.test(lineBefore)) continue;
    const following = code.slice(end + 1, end + 200);
    if (!TRAILING_BLOCK.has(language) && language !== 'rust' && language !== 'go' && /^\s*(?::[^;(){}]*)?\{/.test(following) && !/\bnew\s+$/.test(lineBefore) && !/[=(,&|!?:.]\s*$/.test(lineBefore)) continue;
    const list = code.slice(open + 1, end);
    const plain = split(list, ',', false)!;
    const paired = list.includes('<') ? split(list, ',', true) : null;
    const spread = plain.some((arg) => arg.startsWith('...') || arg.endsWith('...') || (/^(?:python|ruby|kotlin)$/.test(language) && arg.startsWith('*')));
    const several = language === 'go' && plain.length === 1 && /\)$/.test(plain[0]!);
    const args = language === 'ruby' ? plain.filter((arg) => !arg.startsWith('&')) : plain;
    found.push({
      line,
      call: {
        args: spread || several || unclear(list, language) ? null : args,
        ...(paired && paired.length !== plain.length ? { otherCount: paired.length } : TRAILING_BLOCK.has(language) && /^[ \t]*\{/.test(following) ? { otherCount: args.length + 1 } : {}),
        onType: /(?:::|\b\p{Lu}[\p{L}\p{N}_]*\.)\s*$/u.test(lineBefore),
        language,
      },
    });
  }
  return found;
}

/* ------------------------------------------------------------ the verdict */

const required = (inputs: Inputs) => inputs.params.filter((param) => param.required).length;
const most = (inputs: Inputs) => (inputs.params.some((param) => param.rest) ? Infinity : inputs.params.length);
const takes = (inputs: Inputs, count: number) => count >= required(inputs) && count <= most(inputs);

/** The names a call gives its values by. */
const namesGiven = (call: Call, inputs: Inputs): string[] => (NAMED.has(inputs.language)
  ? (call.args ?? []).flatMap((arg) => /^([\p{L}\p{N}_]+)\s*(?:=(?![=~>])|:(?!:))/u.exec(arg)?.[1] ?? []) : []);

/** `string` still takes what it took once it is `string | null`, and an untyped input takes anything. */
const widened = (before: string, after: string) => before === after || after === '' || after.startsWith(`${before} |`) || after === `${before}?`;

/** The position of the first input that now means something else, or Infinity. */
function firstMoved(before: Inputs, after: Inputs): number {
  const names = after.params.map((param) => param.name);
  for (const [i, old] of before.params.entries()) {
    const now = after.params[i];
    if (!now) return Infinity;
    if (now.name !== old.name && (names.includes(old.name) || before.params.some((param) => param.name === now.name))) return i;
    if (now.rest !== old.rest || !widened(old.type, now.type)) return i;
  }
  return Infinity;
}

const same = (a: Inputs, b: Inputs) => JSON.stringify([a.params, a.receiver]) === JSON.stringify([b.params, b.receiver]);

/** Whether any call can be affected: neither for a new default, nor for one more input a call may leave out. */
export function changed(before: readonly Inputs[], after: readonly Inputs[]): boolean {
  return before.some((old) => !after.some((now) => same(old, now)))
    && !(before.length === 1 && after.length === 1 && required(after[0]!) <= required(before[0]!) && most(after[0]!) >= most(before[0]!)
      && firstMoved(before[0]!, after[0]!) === Infinity
      && !(NAMED.has(after[0]!.language) && before[0]!.params.some((old) => !after[0]!.params.some((now) => now.name === old.name))));
}

/** Whether a call fits what the function takes now. `before` and `after` hold one entry for each form of an overloaded function. */
export function judge(call: Call, before: readonly Inputs[], after: readonly Inputs[]): 'fits' | 'broken' | 'unsure' {
  if (call.args === null) return 'unsure';
  const { args } = call;
  const fits = (inputs: Inputs, count: number) => takes(inputs, count)
    && (inputs.params.some((param) => param.rest) || namesGiven(call, inputs).every((name) => inputs.params.some((param) => param.name === name)));
  const nowFits = after.some((inputs) => fits(inputs, args.length));
  if (call.otherCount !== undefined && nowFits !== after.some((inputs) => fits(inputs, call.otherCount!))) return 'unsure';
  if (call.onType && after.some((inputs) => inputs.receiver)) return 'unsure';
  if (nowFits) {
    const moved = before.length === 1 && after.length === 1 ? firstMoved(before[0]!, after[0]!) : Infinity;
    // A value given by name goes where it says.
    return args.length - namesGiven(call, after[0]!).length > moved ? 'unsure' : 'fits';
  }
  if (after.some((inputs) => inputs.loose)) return 'unsure';
  // One that never fitted was read wrongly, or was broken before.
  return before.some((inputs) => fits(inputs, args.length)) ? 'broken' : 'unsure';
}
