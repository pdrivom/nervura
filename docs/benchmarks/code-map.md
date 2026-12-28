# Code map against plain search

Does the one-screen map make a broad question about a project cheaper than plain search? This part was written and
committed before the first run.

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
