# E2 — the size a frame is returned at, and where its points land

Production: `frameScale(w, h)`, the shrink step of `captureFrame()` (image side = `max(1, round(side · k))`,
`kx = shownWidth / width`, `ky = shownHeight / height`) and `inImage()` inside `aim()` (a point maps to `p / kx`).
Reference: `verification/oracles/scale.mjs`.

## Input domain
- A view of `w × h` CSS pixels, whole numbers, `1 ≤ w, h ≤ 20 000` (`checked()` refuses anything else).
- A point `(x, y)` of the returned image, any finite JS numbers (fractions allowed).
- The device pixel ratio plays no part: frames are captured with `scale: 'css'`.

## Invalid inputs
- A view size that is not a whole positive number: the reference throws `RangeError`.
- A point that is NaN, infinite, negative, or `≥` the image side: it maps nowhere and authorizes nothing.

## Observable effects
- The image size `W × H` and the factors `kx = W / w`, `ky = H / h` on the frame.
- For a point of the image, the CSS place `aim()` returns (`at`), or the refusal `out_of_bounds` before anything is sent.

## Invariants
1. 1:1 when the view fits (`max(w, h) ≤ 2000` and `w · h ≤ 2 600 000`): `W = w`, `H = h`, `kx = ky = 1`, nothing is shrunk.
2. Otherwise one uniform scale `s < 1`, the largest that keeps both limits before rounding: `s = min(2000 / max(w, h),
   sqrt(2 600 000 / (w · h)))`. Each side is `L · s` rounded to a neighbouring whole pixel (floor or ceiling), at least 1.
   The reference decides which limit binds and the floor and ceiling exactly (integers only; the square root through
   integer comparisons).
3. **The image returned never exceeds the published limits**: `W ≤ 2000`, `H ≤ 2000`, `W · H ≤ 2 600 000`.
4. A point `p` with `0 ≤ p < W` maps to `p · w / W` (per axis, by the two known sizes), within one division's rounding,
   and lands inside `[0, w)`.
5. A point outside the image is refused (`out_of_bounds`, `sent = false`), never clamped onto the nearest pixel.
6. `frameScale` never grows when either side grows (monotonic), and never exceeds 1.
7. The pixel ratio changes nothing.

## Assumptions
- The shrink function returns an image of the size asked for (the test's stand-in does; a real one may not, and
  `captureFrame` then reads the size it got).
- `aim()`'s other checks (geometry, covers, watch) pass; E2 only looks at the mapping.

## Exclusions
- Zoomed views and the visual viewport offset (refused before E2 applies: `unsupported_geometry`).
- JPEG decoding and the real browser screenshot size.

## Missing exports
`inImage` is not exported; the mapping is reached through the exported `aim()` with a stand-in page (it returns `at`
in CSS pixels). The shrink rounding is reached through the exported `captureFrame()` with a stand-in page and shrink
function. No export was added.

## Counterexamples found in v1.4.1, fixed in 1.4.2
Fixed by `frameSize`: where rounding each side to the nearest would pass a limit, both sides are rounded down. The
test "the image returned never exceeds the published limits" failed on 1.4.1 and passes now.
- **Invariant 3 failed** where the pixel limit binds and both sides round up: the view 1302 × 1997 gives
  `frameScale = 0.99997…`, the image is returned as 1302 × 1997 = 2 600 094 pixels (> 2 600 000). Likewise
  1301 × 1999 → 1301 × 1999 = 2 600 699. A scan of views up to 4000 × 4000 finds 2 261 130 such sizes (of
  12 280 668 that are shrunk); the largest excess found is 1 630 pixels (1486 × 2060 → 1370 × 1899 = 2 601 630), about 0.06 %. The test reports 82 in a
  21 × 21 band near 1300 × 2000.
