# How much context does a project map use?

We asked `nervura_explore` two questions on each checkout. The baseline for either question is the root listing from `git ls-tree --name-only HEAD` plus the first 80 lines of the root README. Each cell counts one result with tiktoken's o200k_base encoding.

| Checkout | Listing + README | Project architecture overview | Where do I start? |
| --- | ---: | ---: | ---: |
| Gin 83c3daf | 1,189 | 319 | 319 |
| Spring Petclinic 3be767b | 1,075 | 523 | 523 |
| ripgrep 496a9db | 1,490 | 626 | 840 |
| Django bb4be85 | 590 | 756 | 756 |

The map used fewer tokens on three projects. On Django it used 166 more per question. We stopped a fifth run on VS Code when the test machine ran low on disk space.

The map includes links between folders and suggested entry points. The listing includes files outside the index and the README can include installation or usage advice. These counts measure the text returned by each approach. They say nothing about whether an agent could answer correctly from that text or how many follow-up calls it would make.
