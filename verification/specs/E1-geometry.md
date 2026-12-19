# E1 — does a drag path touch a covered place

Production: `crosses(r, a, b)` in `src/visual-frame.ts`, used by `aim()` to refuse a drag whose straight path touches a
password field or an element of `privacy.maskSelectors`. Reference: `verification/oracles/segment-rect.mjs`.

## Input domain
- A rectangle `{x, y, w, h}` in CSS pixels of the viewport, `w ≥ 0`, `h ≥ 0`. It is the closed set
  `[x, x + w] × [y, y + h]`.
- Two points `a`, `b`: the closed segment `a → b`.
- Numbers are finite. The reference reads a BigInt or a safe integer as itself, a decimal string (`"12.375"`) as its
  decimal value, and any other JS number as the exact binary value the double holds (0.1 is read as
  3602879701896397 / 2^55: that is what production receives).

## Invalid inputs
NaN, ±Infinity, a negative width or height, a string that is not a plain decimal. The reference throws `RangeError`.
Production does not check: in `aim()` the points have already passed `pointProblem` and `inImage`, and the covers come
from `getBoundingClientRect` filtered to finite and positive sizes.

## Observable effect
`true`: the segment and the rectangle share at least one point; the drag is refused (`masked_target`) before input.
`false`: they share none.

## Invariants
1. Touching counts: an end on an edge, a path along an edge, a path that touches only a corner → `true`.
2. A segment of no length is its point: `crosses(r, a, a) = a ∈ r`.
3. A rectangle of no width or no height is a line or a point and is still protected.
4. Reversal: `crosses(r, a, b) = crosses(r, b, a)`.
5. An end inside ⇒ `true`. Disjoint ranges on either axis ⇒ `false`.
6. Translation by a vector that keeps every value exact does not change the answer.
7. The answer is worked out, not sampled: a cover one pixel wide between two far ends is touched (the 1.4.0 class).

## Assumptions
- The covers listed for a frame and read again at `aim()` are the places that must be protected; how they are found
  is outside E1.
- A drag sends its moves along the straight line from `a` to `b` (8 equal parts); the pointer never leaves that line.

## Exclusions
- What the browser does between two moves (a pointer path in the operating system) is not modelled.
- A cover that moves during the drag (checked once, at `aim()`) — that is E3's question, not E1's.
- Float behaviour outside the tested range (|values| up to 2^23, binary fractions down to 1/128, two-place decimals).

## Formulation of the reference
Separating axes: two closed convex sets in the plane are disjoint exactly when, on some side normal of either, their
projections are strictly apart. The candidate axes are x, y (the rectangle) and the segment's normal. A second,
unrelated formulation (the parameter t, one interval per axis) is exported as `touchesByParameter` and cross-checked.
Neither is a copy of the Liang–Barsky clipping in production.

## Known counterexamples
- 1.4.0 (historical): the path was sampled at 25 points; a 1 px strip at x = 501 between ends (0, 300) and (1200, 300)
  was missed. Fixed in 1.4.1 by `crosses`.
- v1.4.1 against E1: none found — exhaustive grid of 345 744 cases, 20 000 seeded cases (seed 20261219), 5 000
  property cases (seed 20261220), 2 000 strip cases (seed 20261221).
