# Side-by-side benchmark

23 December 2026, one Apple silicon Mac. Claude Code with Claude Sonnet 5.5, tools limited to reading,
searching and the tool under test, and no other MCP server or user setting loaded.
Repositories: `elk` (Nuxt), `django`, `excalidraw`. All 180 runs reached the expected answer, checked by script.

Nervura ran from its packaged bundle with the plugin's MCP server, skill and default settings.
CodeGraph 1.6.7, code-review-graph 2.4.0 (CRG) and Graphicle 0.1.27 ran as their own setup configures them. <!-- rebrand-keep -->

## Main tasks: six runs per cell

These four were never used to tune Nervura. Median tokens, then median cost.

| Task | Plain search | Nervura | CodeGraph <!-- rebrand-keep --> | CRG | Graphicle |
|---|---|---|---|---|---|
| List all callers (elk) | **13,631** / $0.0087 | 14,953 / $0.0089 | 18,396 / $0.0108 | 27,002 / $0.0160 | 19,105 / $0.0095 |
| Trace a save to SQL (Django) | 39,726 / $0.0427 | 51,472 / $0.0492 | 45,502 / $0.0597 | 39,222 / $0.0349 | **31,722** / $0.0293 |
| Explain a re-render (Excalidraw) | 71,057 / $0.0654 | **33,352** / $0.0419 | 48,482 / $0.0636 | 77,529 / $0.0633 | 97,203 / $0.0709 |
| Look up one setting (Django) | **12,602** / $0.0032 | 13,908 / $0.0033 | 16,869 / $0.0037 | 15,932 / $0.0036 | 18,038 / $0.0037 |
| **Sum** | 137,016 / $0.120 | **113,685 / $0.103** | 129,249 / $0.138 | 159,686 / $0.118 | 166,067 / $0.113 |

## Tuning tasks: three runs per cell

Nervura was tuned on these, so they are weaker evidence.

| | Plain search | Nervura | CodeGraph <!-- rebrand-keep --> | CRG | Graphicle |
|---|---|---|---|---|---|
| Sum of four medians | 98,663 / $0.095 | **90,299** / $0.095 | 143,754 / $0.151 | 136,894 / $0.104 | 137,613 / **$0.088** |

## How cost is counted

Claude caches text it has just seen, so a repeated question is cheaper the second time. CodeGraph was asked <!-- rebrand-keep -->
word for word the same questions as in a batch run minutes earlier, and its bill fell to $0.059, below what new questions cost.
The tables therefore price every run by one rule: the fixed start of the session is read from the cache, and everything
added later is written once and read again on each turn. The same prices reproduce all 180 real bills.
As billed, the main tasks cost: Nervura $0.090, CodeGraph $0.059, CRG $0.117, Graphicle $0.112, plain search $0.118. <!-- rebrand-keep -->

## Limits

- Six runs are few, and single tasks vary by up to a factor of two. One task gives most of Nervura's gain.
- Agents never called CRG or Graphicle in any run, so those columns show the overhead of having them installed.
- They called Nervura on the flow questions only, and used text search for callers and settings.
- These tasks are short questions. The next section measures a long session.
- They ran before answers about named symbols were made shorter, so they do not show the current version exactly.

## Long session: 12 questions, five sessions each

24 December 2026. One Claude Sonnet 5.5 session asks 12 questions about Django, the last four returning to code from
the first four. Compaction was set to 100,000 tokens. The questions and checks were fixed before the first run. Median, with the lowest and highest:

| | Tokens | Cost | Tool calls | Sessions compacted |
|---|---|---|---|---|
| Plain search | **1,211,097** (775,566–1,364,014) | **$0.508** (0.389–0.549) | 28 | 0 of 5 |
| Nervura | 1,404,719 (1,369,752–1,446,466) | $0.543 (0.523–0.639) | **26** | 2 of 5 |

- Both found the functions the questions expect, so the check does not separate them.
- Nervura's answers averaged about 9,500 characters and a plain search call about 2,700. Everything returned is paid for again on each later turn.
- The cost ranges overlap. The token ranges do not.
- Nervura's shorter answers were tuned on queries recorded from an earlier round of these questions, so this favours Nervura if anything.
- One model and one project, and Django is code the model already knows. No session edited code.
