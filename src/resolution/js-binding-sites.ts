/**
 * Where in a JS/TS text a name can be bound, read once for all of its names.
 * Whether a file binds a name is asked for every name its references use, and
 * each asking tried the name's patterns at every declaration of the file.
 */

/** Where a text's `const`/`let`/`var`, `function`/`class` and `=>` stand. */
export interface BindingOffsets {
  varDecls: readonly number[];
  fnDecls: readonly number[];
  arrows: readonly number[];
}

/**
 * By name, in the order written: the declarations that may declare it (the
 * pattern still decides), the functions and classes named so, and the arrows
 * it is the lone parameter of.
 */
export interface BindingNames {
  varDecls: Map<string, number[]>;
  fnDecls: Map<string, number[]>;
  arrows: Map<string, number[]>;
}

const DECLARED_HEAD = /(?:const|let|var|function|class)\s+/y;
const NAME = /[\w$]+/y;
const NAMES = /[\w$]+/g;
/** Below this a text is always read through; above it, up to this many times its length. */
const READ_ALWAYS = 20_000;
const READ_TIMES = 4;

const isWordChar = (c: number): boolean => (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95;
const isNameChar = (c: number): boolean => isWordChar(c) || c === 36;
const BLANK = /\s/;

/**
 * The names bound at `sites`, for names of `[\w$]` alone, or null when the
 * destructurings run on into each other (`for (const [a] of b)`, with no `;`
 * or `=` after) for so long that reading each would cost the square of the text.
 */
export function bindingNames(code: string, sites: BindingOffsets): BindingNames | null {
  const names: BindingNames = { varDecls: new Map(), fnDecls: new Map(), arrows: new Map() };
  const add = (to: Map<string, number[]>, name: string, at: number): void => {
    const list = to.get(name);
    if (!list) to.set(name, [at]);
    else if (list[list.length - 1] !== at) list.push(at);
  };
  /** Where what the keyword at `at` declares starts. */
  const declaredAt = (at: number): number => {
    DECLARED_HEAD.lastIndex = at;
    return DECLARED_HEAD.test(code) ? DECLARED_HEAD.lastIndex : -1;
  };
  const nameAt = (at: number): string | null => {
    NAME.lastIndex = at;
    return at < 0 ? null : NAME.exec(code)?.[0] ?? null;
  };

  let left = Math.max(READ_ALWAYS, code.length * READ_TIMES);
  for (const at of sites.varDecls) {
    const start = declaredAt(at);
    const name = nameAt(start);
    if (name !== null) {
      add(names.varDecls, name, at);
      continue;
    }
    if (start < 0 || (code[start] !== '{' && code[start] !== '[')) continue;
    // A destructuring's names, up to where the pattern stops reading.
    let end = start;
    while (end < code.length && code[end] !== ';' && code[end] !== '=') end++;
    if ((left -= end - start) < 0) return null;
    for (const [run] of code.slice(start, end).matchAll(NAMES)) {
      add(names.varDecls, run, at);
      // The pattern's `\b` also finds a name beside a `$`: `b` in `$b`, `$b` in `a$b`.
      if (!run.includes('$')) continue;
      for (let i = 1; i < run.length; i++) {
        if (isWordChar(run.charCodeAt(i - 1)) !== isWordChar(run.charCodeAt(i))) add(names.varDecls, run.slice(i), at);
      }
    }
  }
  for (const at of sites.fnDecls) {
    const name = nameAt(declaredAt(at));
    if (name !== null) add(names.fnDecls, name, at);
  }
  for (const arrow of sites.arrows) {
    let end = arrow;
    while (end > 0 && BLANK.test(code[end - 1]!)) end--;
    let start = end;
    while (start > 0 && isNameChar(code.charCodeAt(start - 1))) start--;
    if (start < end && code[start - 1] !== '.') add(names.arrows, code.slice(start, end), arrow);
  }
  return names;
}

/** How far a list is read ahead for its `)`; the pattern reads a longer one itself. */
const LIST_READ_AHEAD = 4000;
const BODY_FOLLOWS = /\s*(?::[^=;{]*)?(?:=>|\{)/y;

/**
 * Whether the `(` at `open` may open a parameter list, of any names: false
 * only where no name's pattern (localBindingPatterns' `param`) can match, as
 * no body follows the `)` that closes it. Most lists that hold a name are
 * calls, and each was tried with the pattern of every name in it. `known`
 * keeps the answers for `code`.
 */
export function mayOpenParameterList(code: string, open: number, known: Map<number, boolean>): boolean {
  let may = known.get(open);
  if (may === undefined) known.set(open, (may = readList(code, open)));
  return may;
}

function readList(code: string, open: number): boolean {
  // What closes each bracket still open, innermost last.
  const closers: number[] = [];
  const end = Math.min(code.length, open + LIST_READ_AHEAD);
  for (let i = open; i < end; i++) {
    switch (code.charCodeAt(i)) {
      case 40: closers.push(41); break; // (
      case 91: closers.push(93); break; // [
      case 123: closers.push(125); break; // {
      case 60: // `<`: a type's arguments, where the pattern reads any bracket as text
        if (!BLANK.test(code[i + 1] ?? ' ')) return true;
        break;
      case 41: case 93: case 125:
        // Crossed brackets: the pattern counts each kind on its own.
        if (closers.pop() !== code.charCodeAt(i)) return true;
        if (closers.length === 0) {
          BODY_FOLLOWS.lastIndex = i + 1;
          return BODY_FOLLOWS.test(code);
        }
    }
  }
  return true;
}

const OPENS_A_LIST = /(?<!\b(?:if|while|for|switch|with)\s*)\(/y;

/** Whether the `(` at `open` is the head of an `if`, `while`, `for`, `switch` or `with`, whose names are no parameters. */
export function isControlHead(code: string, open: number): boolean {
  OPENS_A_LIST.lastIndex = open;
  return !OPENS_A_LIST.test(code);
}
