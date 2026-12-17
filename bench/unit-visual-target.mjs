// The parts of visual targeting that need no browser (visual-frame.ts, compute.ts, runner.ts, ui-view.ts): the size an
// image declares, which parts of a step go together, when the view a frame shows is no longer the view, when a frame is
// too old, and how a step aimed by a point is named: for the agent, and for the person who reads the run.
import test from 'node:test';
import assert from 'node:assert/strict';
import { jpegSize, jpegPixels } from '../dist/compute.js';
import { pointProblem, viewChange, expired, FRAME_TTL_MS, VisualRefusal } from '../dist/visual-frame.js';
import { labelOf, STEP_KINDS } from '../dist/runner.js';
import { INTERACTIVE } from '../dist/correlation/actions.js';
import { PROBED } from '../dist/quality/effects.js';
import { READS_ONLY } from '../dist/exec.js';
import { humanResult } from '../dist/ui-view.js';

/** A JPEG of only its headers: start, a frame header of the given kind and size, end. */
const jpeg = (w, h, { sof = 0xc0, before = [], comps = 3 } = {}) => {
  const frame = Buffer.alloc(2 + 8 + 3 * comps);
  frame.writeUInt16BE(0xff00 | sof, 0); frame.writeUInt16BE(8 + 3 * comps, 2); frame[4] = 8; frame.writeUInt16BE(h, 5); frame.writeUInt16BE(w, 7); frame[9] = comps;
  return Buffer.concat([Buffer.from([0xff, 0xd8]), ...before, frame, Buffer.from([0xff, 0xd9])]);
};
const app0 = Buffer.from([0xff, 0xe0, 0x00, 0x04, 0x4a, 0x46]);

test('jpegSize: the width and the height of the frame header, in that order', () => {
  assert.deepEqual(jpegSize(jpeg(1280, 800)), { width: 1280, height: 800 });
  assert.deepEqual(jpegSize(jpeg(390, 664, { before: [app0, app0] })), { width: 390, height: 664 });
  assert.deepEqual(jpegSize(jpeg(7, 65535, { sof: 0xc2 })), { width: 7, height: 65535 });
  assert.equal(jpegPixels(jpeg(1280, 800)), 1280 * 800);
});

test('jpegSize: no size is guessed for what is not a whole JPEG with a known frame header', () => {
  assert.equal(jpegSize(Buffer.alloc(0)), undefined);
  assert.equal(jpegSize(Buffer.from('not an image at all')), undefined);
  assert.equal(jpegSize(jpeg(0, 800)), undefined);
  assert.equal(jpegSize(jpeg(1280, 0)), undefined);
  assert.equal(jpegSize(jpeg(1280, 800).subarray(0, 12)), undefined); // cut
  assert.equal(jpegSize(jpeg(1280, 800, { sof: 0xc9 })), undefined); // an encoding it does not read
  assert.equal(jpegSize(Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47]), jpeg(10, 10)])), undefined); // a PNG signature first
  assert.equal(jpegSize(jpeg(10, 10).fill(9, 5, 6)), undefined); // a frame header whose length does not fit its parts
});

const P = { frame: 'V-0123abcd', x: 10, y: 20 };
test('pointProblem: steps without a point are not looked at', () => {
  for (const s of [{ do: 'click', target: 'Save' }, { do: 'scroll', value: 'down' }, { do: 'expect_text', value: 'x' }, { do: 'fill', target: 'Name', value: 'a' }]) assert.equal(pointProblem(s), '');
});
test('pointProblem: a point goes with the six kinds that take one', () => {
  for (const kind of ['click', 'dblclick', 'rightclick', 'hover']) assert.equal(pointProblem({ do: kind, point: P }), '');
  assert.equal(pointProblem({ do: 'click', point: P, intent: 'the blue node' }), '');
  assert.equal(pointProblem({ do: 'scroll', point: P, value: 'down 300' }), '');
  assert.equal(pointProblem({ do: 'drag', point: P, to: { x: 30, y: 40 } }), '');
  for (const kind of STEP_KINDS.filter((k) => !/^(click|dblclick|rightclick|hover|scroll|drag)$/.test(k))) assert.match(pointProblem({ do: kind, point: P }), /takes no point/, kind);
});
test('pointProblem: parts that do not go together are named, each', () => {
  assert.match(pointProblem({ do: 'click', point: P, target: 'Save' }), /a point or a target, not both/);
  assert.match(pointProblem({ do: 'click', point: P, within: 'Dialog' }), /"within" and "frame" do not limit it/);
  assert.match(pointProblem({ do: 'click', point: P, frame: 'checkout' }), /"within" and "frame" do not limit it/);
  assert.match(pointProblem({ do: 'click', point: P, value: 'x' }), /takes no value/);
  assert.match(pointProblem({ do: 'click', point: P, to: { x: 1, y: 1 } }), /"to" belongs to drag/);
  assert.match(pointProblem({ do: 'click', target: 'Save', to: { x: 1, y: 1 } }), /"to" belongs to a step with a point/);
  assert.equal(pointProblem({ do: 'click', target: 'Save', intent: 'the first' }), '');
  assert.match(pointProblem({ do: 'drag', point: P }), /drag takes point/);
  assert.match(pointProblem({ do: 'drag', to: { x: 1, y: 1 } }), /drag takes point/);
  assert.match(pointProblem({ do: 'drag', target: 'Card', value: 'Done' }), /drag takes point/);
  assert.match(pointProblem({ do: 'scroll', point: P }), /scroll with a point takes its value/);
  assert.match(pointProblem({ do: 'click', point: { frame: 'V-0123abcd', x: NaN, y: 2 } }), /point is \{frame/);
  assert.match(pointProblem({ do: 'click', point: { frame: 'V-0123abcd', x: Infinity, y: 2 } }), /point is \{frame/);
  assert.match(pointProblem({ do: 'click', point: { x: 1, y: 2 } }), /point is \{frame/);
  assert.match(pointProblem({ do: 'drag', point: P, to: { x: 1, y: Number.NaN } }), /to is \{x/);
});

const G = { w: 1280, h: 800, vw: 1280, vh: 800, sx: 0, sy: 0, dpr: 1, zoom: 1, vx: 0, vy: 0 };
test('viewChange: the same view is the same view, to the half pixel a browser rounds by', () => {
  assert.equal(viewChange(G, { ...G }), '');
  assert.equal(viewChange(G, { ...G, sy: 0.4 }), '');
});
test('viewChange: a scroll, another size and another zoom each end what a frame shows', () => {
  assert.equal(viewChange(G, { ...G, sy: 200 }), 'the page scrolled');
  assert.equal(viewChange(G, { ...G, sx: 1 }), 'the page scrolled');
  assert.equal(viewChange(G, { ...G, w: 900 }), 'the window changed size');
  assert.equal(viewChange(G, { ...G, h: 799 }), 'the window changed size');
  assert.equal(viewChange(G, { ...G, vw: 640 }), 'the window changed size');
  assert.equal(viewChange(G, { ...G, zoom: 1.25 }), 'the zoom changed');
  assert.equal(viewChange(G, { ...G, vx: 30 }), 'the zoom changed');
  assert.equal(viewChange(G, { ...G, dpr: 2 }), 'the zoom changed');
});

test('expired: a frame is acted on for five minutes, and not after', () => {
  assert.equal(FRAME_TTL_MS, 5 * 60_000);
  assert.equal(expired({ at: 1000 }, 1000 + FRAME_TTL_MS), false);
  assert.equal(expired({ at: 1000 }, 1001 + FRAME_TTL_MS), true);
});

test('a refusal says whether any input left for the page', () => {
  assert.equal(new VisualRefusal('stale_frame', 'x').sent, false);
  assert.equal(new VisualRefusal('input_may_have_run', 'x', true).sent, true);
});

test('labelOf: a step aimed by a point is marked as that, with the agent\'s words and never a place as a name', () => {
  assert.equal(labelOf({ do: 'click', point: P, intent: 'the blue node' }), 'click [visual] "the blue node"');
  assert.equal(labelOf({ do: 'click', point: P }), 'click [visual]');
  assert.equal(labelOf({ do: 'drag', point: P, to: { x: 1, y: 2 }, intent: 'card onto Done' }), 'drag [visual] "card onto Done"');
  assert.equal(labelOf({ do: 'scroll', point: P, value: 'down 300' }), 'scroll [visual] "down 300"');
  assert.equal(labelOf({ do: 'click', point: P, intent: `a   very\nlong ${'x'.repeat(200)}` }).length < 110, true);
  assert.equal(labelOf({ do: 'click', target: 'Save' }), 'click "Save"');
});

test('drag is an action like a click: correlated, probed, and it ends a frame', () => {
  assert.equal(STEP_KINDS.includes('drag'), true);
  assert.equal(INTERACTIVE.test('drag'), true);
  assert.equal(PROBED.test('drag'), true);
  assert.equal(READS_ONLY.test('drag'), false);
  for (const k of STEP_KINDS) assert.equal(READS_ONLY.test(k), k.startsWith('expect_') || k === 'read', k);
});

test('the run view: a step aimed by a point is told as that, and its words are not shown as a name of the page', () => {
  const v = humanResult([
    'PASSED 2/2 steps in 120ms',
    '✓ click [visual] "Alpha node" — input sent to a canvas at 137,142 of V-0123abcd · what it drew is not observed: the outcome is not established by this step (2ms)',
    '✓ expect_text "Selected: Alpha" (3ms)',
    'QA: clean · 0 requests observed · 1/1 assertion passed · session time 4s',
  ].join('\n'), new Map());
  assert.equal(v.steps[0].text, 'Clicked at a point of a screenshot, aiming at "Alpha node"');
  assert.match(v.steps[0].reason, /input sent to a canvas at 137,142/);
  assert.match(v.steps[0].reason, /the outcome is not established by this step/);
  assert.equal(v.steps[1].text, 'Checked that the page shows "Selected: Alpha"');
  const refused = humanResult([
    'FAILED at step 1/1 after 90ms',
    '✗ drag [visual] — refused before input (stale_frame): V-0123abcd ended: an action ran since it was captured; nothing was sent',
    'QA: clean · 0 requests observed · no assertions · session time 4s',
  ].join('\n'), new Map());
  assert.equal(refused.steps[0].ok, false);
  assert.equal(refused.steps[0].text, 'Dragged at a point of a screenshot');
  assert.match(refused.steps[0].reason, /^refused before input \(stale_frame\)/);
});

// ---- the input itself (sendInput), with a page that records what its mouse was told
import { sendInput } from '../dist/visual-frame.js';
const rig = ({ failOn, abortOn } = {}) => {
  const calls = []; const ctl = new AbortController();
  const did = (name) => async (...a) => { calls.push(name); if (abortOn === name) ctl.abort(); if (failOn === name) throw new Error(`${name} failed`); return a; };
  const page = { mouse: { move: did('move'), down: did('down'), up: did('up'), click: did('click'), dblclick: did('dblclick'), wheel: did('wheel') } };
  const frame = { id: 'V-0123abcd', page, geom: G };
  const session = { signal: ctl.signal, visual: frame, visualGone: undefined };
  return { calls, session, aim: { frame, at: { x: 10, y: 20 }, to: { x: 30, y: 40 }, hit: { kind: 'canvas' } } };
};
const DRAG = { do: 'drag', point: P, to: { x: 30, y: 40 } };

test('sendInput: a frame is used up before the first event leaves', async () => {
  const r = rig();
  await sendInput(r.session, { do: 'click', point: P }, r.aim);
  assert.deepEqual(r.calls, ['click']);
  assert.equal(r.session.visual, undefined);
  assert.match(r.session.visualGone.why, /used by an action/);
});
test('sendInput: a drag is move, press, move, release, in that order and once each', async () => {
  const r = rig();
  await sendInput(r.session, DRAG, r.aim);
  assert.deepEqual(r.calls, ['move', 'down', 'move', 'up']);
});
test('sendInput: a failure after the button went down still releases it, and is reported as input that may have run', async () => {
  const r = rig({ failOn: 'move' }); // the first move fails: nothing was pressed
  await assert.rejects(sendInput(r.session, DRAG, r.aim), (e) => e instanceof VisualRefusal && e.code === 'input_may_have_run' && e.sent === true);
  assert.deepEqual(r.calls, ['move']);
  let n = 0; const r2 = rig();
  r2.aim.frame.page.mouse.move = async () => { r2.calls.push('move'); if (++n === 2) throw new Error('page crashed'); };
  await assert.rejects(sendInput(r2.session, DRAG, r2.aim), (e) => e.code === 'input_may_have_run' && e.sent === true && /not sent again/.test(e.message));
  assert.deepEqual(r2.calls, ['move', 'down', 'move', 'up']);
});
test('sendInput: a cancel before the button goes down presses nothing; one while it is held releases it and moves no further', async () => {
  const early = rig({ abortOn: 'move' });
  await assert.rejects(sendInput(early.session, DRAG, early.aim), (e) => e.code === 'cancelled_before_input' && e.sent === false);
  assert.deepEqual(early.calls, ['move']);
  const held = rig({ abortOn: 'down' });
  await assert.rejects(sendInput(held.session, DRAG, held.aim), (e) => e.code === 'input_may_have_run' && e.sent === true);
  assert.deepEqual(held.calls, ['move', 'down', 'up']);
});
test('sendInput: a failed click is never sent again', async () => {
  const r = rig({ failOn: 'click' });
  await assert.rejects(sendInput(r.session, { do: 'click', point: P }, r.aim), (e) => e.code === 'input_may_have_run' && e.sent === true);
  assert.deepEqual(r.calls, ['click']);
});
test('sendInput: a scroll value that is no direction is refused before the frame is used', async () => {
  const r = rig();
  await assert.rejects(sendInput(r.session, { do: 'scroll', point: P, value: 'sideways' }, r.aim), (e) => e.code === 'scope_mismatch' && e.sent === false);
  assert.deepEqual(r.calls, []);
  assert.notEqual(r.session.visual, undefined);
  await sendInput(r.session, { do: 'scroll', point: P, value: 'down 40%' }, r.aim);
  assert.deepEqual(r.calls, ['move', 'wheel']);
});
