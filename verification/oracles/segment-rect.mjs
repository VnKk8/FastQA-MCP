// E1 reference (verification/specs/E1-geometry.md): does the closed segment A→B touch the closed rectangle
// {x, y, w, h}? Written from the contract, not from visual-frame.ts. Exact: every input becomes a BigInt fraction and
// nothing is rounded.
//
// Main formulation: separating axes. Two closed convex sets in the plane are disjoint exactly when some axis among the
// side normals of both shows their shadows (projections) strictly apart. A rectangle's side normals are the x and y
// axes; a segment's is its normal n = (-dy, dx), along which the whole segment casts one value. Touching shadows
// (equal ends) are not apart: an edge or a corner touch counts. A segment of no length has n = (0, 0) and is left to
// the x and y axes: point containment. A rectangle of no width or height is a line or a point and is handled alike.
//
// A second, unrelated formulation (the parameter t of the segment, one interval per axis) is exported as
// `touchesByParameter` so the two references can be checked against each other.

/** An exact number: n / d with d > 0, as BigInts (not reduced; compared by cross-multiplication). */
const R = (n, d = 1n) => ({ n, d });

/**
 * An input as an exact fraction. A BigInt or an integer as itself; a decimal string ("12.375", "-0.5") as its decimal
 * value; any other finite JS number as the exact binary value it holds (0.1 is 3602879701896397 / 2^55, which is what
 * production receives). NaN, Infinity and other strings are refused.
 */
export function exact(v) {
  if (typeof v === 'bigint') return R(v);
  if (typeof v === 'string') {
    const m = /^(-?)(\d+)(?:\.(\d+))?$/.exec(v);
    if (!m) throw new RangeError(`not a decimal: ${JSON.stringify(v)}`);
    const frac = m[3] ?? '';
    const n = BigInt(m[2] + frac) * (m[1] ? -1n : 1n);
    return R(n, 10n ** BigInt(frac.length));
  }
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new RangeError(`not a finite number: ${String(v)}`);
  if (Number.isInteger(v) && Number.isSafeInteger(v)) return R(BigInt(v));
  const dv = new DataView(new ArrayBuffer(8)); dv.setFloat64(0, v);
  const hi = dv.getUint32(0); const lo = dv.getUint32(4);
  const sign = hi >>> 31 ? -1n : 1n; const e = (hi >>> 20) & 0x7ff;
  let m = (BigInt(hi & 0xfffff) << 32n) | BigInt(lo); let p;
  if (e === 0) p = -1074n; else { m |= 1n << 52n; p = BigInt(e) - 1075n; }
  return p >= 0n ? R(sign * (m << p)) : R(sign * m, 1n << -p);
}

const add = (a, b) => R(a.n * b.d + b.n * a.d, a.d * b.d);
const sub = (a, b) => R(a.n * b.d - b.n * a.d, a.d * b.d);
const mul = (a, b) => R(a.n * b.n, a.d * b.d);
const cmp = (a, b) => { const s = a.n * b.d - b.n * a.d; return s < 0n ? -1 : s > 0n ? 1 : 0; };
const lt = (a, b) => cmp(a, b) < 0;
const min = (a, b) => (lt(a, b) ? a : b);
const max = (a, b) => (lt(a, b) ? b : a);

function parse(r, a, b) {
  const w = exact(r.w); const h = exact(r.h);
  if (w.n < 0n || h.n < 0n) throw new RangeError('a rectangle has no negative width or height');
  const x0 = exact(r.x); const y0 = exact(r.y);
  return { x0, y0, x1: add(x0, w), y1: add(y0, h), ax: exact(a.x), ay: exact(a.y), bx: exact(b.x), by: exact(b.y) };
}

/** The point lies in the closed rectangle (edges included). */
export function pointInRect(r, p) {
  const { x0, y0, x1, y1, ax, ay } = parse(r, p, p);
  return !lt(ax, x0) && !lt(x1, ax) && !lt(ay, y0) && !lt(y1, ay);
}

/** E1 by separating axes: true when the closed segment a→b and the closed rectangle r share at least one point. */
export function touches(r, a, b) {
  const { x0, y0, x1, y1, ax, ay, bx, by } = parse(r, a, b);
  // axes 1 and 2, the rectangle's sides: the segment's shadow is [min, max] of its two ends
  if (lt(max(ax, bx), x0) || lt(x1, min(ax, bx))) return false;
  if (lt(max(ay, by), y0) || lt(y1, min(ay, by))) return false;
  // axis 3, the segment's normal: the segment casts the single value c, the rectangle its four corners
  const nx = sub(ay, by); const ny = sub(bx, ax);
  const c = add(mul(nx, ax), mul(ny, ay));
  const sides = [[x0, y0], [x0, y1], [x1, y0], [x1, y1]].map(([x, y]) => cmp(add(mul(nx, x), mul(ny, y)), c));
  if (sides.every((s) => s < 0) || sides.every((s) => s > 0)) return false;
  return true;
}

/**
 * Cross-check by the segment's parameter: P(t) = A + t·(B − A), t in [0, 1]. Per axis, the t for which P lies between
 * the two sides is an interval (all of t, or none, when the segment does not move along that axis); the segment touches
 * the rectangle when the two intervals and [0, 1] share a t.
 */
export function touchesByParameter(r, a, b) {
  const { x0, y0, x1, y1, ax, ay, bx, by } = parse(r, a, b);
  let lo = R(0n); let hi = R(1n);
  for (const [s, e, low, high] of [[ax, bx, x0, x1], [ay, by, y0, y1]]) {
    const d = sub(e, s);
    if (d.n === 0n) { if (lt(s, low) || lt(high, s)) return false; continue; }
    const div = (q) => R(q.n * d.d * (d.n < 0n ? -1n : 1n), q.d * (d.n < 0n ? -d.n : d.n)); // q / d with d > 0 kept
    const t1 = div(sub(low, s)); const t2 = div(sub(high, s));
    lo = max(lo, min(t1, t2)); hi = min(hi, max(t1, t2));
  }
  return !lt(hi, lo);
}
