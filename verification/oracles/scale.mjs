// E2 reference (verification/specs/E2-scale.md): the size a frame's image is returned at for a view of w × h CSS
// pixels, and how a point of that image maps back to the view. Written from the published limits, not from
// visual-frame.ts. Exact: integers and BigInt fractions, and a square root only through integer comparisons.
//
// The contract in short:
//   · a view whose edges are at most FRAME_MAX_EDGE and whose pixels are at most FRAME_MAX_PIXELS is returned 1:1;
//   · a larger one is returned at one uniform scale s < 1, the largest that keeps both limits before rounding; each
//     side of the image is then L·s rounded to a neighbouring whole pixel (floor or ceiling), at least 1;
//   · the image returned never exceeds the published limits (each edge, and width × height);
//   · a point p of an image side W of a view side L lies in the image when 0 ≤ p < W, and maps to p · L / W CSS px;
//     a point outside the image maps nowhere (no clamping into the nearest pixel).

// a finite JS number as the exact fraction it holds
import { exact as exactNumber } from './segment-rect.mjs';

export const FRAME_MAX_EDGE = 2000;
export const FRAME_MAX_PIXELS = 2_600_000;
const E = BigInt(FRAME_MAX_EDGE); const P = BigInt(FRAME_MAX_PIXELS);

const whole = (v, what) => {
  if (!Number.isSafeInteger(v) || v < 1) throw new RangeError(`${what} is a whole number of CSS pixels, at least 1 (got ${v})`);
  return BigInt(v);
};
/** floor(sqrt(n)) for a BigInt n ≥ 0 (Newton's method on integers). */
function isqrt(n) {
  if (n < 2n) return n;
  let x = BigInt(Math.floor(Math.sqrt(Number(n)))) + 1n;
  for (;;) { const y = (x + n / x) / 2n; if (y >= x) break; x = y; }
  while (x * x > n) x--; while ((x + 1n) * (x + 1n) <= n) x++;
  return x;
}

/**
 * Which limit decides the scale: 'none' (1:1), 'edge' (s = E / max(w, h)) or 'pixels' (s = sqrt(P / (w·h))). The two
 * are compared exactly: E / m ≤ sqrt(P / (w·h)) ⇔ E²·w·h ≤ P·m².
 */
export function binding(w, h) {
  const W = whole(w, 'w'); const H = whole(h, 'h'); const m = W > H ? W : H;
  if (m <= E && W * H <= P) return 'none';
  if (m <= E) return 'pixels';
  if (W * H <= P) return 'edge';
  return E * E * W * H <= P * m * m ? 'edge' : 'pixels';
}

/** The two whole pixels a side L of the view w × h may be returned as: floor and ceiling of L·s (each at least 1). */
export function sideRange(L, w, h) {
  const b = binding(w, h); const side = whole(L, 'side');
  if (b === 'none') return [L, L];
  let lo; let hi;
  if (b === 'edge') {
    const m = BigInt(Math.max(w, h)); const num = side * E;
    lo = num / m; hi = num % m === 0n ? lo : lo + 1n;
  } else {
    // L·sqrt(P / (w·h)) = sqrt(P·L² / (w·h)); its floor is isqrt of the floored fraction
    const num = P * side * side; const den = BigInt(w) * BigInt(h);
    lo = isqrt(num / den); hi = lo * lo * den === num ? lo : lo + 1n;
  }
  return [Number(lo > 1n ? lo : 1n), Number(hi > 1n ? hi : 1n)];
}

/** The image sizes the contract allows for a view of w × h, and whether it is returned 1:1. */
export function allowedImage(w, h) {
  return { same: binding(w, h) === 'none', width: sideRange(w, w, h), height: sideRange(h, w, h) };
}

/** The published limits hold for an image of W × H pixels. */
export const withinLimits = (W, H) => W <= FRAME_MAX_EDGE && H <= FRAME_MAX_EDGE && W * H <= FRAME_MAX_PIXELS;

/** A point of an image side lies in the image: 0 ≤ p < side. NaN and infinities do not. */
export const inImage = (p, side) => Number.isFinite(p) && p >= 0 && p < side;

/**
 * Where a point p of an image side W lies on the view side L, exactly, as a BigInt fraction {n, d}; undefined for a
 * point outside the image (it authorizes nothing). p is taken as the exact binary value of the JS number.
 */
export function toCss(p, W, L) {
  if (!inImage(p, W)) return undefined;
  const { n, d } = exactNumber(p);
  return { n: n * BigInt(L), d: d * BigInt(W) };
}


/** Compares a JS number with an exact fraction: -1, 0 or 1. */
export function compareTo(x, q) {
  const { n, d } = exactNumber(x);
  const s = n * q.d - q.n * d;
  return s < 0n ? -1 : s > 0n ? 1 : 0;
}
