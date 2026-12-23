#!/usr/bin/env node
/**
 * Rewrite upstream CodeGraph's user-facing names to Nervura's, so an upstream
 * merge can be passed through the same rules. Idempotent.
 *
 *   node scripts/rebrand.mjs [--dry-run] <file or directory>...
 *
 * In TypeScript and JavaScript only string, template and regex literals change,
 * so identifiers, imports and comments keep upstream's names. Other text files
 * change everywhere. A line containing `rebrand-keep` or `colbymchenry`
 * (attribution) is left alone, as are `CODEGRAPH_*` variables, `codegraph.db`,
 * `codegraph.lock`, the codegraph-kernel crate and source file names.
 */
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

// What may precede a name: not part of a path, package or identifier, though an
// escaped newline or tab in a literal (`\ncodegraph init`) is fine.
const BEFORE = String.raw`(?<=^|\\[nrt]|\\\\|[^A-Za-z0-9_$./@\\-])`;
const TOOLS = 'explore|node|search|callers|callees|impact|files|status|context|trace';

const RULES = [
  // MCP tool names, also inside `mcp__codegraph__codegraph_explore` and regexes.
  [new RegExp(String.raw`mcp__codegraph(?![A-Za-z0-9-])`, 'g'), 'mcp__nervura'],
  [new RegExp(String.raw`(?<![A-Za-z0-9])codegraph_(?=(?:${TOOLS})(?![A-Za-z0-9])|[*({<'"\x60$/]|$)`, 'g'), 'nervura_'],
  // The index folder, the home state folder and their `-wsl` style siblings.
  [/(?<![\w$)\]])\.codegraph(?!\w)/g, '.nervura'],
  // The launcher inside the bundle.
  [/(\bbin[\\/]+)codegraph(?![\w-]|\.(?:js|ts)\b)/g, '$1nervura'],
  [/(?<![A-Za-z0-9_./@\\-])codegraph\.json\b/g, 'nervura.json'],
  // The bundle's folder and archive name, and `/codegraph/.test(toolName)`.
  [/\bcodegraph-(?=\$\{TARGET\}|<target>)/g, 'nervura-'],
  [/(?<=\/)codegraph(?=\/[gimu]*\.test\b)/g, 'nervura'],
  [new RegExp(String.raw`(?<=^|\\[nrt]|[^A-Za-z0-9_$.-])Code[Gg]raph(?![A-Za-z0-9_]|\.[a-z])`, 'g'), 'Nervura'],
  // The command, server name, markers and anything named after them.
  [new RegExp(String.raw`${BEFORE}codegraph(?![A-Za-z0-9_]|-kernel|\.(?:db|ts|js|json|lock)\b)`, 'g'), 'nervura'],
];

const CODE = new Set(['.ts', '.mts', '.js', '.mjs', '.cjs']);
const TEXT = new Set(['.md', '.svelte', '.css', '.html', '.json', '.sh', '.yml', '.yaml']);
const SKIP = new Set(['node_modules', 'dist', 'fixtures', 'CHANGELOG.md', 'NOTICE.md', 'LICENSE', 'package-lock.json', 'rebrand.mjs']);

function rewrite(chunk, line) {
  if (/rebrand-keep|colbymchenry/.test(line)) return chunk;
  // A literal holding a script that loads the engine names the class, not the product.
  const code = /\brequire\(/.test(line);
  return RULES.reduce((out, [pattern, to]) => (code && to === 'Nervura' ? out : out.replace(pattern, to)), chunk);
}

/** Rewrite `source[start, end)` line by line, so the keep markers apply per line. */
function rewriteRange(source, start, end) {
  let pos = start;
  return source.slice(start, end).split('\n').map((chunk) => {
    const from = source.lastIndexOf('\n', pos - 1) + 1;
    const to = source.indexOf('\n', pos);
    pos += chunk.length + 1;
    return rewrite(chunk, source.slice(from, to === -1 ? source.length : to));
  }).join('\n');
}

function literalRanges(file, source) {
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const ranges = [];
  const visit = (node) => {
    const k = node.kind;
    if (
      k === ts.SyntaxKind.StringLiteral ||
      k === ts.SyntaxKind.RegularExpressionLiteral ||
      (k >= ts.SyntaxKind.FirstTemplateToken && k <= ts.SyntaxKind.LastTemplateToken)
    ) {
      // Past a regex's opening slash, so `/codegraph init/` is not read as a path.
      const lead = k === ts.SyntaxKind.RegularExpressionLiteral ? 1 : 0;
      ranges.push([node.getStart(tree) + lead, node.getEnd()]);
    }
    ts.forEachChild(node, visit);
  };
  visit(tree);
  return ranges;
}

function transform(file, source) {
  if (!CODE.has(path.extname(file))) return rewriteRange(source, 0, source.length);
  let out = '';
  let last = 0;
  for (const [start, end] of literalRanges(file, source)) {
    out += source.slice(last, start) + rewriteRange(source, start, end);
    last = end;
  }
  return out + source.slice(last);
}

function* files(target) {
  if (SKIP.has(path.basename(target))) return;
  if (fs.statSync(target).isDirectory()) {
    for (const entry of fs.readdirSync(target)) yield* files(path.join(target, entry));
  } else if (CODE.has(path.extname(target)) || TEXT.has(path.extname(target))) {
    yield target;
  }
}

const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const targets = args.filter((a) => a !== '--dry-run');
if (targets.length === 0) {
  console.error('usage: node scripts/rebrand.mjs [--dry-run] <file or directory>...');
  process.exit(1);
}

let changed = 0;
for (const target of targets) {
  for (const file of files(target)) {
    const source = fs.readFileSync(file, 'utf8');
    const out = transform(file, source);
    if (out === source) continue;
    changed++;
    if (!dryRun) fs.writeFileSync(file, out);
    else {
      const after = out.split('\n');
      source.split('\n').forEach((line, i) => {
        if (line !== after[i]) console.log(`${file}:${i + 1}: ${line.trim()}  =>  ${after[i].trim()}`);
      });
    }
  }
}
console.error(`${dryRun ? 'would change' : 'changed'} ${changed} file(s)`);
