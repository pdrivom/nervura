/**
 * Server-level instructions emitted in the MCP `initialize` response.
 *
 * MCP clients (Claude Code, Cursor, LangChain, OpenAI Agent
 * SDK, …) surface this text in the agent's system prompt automatically,
 * giving the agent a high-level playbook for the codegraph toolset
 * before it sees individual tool descriptions.
 *
 * Goals when editing this:
 *   - Lead the agent to codegraph_explore for any structural/flow question
 *   - Reinforce "explore instead of Read/Grep" for indexed code
 *   - Anti-patterns (don't re-verify with grep; don't hand-reconstruct flows)
 *
 * Keep it tight. The agent reads this every session — long instructions
 * burn tokens. The DEFAULT MCP surface is `codegraph_explore` ALONE (see
 * DEFAULT_MCP_TOOLS in tools.ts) — reference only that tool here. The other
 * tools (node/search/callers/…) stay defined and are re-enablable via
 * CODEGRAPH_MCP_TOOLS, but they are NOT listed to agents, so don't name them.
 */
export const SERVER_INSTRUCTIONS = `# Nervura: an index of this project's symbols and calls

Use \`nervura_explore\` when the question is how code connects: a flow from X to Y, who calls X, what a change to X affects, or where a feature lives. Name the symbols you know; name both ends of a flow. One call usually answers it. Use grep for one literal string, config or docs.

- The source it returns is the current file with line numbers. Edit from it; do not read or grep the same lines again.
- "Not shown above" or a gap marker means the text was cut to save space. Ask again with those names.
- If the answer says a file changed after indexing, read that file.
- If it says the project is not indexed, use your other tools for the rest of the session. Indexing (\`nervura init\`) is the user's choice.
`;

/**
 * Instructions variant sent when the server's own root has NO codegraph index.
 *
 * The tools are still exposed (gating tool availability on whether `./` has an
 * index is the bug behind #964: it breaks monorepos where only sub-projects are
 * indexed, and a server that started before `codegraph init` never surfaces the
 * tools afterward). Instead of an "inactive" note, this variant tells the agent
 * codegraph works **per project**: there's no default project to query, so pass
 * a `projectPath` to any project that HAS a `.codegraph/`. The full single-
 * project playbook ({@link SERVER_INSTRUCTIONS}) is sent instead when the root
 * IS indexed, so the common case stays tight.
 */
export const SERVER_INSTRUCTIONS_NO_ROOT_INDEX = `# Nervura — available (per-project; pass projectPath)

Nervura is a SQLite knowledge graph of a codebase's symbols, edges, and
files (30+ languages): one \`nervura_explore\` call returns the verbatim, line-numbered source
of the relevant symbols PLUS the call paths between them and a blast-radius
summary — replacing a grep + Read loop with one round-trip.

This server started somewhere with no \`.nervura/\` of its own, so there is no
default project — but the tools are available and work **per project**:

- To query a project that HAS a \`.nervura/\` index (e.g. a service inside a
  monorepo, or a second repo), pass its path as \`projectPath\` to
  \`nervura_explore\` (and any other nervura tool). Nervura resolves the
  nearest \`.nervura/\` at or above that path and answers from it — for as many
  projects as you like in one session.
- For a project with no \`.nervura/\`, use your built-in tools (Read/Grep/Glob)
  for that project. Indexing is the user's decision — don't run it yourself, but
  if it comes up they can run \`nervura init\` in a project to enable nervura
  there (a new index is picked up live, no restart).
`;
