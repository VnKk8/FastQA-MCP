# Verification of the visual-targeting safety core

Development only. Nothing here is shipped: the package publishes `dist`, `skills` and `README.md` (`files` in
`package.json`). No dependency is added; everything is plain ESM on Node built-ins.

Three pieces of `src/visual-frame.ts` decide whether input reaches a page. Each has a written contract, an independent
reference written from that contract (not from the production algorithm), and Node tests that hold the production
code against the reference.

| | Contract | Reference | Production |
|---|---|---|---|
| E1 | `specs/E1-geometry.md` — does a drag path touch a covered place | `oracles/segment-rect.mjs` (exact BigInt fractions; separating axes, cross-checked by the path parameter) | `crosses` |
| E2 | `specs/E2-scale.md` — the size a frame is returned at, where its points land | `oracles/scale.mjs` (integers and exact fractions) | `frameScale`, `captureFrame`, `aim` |
| E3 | `specs/E3-lifecycle.md` — the life of a frame and of its input; since 1.4.4 also of the page kept for image work | `models/lifecycle.mjs`, `models/image-page.mjs` (pure transitions, breadth-first explorers) | `sendInput`, `releaseHeld`, `mayBeHeld`, the runner's guard; `withImagePage` |

## Commands

```
node --test bench/unit-verified-core.mjs              # F01–F04 and C07–C09, against dist/ (about 20 s)
node verification/models/lifecycle.mjs                # explore the model, print states, transitions, depth, time
node verification/models/lifecycle.mjs --self-test    # inject each invariant violation, print the shortest trace
node verification/models/image-page.mjs [--self-test] # the same for the page kept for image work (1.4.4)
VERIFY_SEED=123 node --test bench/unit-verified-core.mjs   # the random cases from another seed
```

The tests read `dist/`: build first after a change to `src/`. The default seed is 20261219; F01 uses it and the next
two, F02 the two after (20261222, 20261223). A failure prints the seed and the smallest failing case.

## Sections of the test file
- **F01** `crosses` against E1: every path between points of a 7 × 7 grid against every rectangle at 3 × 3 places of
  0–3 × 0–3 px (345 744 cases, zero sizes included); 20 000 seeded cases (large whole numbers, binary fractions,
  two-place decimals, paths that graze a corner, 1 px strips); reversal, an end inside, disjoint ranges, translation,
  point containment; the 1.4.0 class (25 samples miss a 1 px strip).
- **F02** `frameScale` and the mapping against E2: 1:1 when it fits, monotonic, each side a neighbour of the exact
  scaled side, the published limits, points mapped through `aim()` (edges, fractions, the last double below an edge),
  points outside refused, `captureFrame` at 2560 × 1305 and 3840 × 2160 at pixel ratios 1 and 2.
- **F03** the model: every reachable state within the bounds keeps every invariant; each injected defect is found.
- **F04** the model of the page kept for image work (1.4.4): the same two checks.
- **C07–C09** the production `sendInput` with a mouse that records every call: a right button that may still be held,
  a double click cancelled between its presses, a release answered late.

A failing test is a place where the build differs from the contract. The assertions are the contract and are not
weakened to make a test pass. Six tests failed on v1.4.1; what each found and how 1.4.2 answers it is at the end of
`specs/E2-scale.md` and `specs/E3-lifecycle.md`. One assertion was changed with the code: a release answered late was
first written as "a second release is sent at the next call", and is now "the late answer confirms the release", which
is what the model says.

## Assumptions
- The JS number a function receives is the value: the references read a double as its exact binary fraction.
- The stand-in pages answer as told; a real browser is not started.
- The model's assumptions are listed in `specs/E3-lifecycle.md` (an in-order input channel, `fail` = may have run).

## What this does not claim
- A finite enumeration and random tests are not proofs. The grid, the seeds and the model's bounds are stated; a defect
  outside them is not excluded.
- The model is a reference of the intended protocol. That its invariants hold says nothing by itself about the
  TypeScript; only the C tests drive production code, and only for the cases they name.
- The references are checked against each other (E1) and by self-test (E3), not proved correct. A reference with the
  same mistake as production would agree with it.
- Timing, the real browser input pipeline, and the watch and pixel comparison of `visual-watch.ts` are not covered.
