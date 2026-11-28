# Diff two texts faster — R1

[![make.fun · diff-speed-01-run-20261126](https://make.fun/badge/diff-speed-01-run-20261126.svg)](https://make.fun/bounty/diff-speed-01-run-20261126?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)
[![rank](https://make.fun/badge/diff-speed-01-run-20261126/Iyannn11/diff-speed-20261127/rank.svg)](https://make.fun/bounty/diff-speed-01-run-20261126/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)
[![reward](https://make.fun/badge/diff-speed-01-run-20261126/Iyannn11/diff-speed-20261127/reward.svg)](https://make.fun/bounty/diff-speed-01-run-20261126?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)

A faster drop-in for makefun-diff 1.0.0: `solve.js` returns byte-identical
patches for every input, with less CPU time. Same algorithm (Myers's
greedy search with the deletion tie-break, prefix/suffix trim, 3-line
context hunks), faster implementation: lines are offset ranges plus one
32-bit hash each, the search runs on integers in a flat Int32Array with no
per-step allocation, and the script is rebuilt by walking that table
backwards.

Verified on the practice set: 4/4 answers byte-identical to the
reference, 24 hand-built edge cases and 300 fuzz cases byte-identical to
makefun-diff 1.0.0's own output, and ~2.4x faster than the house baseline
on the same machine and cases (median user CPU ~1.0s vs ~2.4s).

Bounty: https://make.fun/bounty/diff-speed-01-run-20261126
