/**
 * The lines of a file that are code, for an answer that leaves comments out.
 *
 * A line is dropped only when it is surely a comment, a docstring or blank: a
 * dropped line of code would make the answer wrong, a comment left in only
 * makes it longer. So a language is handled when its strings can be told from
 * its comments, and any other keeps all its lines.
 */
import { stripCommentsForRegex, type CommentLang } from '../resolution/strip-comments';
import type { Language } from '../types';

export const COMMENT_SYNTAX: Partial<Record<Language, CommentLang>> = {
  typescript: 'typescript', tsx: 'typescript', arkts: 'typescript', javascript: 'javascript', jsx: 'javascript',
  svelte: 'typescript', vue: 'typescript', astro: 'typescript',
  java: 'java', kotlin: 'java', scala: 'java', dart: 'java', solidity: 'java', csharp: 'csharp', swift: 'swift',
  c: 'c', cpp: 'cpp', objc: 'c', go: 'go', rust: 'rust', php: 'php', ruby: 'ruby',
};

/** A string the comment scan reads wrongly: a text block, a C++ or Rust raw string, a heredoc. */
export const UNREADABLE_STRING = /"""|'''|\bu?8?[LU]?R"|\br#*"|<<[-~]?['"]?[A-Za-z_]/;

const HASH_COMMENTS: ReadonlySet<Language> = new Set<Language>(['php', 'ruby']);

/** Whether each line (0-based) of a file is code. */
export function codeLines(lines: readonly string[], language: Language): boolean[] {
  if (language === 'python') return pythonCodeLines(lines);
  const syntax = COMMENT_SYNTAX[language];
  const source = lines.join('\n');
  if (!syntax || UNREADABLE_STRING.test(source)) return lines.map((line) => line.trim() !== '');
  const stripped = stripCommentsForRegex(source, syntax).split('\n');
  const opensComment = HASH_COMMENTS.has(language) ? /^\s*(\/\/|\/\*|\*|#(?!\[))/ : /^\s*(\/\/|\/\*|\*)/;
  return lines.map((line, i) => stripped[i]!.trim() !== '' || (line.trim() !== '' && !opensComment.test(line)));
}

/** A string left open runs to the end of its line: looking for its end from each quote after it takes quadratic time. */
const PYTHON_STRING_OR_COMMENT = /"""|'''|"(?:\\.|[^"\\])*("|\\\r?$)?|'(?:\\.|[^'\\])*('|\\\r?$)?|#.*/g;
/** The rest of a string that a backslash carried over from the line before. */
const PYTHON_STRING_REST: Record<string, RegExp> = { '"': /(?:\\.|[^"\\])*("|\\\r?$)?/y, "'": /(?:\\.|[^'\\])*('|\\\r?$)?/y };

/** The quote left open at the end of `line`, given the one open at its start: a triple one, or one a backslash carries over. */
function openQuoteAfter(line: string, open: string | null): string | null {
  let at = 0;
  for (;;) {
    if (open?.length === 3) {
      const close = line.indexOf(open, at);
      if (close < 0) return open;
      at = close + 3;
    } else if (open) {
      const rest = PYTHON_STRING_REST[open]!;
      rest.lastIndex = at;
      const [text, end] = rest.exec(line)!;
      if (end?.startsWith('\\')) return open;
      at += text.length;
    }
    open = null;
    PYTHON_STRING_OR_COMMENT.lastIndex = at;
    const next = PYTHON_STRING_OR_COMMENT.exec(line);
    if (!next) return null;
    at = next.index + next[0].length;
    if (next[0] === '"""' || next[0] === "'''") open = next[0];
    else if ((next[1] ?? next[2])?.startsWith('\\')) return next[0][0]!;
  }
}

function pythonCodeLines(lines: readonly string[]): boolean[] {
  let open: string | null = null;
  let inDocstring = false;
  /** In a `def` or `class` header, then right after it, where a docstring stands. */
  let header: 'none' | 'open' | 'ended' = 'none';
  return lines.map((line) => {
    const text = line.trim();
    if (open) {
      const code = !inDocstring;
      if (line.includes(open)) inDocstring = false;
      open = openQuoteAfter(line, open);
      return code;
    }
    if (text === '' || text.startsWith('#')) return false;
    if (header === 'ended') {
      header = 'none';
      if (/^[rRuU]?("""|''')/.test(text)) {
        open = openQuoteAfter(line, null);
        inDocstring = open?.length === 3;
        return false;
      }
    }
    if (/^(async\s+def|def|class)\b/.test(text)) header = 'open';
    if (header === 'open' && /:\s*(#[^]*)?$/.test(text)) header = 'ended';
    open = openQuoteAfter(line, null);
    return true;
  });
}
