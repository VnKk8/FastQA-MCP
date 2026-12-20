// The safety core of visual targeting held against independent references (verification/): whether a drag path touches
// a covered place (F01, E1), the size a frame is returned at and where its points land (F02, E2), the life of a frame
// and its input as a model explored to every reachable state (F03, E3), and three lifecycle cases driven through the
// production sendInput with a mouse that records every call (C07 a right button that may still be held, C08 a double
// click cancelled between its presses, C09 a release answered late). Each test states the contract; one that fails
// shows where the production code differs from it. Development only: nothing here ships.
//
// Random cases come from a seeded generator; a failure prints the seed and the smallest case found.
import test from 'node:test';
import assert from 'node:assert/strict';
import { crosses, frameScale, frameSize, aim, sendInput, releaseHeld, mayBeHeld, captureFrame, VisualRefusal, FRAME_MAX_EDGE, FRAME_MAX_PIXELS } from '../dist/visual-frame.js';
import { touches, touchesByParameter, pointInRect } from '../verification/oracles/segment-rect.mjs';
import { allowedImage, withinLimits, toCss, compareTo, FRAME_MAX_EDGE as EDGE, FRAME_MAX_PIXELS as PIXELS } from '../verification/oracles/scale.mjs';
import { explore, selfTest, RUNS, BOUNDS } from '../verification/models/lifecycle.mjs';
import * as imagePage from '../verification/models/image-page.mjs';

/** mulberry32: a small deterministic generator, so a failing case can be found again from its seed. */
const prng = (seed) => () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const SEED = Number(process.env.VERIFY_SEED ?? 20261219);
const p = (x, y) => ({ x, y });
const show = (c) => JSON.stringify(c);
/** Of several failing cases, the one with the smallest numbers: the easiest to read. */
const smallest = (cases) => cases.slice().sort((a, b) => size(a) - size(b))[0];
const size = (c) => [c.r.x, c.r.y, c.r.w, c.r.h, c.a.x, c.a.y, c.b.x, c.b.y].reduce((s, v) => s + Math.abs(v), 0);

// ---- F01: crosses against E1 ----------------------------------------------------------------------------------------
/** Every case of the list where production and the reference disagree, split by what the disagreement means. */
function compare(cases) {
  const missed = []; const extra = [];
  for (const c of cases) {
    const want = touches(c.r, c.a, c.b); const got = crosses(c.r, c.a, c.b);
    if (want && !got) missed.push(c); else if (!want && got) extra.push(c);
  }
  return { missed, extra };
}
const verdict = (what, { missed, extra }, seed) => {
  const lines = [];
  if (missed.length) lines.push(`${missed.length} paths that touch a cover were let through, e.g. ${show(smallest(missed))} (expected true, got false)`);
  if (extra.length) lines.push(`${extra.length} paths that do not touch a cover were refused, e.g. ${show(smallest(extra))} (expected false, got true)`);
  assert.equal(lines.length, 0, `${what}${seed === undefined ? '' : ` (seed ${seed})`}:\n${lines.join('\n')}`);
};

test('F01 the two references agree with each other (separating axes and the parameter of the path)', () => {
  const rnd = prng(SEED);
  for (let i = 0; i < 3000; i++) {
    const v = () => Math.floor(rnd() * 13) - 4;
    const r = { x: v(), y: v(), w: Math.floor(rnd() * 5), h: Math.floor(rnd() * 5) }; const a = p(v(), v()); const b = p(v(), v());
    assert.equal(touches(r, a, b), touchesByParameter(r, a, b), `seed ${SEED}: ${show({ r, a, b })}`);
  }
});

test('F01 every path on a small grid, every small rectangle (zero sizes included): production agrees with E1', () => {
  const cases = [];
  const pts = []; for (let x = -1; x <= 5; x++) for (let y = -1; y <= 5; y++) pts.push(p(x, y));
  for (let x = 0; x <= 2; x++) for (let y = 0; y <= 2; y++) for (let w = 0; w <= 3; w++) for (let h = 0; h <= 3; h++) {
    const r = { x, y, w, h };
    for (const a of pts) for (const b of pts) cases.push({ r, a, b });
  }
  assert.equal(cases.length, 9 * 16 * 49 * 49);
  verdict('the exhaustive grid', compare(cases));
});

/** Random cases of the kinds that break float arithmetic: large, fractional, and paths that only graze a corner. */
function randomCases(seed, n) {
  const rnd = prng(seed); const out = [];
  const int = (m) => Math.floor(rnd() * m);
  for (let i = 0; i < n; i++) {
    const kind = i % 5;
    if (kind === 0) { // large whole numbers
      const v = () => int(1 << 24) - (1 << 23);
      out.push({ r: { x: v(), y: v(), w: int(1 << 22), h: int(1 << 22) }, a: p(v(), v()), b: p(v(), v()) });
    } else if (kind === 1) { // binary fractions (exact in a double)
      const v = () => (int(1 << 14) - (1 << 13)) / 64;
      out.push({ r: { x: v(), y: v(), w: int(1 << 10) / 128, h: int(1 << 10) / 128 }, a: p(v(), v()), b: p(v(), v()) });
    } else if (kind === 2) { // decimals as a page reports them (two places): the reference takes the double's exact value
      const v = () => Math.round((rnd() * 4000 - 1000) * 100) / 100;
      out.push({ r: { x: v(), y: v(), w: Math.round(rnd() * 30000) / 100, h: Math.round(rnd() * 30000) / 100 }, a: p(v(), v()), b: p(v(), v()) });
    } else if (kind === 3) { // a path through a corner along the diagonal that touches the rectangle there and nowhere else
      const r = { x: int(4000) / 4, y: int(4000) / 4, w: 1 + int(400) / 4, h: 1 + int(400) / 4 };
      const corner = int(4); const cx = corner & 1 ? r.x + r.w : r.x; const cy = corner & 2 ? r.y + r.h : r.y;
      const sx = corner & 1 ? 1 : -1; const sy = corner & 2 ? 1 : -1; // the outward diagonal is (sx, sy); the tangent is (sx, -sy)
      const s = (1 + int(3000)) / 8; const t = (1 + int(3000)) / 8;
      out.push({ r, a: p(cx - sx * s, cy + sy * s), b: p(cx + sx * t, cy - sy * t) });
    } else { // a strip one pixel wide crossed by a long slanted path
      const r = { x: 1 + int(2000), y: int(1000), w: 1, h: 1 + int(1000) };
      const a = p(r.x - 1 - int(3000), r.y + int(r.h + 1)); const b = p(r.x + 2 + int(3000), r.y + int(r.h + 1));
      out.push({ r, a, b });
    }
  }
  return out;
}
test('F01 seeded large, fractional, corner-grazing and strip cases: production agrees with E1', () => {
  verdict('random cases', compare(randomCases(SEED, 20_000)), SEED);
});

test('F01 properties: reversal, an end inside, disjoint ranges, translation, a point is containment', () => {
  const rnd = prng(SEED + 1); const bad = [];
  for (let i = 0; i < 5000; i++) {
    const v = () => (Math.floor(rnd() * 4096) - 2048) / 16;
    const r = { x: v(), y: v(), w: Math.floor(rnd() * 512) / 16, h: Math.floor(rnd() * 512) / 16 }; const a = p(v(), v()); const b = p(v(), v());
    const got = crosses(r, a, b);
    if (crosses(r, b, a) !== got) bad.push(['reversal', { r, a, b }]);
    if ((pointInRect(r, a) || pointInRect(r, b)) && !got) bad.push(['an end inside', { r, a, b }]);
    if ((Math.max(a.x, b.x) < r.x || Math.min(a.x, b.x) > r.x + r.w || Math.max(a.y, b.y) < r.y || Math.min(a.y, b.y) > r.y + r.h) && got) bad.push(['disjoint ranges', { r, a, b }]);
    const dx = Math.floor(rnd() * 64) - 32; const dy = Math.floor(rnd() * 64) - 32; // whole shifts: exact on sixteenths
    if (crosses({ ...r, x: r.x + dx, y: r.y + dy }, p(a.x + dx, a.y + dy), p(b.x + dx, b.y + dy)) !== got) bad.push(['translation', { r, a, b, dx, dy }]);
    if (crosses(r, a, a) !== pointInRect(r, a)) bad.push(['point', { r, a }]);
  }
  assert.deepEqual(bad.slice(0, 3), [], `seed ${SEED + 1}: ${bad.length} property failures`);
});

test('F01 a cover one pixel wide and a corner touched in passing are found', () => {
  const R = { x: 100, y: 100, w: 50, h: 20 };
  for (const [r, a, b, want] of [
    [{ x: 501, y: 0, w: 1, h: 600 }, p(0, 300), p(1200, 300), true],
    [{ x: 501, y: 0, w: 0, h: 600 }, p(0, 300), p(1200, 300), true], // no width: a line, still covered
    [{ x: 501, y: 300, w: 0, h: 0 }, p(0, 300), p(1200, 300), true], // no size at all: a point on the path
    [{ x: 501, y: 301, w: 0, h: 0 }, p(0, 300), p(1200, 300), false],
    [R, p(90, 110), p(110, 90), true], // the top left corner
    [R, p(140, 90), p(160, 110), true], // the top right corner
    [R, p(160, 110), p(140, 130), true], // the bottom right corner
    [R, p(89, 110), p(109, 90), false],
  ]) {
    assert.equal(touches(r, a, b), want, `reference: ${show({ r, a, b })}`);
    assert.equal(crosses(r, a, b), want, `production: ${show({ r, a, b })}`);
  }
});

test('F01 the class of 1.4.0: a path sampled at 25 points misses a strip one pixel wide; the worked-out answer does not', () => {
  const thin = { x: 501, y: 0, w: 1, h: 600 }; const a = p(0, 300); const b = p(1200, 300);
  const sampled = Array.from({ length: 25 }, (_, i) => p(a.x + ((b.x - a.x) * i) / 24, a.y + ((b.y - a.y) * i) / 24)).some((q) => pointInRect(thin, q));
  assert.equal(sampled, false, 'the old sampling would have missed it');
  assert.equal(touches(thin, a, b), true);
  assert.equal(crosses(thin, a, b), true);
  // the same class anywhere: strips between two samples of a 25-point path, for many lengths and places
  const rnd = prng(SEED + 2); const missed = [];
  for (let i = 0; i < 2000; i++) {
    const len = 200 + Math.floor(rnd() * 3000); const y = Math.floor(rnd() * 1000);
    const k = Math.floor(rnd() * 24); const x = Math.floor((len * k) / 24) + 1; // just after a sample
    const r = { x, y: 0, w: 1, h: 1000 };
    if (!crosses(r, p(0, y), p(len, y))) missed.push({ r, a: p(0, y), b: p(len, y) });
  }
  assert.deepEqual(missed.slice(0, 1), [], `seed ${SEED + 2}`);
});

// ---- F02: frameScale and the point mapping against E2 ---------------------------------------------------------------
test('F02 the published limits are the reference\'s', () => {
  assert.equal(FRAME_MAX_EDGE, EDGE); assert.equal(FRAME_MAX_PIXELS, PIXELS);
});

/** The image production returns for a view of w × h: the size captureFrame asks its image to be made (frameSize). */
const productionImage = (w, h) => { const s = frameSize(w, h); return { k: frameScale(w, h), W: s.width, H: s.height }; };
const VIEWS = [[1280, 800], [2000, 1300], [2560, 1305], [3840, 2160], [2001, 100], [1500, 1800], [20000, 1], [1, 20000], [19999, 3],
  [1613, 1613], [1612, 1613], [2600, 1000], [7680, 4320], [1366, 768], [1920, 1080], [2048, 1270], [1301, 1999], [3000, 3000]];

test('F02 frameScale: 1:1 for a view that fits, never more than 1, and never larger as the view grows', () => {
  for (const [w, h] of VIEWS) {
    const k = frameScale(w, h);
    assert.ok(k > 0 && k <= 1, `${w}×${h}: ${k}`);
    assert.equal(k === 1, allowedImage(w, h).same, `${w}×${h}: 1:1 exactly when the view fits`);
  }
  const rnd = prng(SEED + 3);
  for (let i = 0; i < 20_000; i++) {
    const w = 1 + Math.floor(rnd() * 8000); const h = 1 + Math.floor(rnd() * 8000);
    assert.ok(frameScale(w + 1, h) <= frameScale(w, h) && frameScale(w, h + 1) <= frameScale(w, h), `seed ${SEED + 3}: ${w}×${h}`);
  }
});

test('F02 the image size: each side a neighbour of the exact scaled side, for odd and large views', () => {
  const bad = [];
  const rnd = prng(SEED + 4);
  const views = [...VIEWS, ...Array.from({ length: 20_000 }, () => [1 + Math.floor(rnd() * 12000), 1 + Math.floor(rnd() * 12000)])];
  for (const [w, h] of views) {
    const ref = allowedImage(w, h); const got = productionImage(w, h);
    const ok = got.W >= ref.width[0] && got.W <= ref.width[1] && got.H >= ref.height[0] && got.H <= ref.height[1];
    if (!ok) bad.push({ view: [w, h], expected: { width: ref.width, height: ref.height }, got: [got.W, got.H] });
  }
  assert.deepEqual(bad.slice(0, 3), [], `seed ${SEED + 4}: ${bad.length} views`);
});

test('F02 the image returned never exceeds the published limits (each edge, and width × height)', () => {
  const over = [];
  for (const [w, h] of VIEWS) { const g = productionImage(w, h); if (!withinLimits(g.W, g.H)) over.push({ view: [w, h], image: [g.W, g.H], pixels: g.W * g.H }); }
  // a band where the pixel limit decides: views near 1300 × 2000
  for (let w = 1290; w <= 1310; w++) for (let h = 1990; h <= 2010; h++) { const g = productionImage(w, h); if (!withinLimits(g.W, g.H)) over.push({ view: [w, h], image: [g.W, g.H], pixels: g.W * g.H }); }
  const first = over.slice().sort((a, b) => a.view[0] * a.view[1] - b.view[0] * b.view[1])[0];
  assert.equal(over.length, 0, `${over.length} views give an image over ${FRAME_MAX_PIXELS} pixels; the smallest: ${show(first)}`);
});

/** A frame as captureFrame leaves it, over a page that answers as told, for aim() to map points through. */
const aimRig = (w, h, W, H) => {
  const G = { w, h, vw: w, vh: h, sx: 0, sy: 0, dpr: 1, zoom: 1, vx: 0, vy: 0 };
  const sent = []; const looked = [];
  const page = { isClosed: () => false, evaluate: async (_fn, a) => { looked.push([a.x, a.y]); return { geom: G, hit: { kind: 'canvas', tag: 'canvas', role: '', name: '', type: '', disabled: false, masked: false } }; },
    locator: () => ({ evaluateAll: async () => [] }), mouse: new Proxy({}, { get: (_t, k) => async () => { sent.push(k); } }) };
  const frame = { id: 'V-0123abcd', page, geom: G, docGen: 1, inputGen: 1, at: performance.now(), kx: W / w, ky: H / h, width: W, height: H, masks: [] };
  const session = { page, visual: frame, docGen: 1, inputGen: 1, cfg: { privacy: { maskSelectors: [] } } };
  return { session, sent, looked, at: (x, y) => aim(session, { do: 'click', point: { frame: frame.id, x, y } }) };
};

test('F02 a point of the image lands where E2 says, inside the view, for every edge and fractional point', async () => {
  const bad = [];
  for (const [w, h] of [[2560, 1305], [3840, 2160], [1301, 1999], [7680, 4320], [20000, 1], [1280, 800]]) {
    const { W, H } = productionImage(w, h); const r = aimRig(w, h, W, H);
    const below = (n) => n - n * Number.EPSILON; // the largest step below an edge a double can show
    for (const [x, y] of [[0, 0], [W - 1, H - 1], [below(W), below(H)], [0.5, 0.5], [W / 3, H / 7], [W - 0.25, 0]]) {
      const got = (await r.at(x, y)).at;
      const ex = toCss(x, W, w); const ey = toCss(y, H, h);
      // exact up to the rounding of one division: within one part in 2^40 of the exact place, and inside [0, w) × [0, h)
      const near = (v, q) => Math.abs(v - Number(q.n) / Number(q.d)) <= Math.max(1, Math.abs(v)) * 2 ** -40;
      if (!near(got.x, ex) || !near(got.y, ey) || compareTo(got.x, { n: BigInt(w), d: 1n }) >= 0 || compareTo(got.y, { n: BigInt(h), d: 1n }) >= 0 || got.x < 0 || got.y < 0) {
        bad.push({ view: [w, h], image: [W, H], point: [x, y], expected: [Number(ex.n) / Number(ex.d), Number(ey.n) / Number(ey.d)], got: [got.x, got.y] });
      }
    }
    assert.deepEqual(r.sent, []); // aim sends nothing
  }
  assert.deepEqual(bad, []);
});

test('F02 a point outside the image is refused before anything is sent, never moved onto the nearest pixel', async () => {
  for (const [w, h] of [[2560, 1305], [1280, 800]]) {
    const { W, H } = productionImage(w, h); const r = aimRig(w, h, W, H);
    for (const [x, y] of [[W, 0], [0, H], [-0.001, 5], [5, -1], [W + 1e-9, 0], [1e9, 1e9]]) {
      assert.equal(toCss(x, W, w) === undefined || toCss(y, H, h) === undefined, true, 'the reference refuses it too');
      await assert.rejects(r.at(x, y), (e) => e instanceof VisualRefusal && e.code === 'out_of_bounds' && e.sent === false, `${x},${y} of ${W}×${H}`);
    }
    assert.deepEqual(r.sent, []); assert.deepEqual(r.looked, []);
  }
});

/** A JPEG of only its headers, as the size reader reads it. */
const jpeg = (w, h) => { const f = Buffer.alloc(19); f.writeUInt16BE(0xffc0, 0); f.writeUInt16BE(17, 2); f[4] = 8; f.writeUInt16BE(h, 5); f.writeUInt16BE(w, 7); f[9] = 3; return Buffer.concat([Buffer.from([0xff, 0xd8]), f, Buffer.from([0xff, 0xd9])]); };
/** captureFrame over a page that answers as told: a view of w × h CSS px at a pixel ratio, an image shrunk on request. */
const capture = async (w, h, dpr) => {
  const G = { w, h, vw: w, vh: h, sx: 0, sy: 0, dpr, zoom: 1, vx: 0, vy: 0 };
  const cdp = { send: async (m) => (m === 'Page.getFrameTree' ? { frameTree: { frame: { id: 'F' } } } : m === 'Page.createIsolatedWorld' ? { executionContextId: 1 } : { result: { value: { kept: 1, partial: false, id: 1, frames: false } } }), detach: async () => {} };
  const main = {};
  const page = { isClosed: () => false, on: () => {}, off: () => {}, evaluate: async () => ({ geom: G }), frames: () => [main], mainFrame: () => main, locator: () => ({ evaluateAll: async () => [] }),
    screenshot: async () => jpeg(w, h), context: () => ({ newCDPSession: async () => cdp }) };
  const asked = [];
  const got = await captureFrame({ page, docGen: 1, inputGen: 1, cfg: { privacy: { maskSelectors: [] } } }, { mask: [], maskColor: '#000', note: '' }, async (_img, W, H) => { asked.push([W, H]); return jpeg(W, H); });
  return { got, asked };
};
test('F02 captureFrame: 2560×1305 and 3840×2160 are returned within the limits, mapped by their two sizes, whatever the pixel ratio', async () => {
  for (const [w, h] of [[2560, 1305], [3840, 2160], [1280, 800], [1301, 1999]]) {
    const one = await capture(w, h, 1); const two = await capture(w, h, 2);
    assert.ok(one.got.frame, `${w}×${h}: ${one.got.refused}`);
    const f = one.got.frame; const ref = allowedImage(w, h);
    assert.deepEqual([f.width, f.height, f.kx, f.ky], [two.got.frame.width, two.got.frame.height, two.got.frame.kx, two.got.frame.ky], 'the pixel ratio changes nothing');
    assert.ok(f.width >= ref.width[0] && f.width <= ref.width[1] && f.height >= ref.height[0] && f.height <= ref.height[1], `${w}×${h} → ${f.width}×${f.height}`);
    assert.equal(f.kx, f.width / w); assert.equal(f.ky, f.height / h);
    if (ref.same) assert.deepEqual([f.kx, f.ky, one.asked.length], [1, 1, 0], 'a view that fits is returned 1:1, not shrunk');
    assert.ok(withinLimits(f.width, f.height), `${w}×${h} → ${f.width}×${f.height} = ${f.width * f.height} pixels`);
  }
});

// ---- F03: the lifecycle model ---------------------------------------------------------------------------------------
test('F03 the lifecycle model: every reachable state within the bounds keeps every invariant', () => {
  for (const run of Object.keys(RUNS)) {
    const r = explore(undefined, { run });
    console.log(`# F03 ${run}: budgets ${JSON.stringify(RUNS[run])}, bounds ${JSON.stringify(BOUNDS)}: ${r.states} states, ${r.transitions} transitions, depth ${r.depth}, ${r.ms} ms`);
    assert.equal(r.ok, true, `${r.violation}\n${r.trace?.join(' → ')}`);
  }
});
test('F03 each invariant catches the defect injected for it, with the shortest trace', () => {
  for (const r of selfTest()) {
    assert.equal(r.found, true, `${r.bug} was not found`);
    assert.ok(r.expected.includes(r.invariant), `${r.bug}: found by ${r.invariant}, expected ${r.expected.join('/')}`);
    console.log(`# F03 ${r.bug}: ${r.violation} (${r.run}, ${r.trace.length} events)`);
  }
});

// ---- F04 (1.4.4): the model of the page kept for image work ------------------------------------------------------------
test('F04 the image page model: every reachable state within the bounds keeps every invariant', () => {
  const r = imagePage.explore();
  console.log(`# F04 bounds ${JSON.stringify(imagePage.BOUNDS)}: ${r.states} states, ${r.transitions} transitions, depth ${r.depth}, ${r.ms} ms`);
  assert.equal(r.ok, true, `${r.violation}\n${r.trace?.join(' → ')}`);
});
test('F04 each invariant catches the defect injected for it', () => {
  for (const r of imagePage.selfTest()) {
    assert.equal(r.found, true, `${r.bug} was not found by ${r.expected.join('/')} (${r.violation ?? 'no violation'})`);
    console.log(`# F04 ${r.bug}: ${r.violation} (${r.trace.length} events)`);
  }
});

// ---- C07–C09: the production sendInput with a mouse that records every call -------------------------------------------
/**
 * A page whose mouse records each call (name and options) in `journal`. Rules name a call: 'up', or ['up', n] for its
 * n-th. failOn: it throws; hang: it never answers; late: [rule, ms], it answers after ms; abortOn: the call's signal
 * is cancelled as it answers.
 */
const rig = ({ failOn, hang, late, abortOn, kind = 'click' } = {}) => {
  const journal = []; const seen = {}; const ctl = new AbortController();
  const is = (rule, name) => !!rule && (Array.isArray(rule) ? rule[0] === name && rule[1] === seen[name] : rule === name);
  const mouse = {};
  for (const name of ['move', 'down', 'up', 'wheel']) {
    mouse[name] = async (...a) => {
      seen[name] = (seen[name] ?? 0) + 1; journal.push([name, ...a]);
      if (is(hang, name)) await new Promise(() => {});
      if (late && is(late[0], name)) await new Promise((r) => setTimeout(r, late[1]));
      if (is(failOn, name)) throw new Error(`${name} failed`);
      if (is(abortOn, name)) ctl.abort();
    };
  }
  const G = { w: 1280, h: 800, vw: 1280, vh: 800, sx: 0, sy: 0, dpr: 1, zoom: 1, vx: 0, vy: 0 };
  const page = { isClosed: () => false, mouse };
  const frame = { id: 'V-0123abcd', page, geom: G, docGen: 3, inputGen: 7, at: performance.now(), kx: 1, ky: 1, width: 1280, height: 800 };
  const session = { signal: ctl.signal, visual: frame, page, docGen: 3, inputGen: 7 };
  const step = kind === 'drag' ? { do: 'drag', point: { frame: frame.id, x: 10, y: 20 }, to: { x: 90, y: 100 } } : { do: kind, point: { frame: frame.id, x: 10, y: 20 } };
  const a = { frame, at: { x: 10, y: 20 }, ...(kind === 'drag' ? { to: { x: 90, y: 100 } } : {}), hit: { kind: 'canvas' } };
  /** a new frame for the next call on the same page (the old one was used up) */
  const next = () => { const f = { ...frame, id: 'V-0123abce', at: performance.now() }; session.visual = f; return { frame: f, at: { x: 30, y: 40 }, hit: { kind: 'canvas' } }; };
  return { journal, ctl, page, session, step, a, next };
};
const mayHaveRun = (e) => e instanceof VisualRefusal && e.code === 'input_may_have_run' && e.sent === true;
const settles = (p, ms) => Promise.race([p.then(() => 'resolved', (e) => e), new Promise((r) => setTimeout(() => r('still pending'), ms))]);
const ups = (journal) => journal.filter((j) => j[0] === 'up').map((j) => j[1]?.button ?? '(no button: the browser default, left)');

test('C07 a right click whose release fails: the button kept for the page is the right one, and the later release is of the right button', async () => {
  const r = rig({ kind: 'rightclick', failOn: 'up' });
  await assert.rejects(sendInput(r.session, r.step, r.a), mayHaveRun);
  console.log(`# C07 journal of the right click: ${show(r.journal)}`);
  assert.deepEqual(ups(r.journal), ['right', 'right'], 'the release and its one retry are of the right button');
  assert.equal(mayBeHeld(r.page), true, 'the page is kept from input until a release is confirmed');
  r.page.mouse.up = async (...a) => { r.journal.push(['up', ...a]); }; // the browser answers again
  await releaseHeld(r.page);
  console.log(`# C07 journal after releaseHeld: ${show(r.journal)}`);
  assert.equal(ups(r.journal)[2], 'right', 'a right-button hold is released by a right-button release, never "cleaned up" by a left one');
});

// the bounds: an event of the input itself is waited for as long as an action by name (FASTQA_TIMEOUT_MS, 5 s unless
// set), the one release that follows for 2 s
test('C07 a right click whose release never answers: the call ends within its bound and says the input may have run', { timeout: 20_000 }, async () => {
  const r = rig({ kind: 'rightclick', hang: 'up' });
  const t0 = Date.now();
  const got = await settles(sendInput(r.session, r.step, r.a), Number(process.env.FASTQA_TIMEOUT_MS || 5000) + 2000 + 1500);
  console.log(`# C07 journal of the unanswered right click after ${Date.now() - t0} ms: ${show(r.journal)} → ${got instanceof Error ? got.code : got}`);
  assert.ok(mayHaveRun(got), `expected input_may_have_run within the bound of the event and of the release (and margin), got: ${got instanceof Error ? got.message : got}`);
  assert.equal(mayBeHeld(r.page), true);
  // (E3 T10, 1.4.3: the release whose wait ended is still on its way and is the release of this press; a second one
  // would reach the page as a button let go twice)
  assert.deepEqual(ups(r.journal), ['right'], 'one release was sent, not a second one after the wait for the first ended');
});

test('C08 a double click cancelled after its first press and release: no second press, and it is not reported as done', async () => {
  const r = rig({ kind: 'dblclick', abortOn: ['up', 1] });
  const got = await settles(sendInput(r.session, r.step, r.a), 3000);
  console.log(`# C08 journal: ${show(r.journal)} → ${got instanceof Error ? `${got.code} (sent ${got.sent})` : got}`);
  assert.equal(r.journal.filter((j) => j[0] === 'down').length, 1, 'no new intentional press after the cancellation was acknowledged');
  assert.ok(mayHaveRun(got), 'a cancelled action that sent a press and a release is input that may have run, not a success and not "nothing sent"');
});

test('C09 a release answered late: the page stays kept until a release is confirmed (the late answer is one), and nothing new leaves before it', { timeout: 15_000 }, async () => {
  const r = rig({ kind: 'drag', late: [['up', 1], 2300] }); // the bound is 2 s: the answer comes after it
  await assert.rejects(sendInput(r.session, r.step, r.a), mayHaveRun);
  assert.equal(mayBeHeld(r.page), true, 'kept from input while no release is confirmed');
  await new Promise((res) => setTimeout(res, 500)); // the late answer arrives: the browser confirms the release
  assert.equal(mayBeHeld(r.page), false, 'the release that was answered late is a confirmed release');
  const before = r.journal.length;
  // the next call as the runner makes it: releaseHeld before any input, then the input of a new frame
  let released = false; const up = r.page.mouse.up;
  r.page.mouse.up = async (...a) => { await up(...a); released = true; };
  const move = r.page.mouse.move; let movedBeforeRelease = false;
  r.page.mouse.move = async (...a) => { if (!released) movedBeforeRelease = true; return move(...a); };
  await releaseHeld(r.page);
  await sendInput(r.session, { do: 'click', point: { frame: 'V-0123abce', x: 30, y: 40 } }, r.next());
  const after = r.journal.slice(before);
  console.log(`# C09 journal: ${show(r.journal.slice(0, before))} | late answer | ${show(after)}`);
  // (E3: "a late answer confirms the release": the button is up, and a second release would be an event the page
  // did not ask for. released stays false here because no further release is sent.)
  assert.deepEqual(after.map((j) => j[0]), ['move', 'down', 'up'], 'the next call is the click alone: no second release of a button that is up');
  assert.equal(movedBeforeRelease, true, 'and that click was not held back by a release it did not need');
  assert.equal(mayBeHeld(r.page), false);
});

test('C09 a release that still fails at the next call: nothing is sent to the page', async () => {
  const r = rig({ kind: 'drag', failOn: 'up' });
  await assert.rejects(sendInput(r.session, r.step, r.a), mayHaveRun);
  const before = r.journal.length;
  await assert.rejects(releaseHeld(r.page), /may still be held/);
  assert.deepEqual(r.journal.slice(before).map((j) => j[0]), ['up'], 'only the release was tried');
  assert.equal(mayBeHeld(r.page), true);
});

test('C09 sendInput itself sends nothing to a page whose button may still be held (not only its caller)', async () => {
  const r = rig({ kind: 'drag', failOn: 'up' });
  await assert.rejects(sendInput(r.session, r.step, r.a), mayHaveRun);
  assert.equal(mayBeHeld(r.page), true);
  const before = r.journal.length;
  r.page.mouse.up = async () => { throw new Error('up failed'); };
  const got = await settles(sendInput(r.session, { do: 'click', point: { frame: 'V-0123abce', x: 30, y: 40 } }, r.next()), 3000);
  const after = r.journal.slice(before);
  console.log(`# C09 direct call on a kept page: ${show(after)} → ${got instanceof Error ? got.code : got}`);
  assert.deepEqual(after.filter((j) => j[0] === 'move' || j[0] === 'down'), [], 'no move or press reaches a page that is kept from input');
});

// ---- R65, R66 (1.4.4, E3 T11): the call has returned, a release is still unanswered, and the next call comes ---------
// A release whose wait ended is still on its way (T10). That holds after the call returned as well: the call that
// follows may wait for it, and may not send another one, because the page would then see the button let go twice for
// one press. Only a release that FAILED did not happen: one more is sent for that, as before.
const BOUND = Number(process.env.FASTQA_TIMEOUT_MS || 5000) + 2000 + 1500;
test('R65 a release still unanswered when the next call comes: nothing leaves for the page while it may still arrive', { timeout: 40_000 }, async () => {
  for (const kind of ['drag', 'rightclick']) {
    const r = rig({ kind, hang: ['up', 1] });
    assert.ok(mayHaveRun(await settles(sendInput(r.session, r.step, r.a), BOUND)), kind);
    assert.equal(mayBeHeld(r.page), true);
    const before = r.journal.length;
    // the next call as the runner makes it, twice: each waits for the release that is on its way, bounded, and sends nothing
    for (let i = 0; i < 2; i++) {
      const t0 = Date.now();
      await assert.rejects(releaseHeld(r.page), /may still be held .* could not be released now: open the page again/);
      assert.ok(Date.now() - t0 < 3500, `${kind}: the wait is bounded (${Date.now() - t0} ms)`);
    }
    console.log(`# R65 ${kind}: journal after two further calls: ${show(r.journal.slice(before))} (a release that is on its way is not sent again)`);
    assert.deepEqual(r.journal.slice(before), [], `${kind}: no second release while the first is unanswered`);
    assert.equal(mayBeHeld(r.page), true, 'and the page stays kept from input');
    // sendInput itself, called directly: no event at all, and it does not say that a release was sent
    const got = await settles(sendInput(r.session, { do: 'click', point: { frame: 'V-0123abce', x: 30, y: 40 } }, r.next()), 3500);
    assert.deepEqual(r.journal.slice(before), [], `${kind}: sendInput sends nothing either`);
    assert.ok(got instanceof VisualRefusal && got.sent === false, `nothing of that step was sent, and it is said so: ${got instanceof Error ? `${got.code} sent=${got.sent}: ${got.message}` : got}`);
    assert.doesNotMatch(got.message, /a release of the button was/, 'no release was sent by this call');
  }
});

test('R65 the unanswered release is answered while the next call waits for it: the call goes on, and no second release was sent', { timeout: 20_000 }, async () => {
  const r = rig({ kind: 'drag', late: [['up', 1], 2700] }); // the call ends at 2 s; the answer comes while the next one waits
  await assert.rejects(sendInput(r.session, r.step, r.a), mayHaveRun);
  assert.equal(mayBeHeld(r.page), true);
  const before = r.journal.length;
  await releaseHeld(r.page);
  assert.equal(mayBeHeld(r.page), false, 'the answer confirms the release');
  assert.deepEqual(r.journal.slice(before), [], 'it was waited for, not sent again');
  await sendInput(r.session, { do: 'click', point: { frame: 'V-0123abce', x: 30, y: 40 } }, r.next());
  assert.deepEqual(r.journal.slice(before).map((j) => j[0]), ['move', 'down', 'up'], 'the click that follows is the click alone');
});

test('R65 a release that failed is not on its way: one more is sent, of the same button; unanswered, it is then the one on its way', { timeout: 20_000 }, async () => {
  const ok = rig({ kind: 'rightclick', failOn: 'up' }); // the release and the one that follows it in the call both fail
  await assert.rejects(sendInput(ok.session, ok.step, ok.a), mayHaveRun);
  assert.equal(mayBeHeld(ok.page), true);
  let before = ok.journal.length;
  ok.page.mouse.up = async (...a) => { ok.journal.push(['up', ...a]); }; // the browser takes a release again
  await releaseHeld(ok.page);
  assert.deepEqual(ok.journal.slice(before), [['up', { button: 'right' }]], 'a failed release did not happen: one more, of the right button');
  assert.equal(mayBeHeld(ok.page), false);
  // the retry itself is not answered: it is the release on its way now, and no third one follows it
  const r = rig({ kind: 'rightclick', failOn: 'up' });
  await assert.rejects(sendInput(r.session, r.step, r.a), mayHaveRun);
  before = r.journal.length;
  r.page.mouse.up = (...a) => { r.journal.push(['up', ...a]); return new Promise(() => {}); };
  await assert.rejects(releaseHeld(r.page), /may still be held/);
  assert.deepEqual(ups(r.journal.slice(before)), ['right'], 'the one retry');
  await assert.rejects(releaseHeld(r.page), /may still be held/);
  assert.deepEqual(ups(r.journal.slice(before)), ['right'], 'no third release while the second is unanswered');
});

test('R66 a press and its release both unanswered: one press, one release, and the next call sends nothing', { timeout: 40_000 }, async () => {
  for (const kind of ['click', 'rightclick', 'dblclick', 'drag']) {
    const r = rig({ kind, hang: 'down' });
    r.page.mouse.up = (...a) => { r.journal.push(['up', ...a]); return new Promise(() => {}); };
    assert.ok(mayHaveRun(await settles(sendInput(r.session, r.step, r.a), BOUND)), kind);
    const button = kind === 'rightclick' ? 'right' : 'left';
    assert.deepEqual(r.journal.map((j) => j[0]), ['move', 'down', 'up'], `${kind}: the press is not repeated and is released once`);
    assert.deepEqual(ups(r.journal), [button], `${kind}: by the button that went down`);
    const before = r.journal.length;
    await assert.rejects(releaseHeld(r.page), /may still be held/);
    assert.deepEqual(r.journal.slice(before), [], `${kind}: the next call adds nothing`);
  }
});

test('R71 a drag whose release is never answered names no error it does not have', { timeout: 20_000 }, async () => {
  const r = rig({ kind: 'drag', hang: 'up' });
  const e = await settles(sendInput(r.session, r.step, r.a), BOUND);
  assert.ok(mayHaveRun(e), String(e?.message));
  assert.doesNotMatch(String(e.message), /undefined/, 'no "(undefined)" where there was no error to name');
});

test('R66 a hold belongs to the page it was made on: another page of the lane is not kept, and gets no release', { timeout: 20_000 }, async () => {
  const a = rig({ kind: 'drag', hang: ['up', 1] });
  await assert.rejects(sendInput(a.session, a.step, a.a), mayHaveRun);
  const b = rig({ kind: 'click' });
  assert.equal(mayBeHeld(b.page), false);
  await releaseHeld(b.page);
  await sendInput(b.session, b.step, b.a);
  assert.deepEqual(b.journal.map((j) => j[0]), ['move', 'down', 'up'], 'the other page takes its click, and no release that is not its own');
  assert.equal(a.journal.filter((j) => j[0] === 'up').length, 1, 'and nothing more went to the page that is kept');
  assert.equal(mayBeHeld(a.page), true);
});
