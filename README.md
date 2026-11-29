# Rubik's Cube Solver — make.fun bounty rubiks-cube-solver-01-run-20261129

A fast, deterministic Rubik's Cube solver in Node 22 (TypeScript, erasable
syntax only, no dependencies). One run answers all 10 cubes of a set.

## How it works

`main.ts` reads each `cube.txt` (54-letter Kociemba facelet string) and writes
`solution.txt` — a whitespace-separated move string in the half-turn metric.

`solver.ts` implements Herbert Kociemba's two-phase algorithm from scratch:

- **Cubie model** — corner/edge permutation + orientation, with the six face
  turns as permutation/orientation tables.
- **Coordinates** — corner twist (2187), edge flip (2048), and permutation
  indices for the slice edges and the URF–DLF / UR–DF cubie runs.
- **Tables** — move tables and breadth-first pruning tables for both phases,
  built once at startup (~2 s).
- **Search** — iterative-deepening phase 1 into the subgroup
  `<U, D, R2, F2, L2, B2>`, then phase 2 inside it. The budget is counted in
  search nodes only — never in wall-clock time and never random — so two runs
  produce byte-identical output.

## Strategy

The two-phase search depends on which axis plays U/D, so each cube is solved
in all six axis orientations:

1. **Screen** — a quick first solution (≤ 22 moves) in every orientation.
2. **Improve** — 3,000,000 search nodes per orientation, keeping only
   solutions shorter than the best found so far.
3. **Verify** — every candidate is replayed on the original cube before it is
   written; a candidate that does not solve falls back to the screened
   solutions, so every cube is always answered in the stated format.

## Measured results (local, this machine)

| Set | House baseline two-phase 1.0.0 | This solver |
| --- | --- | --- |
| Practice (round 34353514) | 564,967 | **684,838** |
| Fresh set A (own seed) | 590,562 | **737,874** |
| Fresh set B (own seed) | 594,357 | **717,040** |

Practice solutions: 16, 19, 20, 20, 17, 20, 20, 19, 20, 20 moves.
Runtime ≈ 13 s per 10-cube set (limit 60 s); two runs byte-identical.

## Run locally

```sh
node main.ts   # reads MAKEFUN_INPUT_DIR (default /input), writes MAKEFUN_OUTPUT_DIR (default /output)
```

## Licence

MIT. The two-phase algorithm follows Herbert Kociemba's published method;
this implementation was written from scratch for this bounty.
