# Diff two texts faster — entry for diff-speed-01-run-20261126

[![make.fun](https://make.fun/badge/diff-speed-01-run-20261126.svg)](https://make.fun/bounty/diff-speed-01-run-20261126)
[![rank](https://make.fun/badge/diff-speed-01-run-20261126/Rkasyz/makefun-diff-speed-01-run-20261126/rank.svg)](https://make.fun/bounty/diff-speed-01-run-20261126)
[![reward](https://make.fun/badge/diff-speed-01-run-20261126/Rkasyz/makefun-diff-speed-01-run-20261126/reward.svg)](https://make.fun/bounty/diff-speed-01-run-20261126)

[make.fun bounty: Diff two texts faster, 27 November 2026](https://make.fun/bounty/diff-speed-01-run-20261126)

A faster drop-in for make.fun's own makefun-diff 1.0.0. For each case's input
`{ old, new }`, `run(input)` returns make.fun's own patch of the old text
into the new one, as one string — exactly what makefun-diff 1.0.0 returns,
on every case.

## Files

- `solve.js` — the whole implementation, a dependency-free ES module. It
  exports `run(input)`.
- `main.ts` — the program the harness runs (`node /bot/main.ts`, Node 22):
  reads every case from `/input/cases.json`, answers each one alone with
  `run`, writes `/output/answers.json`.
- `package.json` — `{"type": "module"}`, so the `.js` module loads as ESM.
- `LICENSE` — MIT.

## How it stays exact

The rule is implemented as specified: lines cut after every `\n` (a `\r`
stays part of its line), a last line without `\n` is a line too, two lines
equal only when the same code units, newline or its absence included. The
edit script keeps the common prefix, then the common suffix of what is left;
between them Myers's greedy search, keeping on each diagonal the path that
reaches furthest into the old text, taking the deletion's path when a
deletion and an insertion reach the same point, never moving past either
text's end, pruning no edge diagonal, following every run of equal lines as
far as it goes; the first path to reach both ends is the script. The patch
header is `makefun-diff/1 old=N new=M hunks=H deleted=D inserted=I`, each
hunk holds every change run with up to 3 kept lines before and after it,
two runs at most 6 kept lines apart share a hunk, deletions before
insertions inside a run, and a line that ends its text with no newline is
written with one and followed by a line `%`. Identical texts give the
header line alone.

## How it is faster

- Lines are numbered once per case (a `Map` from line content to a small
  integer), so the search compares integers in typed arrays instead of
  re-comparing strings at every step. The only line that may lack a `\n`
  is the last, and it is numbered apart so it can never be confused with a
  line that has one.
- The Myers trace lives in one flat `Int32Array` (entry `(d, k)` at
  `d*d + 2 + k + d`), not one object per diagonal per depth, and the script
  is recovered by walking that trace back instead of carrying a linked
  list of path components.
- The trace array is scratch workspace kept between calls: every slot the
  search reads was written earlier in the same call, except slots no call
  ever writes, which stay zero. No case's data is ever read while
  answering another case.
- The patch is rendered from slices of the two input texts, so no line
  string is built twice.

## Check locally

From the kit directory:

```
node cli/makefun.mjs grade-local --kit . --bot <path to this directory> --driver docker
```

(Or `--driver process` for the advisory run on this machine.) The kit's
practice set is 4 cases drawn from drand round 34285379; the entry's
answers must be byte-identical to `practice/reference/expected.json` on
all 4. On this machine the whole set runs in about 0.9 s of CPU time
through `main.ts`, against about 1.7 s for the house baseline run the
same way (the diff work alone is about 0.43 s against about 1.44 s).

## Runtime

Node 22, standard library only, no install step, no network, no
environment secrets. The repository is far under the 1 MiB limit.
