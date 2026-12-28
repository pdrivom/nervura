# Code map against plain search

**Result, 28 December 2026: the map failed its first test and passed the second, after a fix.** At first no agent asked for it, and
it cost 2.0% more than plain search (95% range -9.4% to +14.2%). Once Nervura's instructions told agents to ask for it, every agent
did, and broad questions cost **36.6% less** than plain search (-41.7% to -22.9%). See [Retest results](#retest-results).

Does the one-screen map make a broad question about a project cheaper than plain search? The method and the
rule were written and committed before the first run.

## Method

- **Setups:** plain search (no tool added), Nervura before the map, Nervura with the map. The two Nervura setups use the
  same plugin files and the same index. Only the program differs.
- **Projects:** gin, Spring Petclinic, ripgrep, Django and VS Code.
- **Questions:** "Give me an overview of this project's architecture: the main parts, what each one does, how they connect,
  and where the program starts." and "I am new to this codebase. How is it organised, and where should I start reading?"
  Neither mentions Nervura. The agent decides whether to use it and what to ask it.
- **Runs:** 4 for each project, question and setup: 120. The three setups run side by side in random order, four at a time.
- **Agent:** Claude Code with Claude Sonnet 5.5, high effort, limited to reading, searching and the tool under test. It has
  its own configuration folder, with no user or project settings.
- **Notes hooks off:** the hooks that carry notes from one session to the next are removed, so no run can learn from another.
- **Spending:** at most $0.60 a run, and no new run starts if it could take the total past $20.

## What counts

- **Cost** is as billed, and also priced by the rule in [side-by-side.md](side-by-side.md#how-cost-is-counted), which leaves
  out the luck of what was cached. The second is the one the rule below uses.
- **Quality** is the share of 7 to 10 facts for each project that the answer mentions: its main folders and where it starts.
  The list was made from the projects' folders and build files. It does not catch a wrong statement, so answers are also read.

## The rule, set before the runs

The map ships only if both hold:

1. The sum of the ten median costs with the map is below plain search's, and so is the whole 95% range of the difference
   (drawing the runs again at random, 4,000 times).
2. The facts found with the map are no more than 5 points below plain search's.

Runs that fail or reach the spending limit are reported and not replaced.

## Changed after a first pilot, before any run that counts

Twelve pilot runs on gin and Petclinic cost $0.80 and are left out. Nervura's server had not started in any of them: the
option that keeps other servers out also blocked the one in the plugin. The server is now named to Claude Code directly, with
the same command. Claude Code's own memory is off, its version is fixed at 2.1.358, and `git ls-files`, `grep`, `rg`, `sort`,
`cut` and `tr` are allowed in every setup, because a harmless listing had been refused in all of them. The questions, the facts
and the rule are as they were.

A second pilot of twelve runs, on gin and ripgrep, cost $0.61 and is left out too. The setup had turned off the background
server that Nervura's sessions share, so two runs on one project competed for its index and the server failed in 4 of 8 runs.
It is now on, as in the plugin, and each build has its own home folder.

A first round of 30 runs cost $1.69 and is left out as well. The two builds' servers met on one socket in the shared temporary
folder, so either could have answered for the other. Each build now has its own temporary folder. The $3.10 spent on
everything left out counts toward the $20.

## A second test, added before the runs that count

In that round no agent asked Nervura a broad question: with the map there, 4 of 10 agents used Nervura, always with the names
of functions, and none saw the map. The runs above can then only show that the map goes unused. Two setups are added to learn
whether it helps an agent that does ask: Nervura before the map and with it, where the question ends with "Begin by asking
nervura_explore for an overview of the project." Four runs each, mixed in with the others. **They do not count for the rule**,
because nobody using Nervura writes that sentence. If agents do not see the map in the first test, a lower cost there is not
the map's doing and does not pass the rule.

## Results

200 runs, all finished, every Nervura server connected. They cost $9.57, and $12.67 with everything left out. Each figure is
the sum of the ten questions' medians, priced by the rule in side-by-side.md.

| Setup | Cost | Against plain search, 95% range | Tool calls | Facts | Used Nervura | Saw the map |
|---|---|---|---|---|---|---|
| Plain search | $0.532 | | 42.5 | 100% | | |
| Nervura before the map | $0.550 | +3.5% (-7.3 to +14.8) | 36.5 | 99.3% | 18 of 40 | |
| Nervura with the map | $0.543 | +2.0% (-9.4 to +14.2) | 37 | 99.8% | 18 of 40 | **0 of 40** |
| *Told to ask:* before the map | $0.406 | -23.7% (-30.6 to -10.8) | 31 | 100% | 40 of 40 | |
| *Told to ask:* with the map | $0.370 | -30.4% (-37.7 to -19.1) | 25.5 | 99.4% | 40 of 40 | 14 of 40 |

As billed, the map's setup cost 5.5% more than plain search (-8.4 to +16.8).

- **Rule 1, cost: not met.** The cost was not below plain search's.
- **Rule 2, facts: met.** 99.8% against 100%.

### What it shows

- **Agents do not ask for the map.** They began by listing files. When they used Nervura it was to follow named functions.
- **Told to ask, agents spent less, but most of that is not the map's doing.** The old build saved nearly as much. With the map
  the cost was 8.8% lower than that, and the range, -21.3% to +3.4%, includes zero.
- **Even then most questions missed the map.** Agents wrote "project overview: main entry point, crates, and architecture" or
  "main packages, entry points, and architecture of django", and one word outside the map's list is enough to miss it. Others
  added class names or parts such as "controllers, repositories", and got the usual answer, as intended.

### Limits

- One model, five projects, four runs for each cell. The facts were easy: nearly every answer had them all. Four answers, all from the
  last setup, were read. The line numbers they gave were right, and one gave a wrong reason for a true link between two Django
  folders. The rest were scored by the list alone.
- A command was refused in 9 plain, 7 and 11 unprompted Nervura, 9 told-to-ask runs before the map and none with it. That favours
  the last row a little.
- The Mac was busy, so times are not compared. A question naming `main.ts` took Nervura over a minute on VS Code, in both builds.
- Nervura's tool was in the agent's list from the start. A host that loads tools only when searched for may see it used less.

## Retest after a fix, written before it ran

Two things changed. Nervura's instructions and its tool's description now tell the agent to ask it for "project architecture
overview" before listing files. And a question that opens with "project overview:" may go on to list ordinary kinds of parts,
such as crates or controllers, and may name the project.

- **Setups:** plain search; the new instructions **without** the map (such a question gets the usual answer); the new
  instructions with the map. The middle one separates the map from the habit of asking Nervura first.
- **Projects:** Spring Petclinic, Django and VS Code again, with Express and Redis, which the fix was not based on.
- **Questions, new:** "What are the main modules in this codebase, what does each do, and how do they fit together?" and
  "Explain how this repository is structured and which files to read first."
- **Runs:** 4 each, 120 in all, at most $0.25 a run and $7 in total. Everything else is as above.

**The map ships only if all three hold:** its cost is below plain search's with the whole 95% range below zero; its facts are no more than
5 points below; and at least half of its runs saw the map. If the setup without the map costs the same or less, the saving is
the instructions' and the report must say so.

## Retest results

120 runs, none failed, $5.21. Cost is the sum of the ten questions' medians, priced as above.

| Setup | Cost | Against plain search (95% range) | Tool calls | Facts | Used Nervura | Saw the map |
|---|---|---|---|---|---|---|
| Plain search | $0.506 | | 35 | 99.8% | | |
| New instructions, no map | $0.482 | -4.6% (-10.4 to +8.3) | 37.5 | 100% | 40/40 | 1/40, by mistake |
| **New instructions and the map** | **$0.321** | **-36.6% (-41.7 to -22.9)** | 28 | 99.6% | 40/40 | **40/40** |

As billed, the map against plain search was -41.5% (-45.4 to -23.6).

**All three parts of the rule hold, so the map passes.** The saving is the map's and not only the instructions': against the same
instructions without it, it cost 33.5% less (-39.7 to -21.8).

It did not win everywhere. "Which files to read first" cost more with the map on Redis (4.0 cents against 3.6) and Express (2.3
against 2.1), and about the same on Django. The largest savings were on VS Code and Spring Petclinic.

### Questions about specific code

A smaller check, added after the retest and not part of the rule: four questions about specific code (Redis, ripgrep, Spring
Petclinic, Django), two runs each, the build before all of this against the new one. The new one cost 4.7% less (-15.1 to +7.8),
which is no measurable difference, and no run got the map. $1.17 with the runs left out below.

### What went wrong

- The build without the map was patched the wrong way round: it held the map back from broad questions and sent it for specific
  ones. One of its 40 runs asked a specific question and got the map. Without that run the map is 33.0% cheaper than that setup
  (-39.5 to -22.1), and nothing about plain search changes.
- That build's background servers then answered the first "before" runs of the smaller check. Those 7 runs were left out
  and run again with the servers stopped.

### Limits of the retest

- One model, five projects, four runs for each cell, and questions that ask for an overview outright.
- The instructions name the exact words to ask, and every agent used them. Other wordings were tested only by unit tests.
- Four answers with the map were read and compared with the source. Two had a slip: one gave the map's count for a VS Code
  folder (about 4,300) as its size, though the map counts only indexed files that are not tests (git tracks 7,151); one said a controller has
  most of Petclinic's 17 routes, and it has 7. The rest were scored by the list alone.
  After the retest the map's first line was changed to say that its counts leave out tests. The runs did not have that line.
- A command was refused in 17 plain runs, 10 without the map and 11 with it. That may favour Nervura a little.
