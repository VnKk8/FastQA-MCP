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
    '✓ click [visual] "Alpha node" — input sent to a canvas at 137,142 of V-0123abcd · what it drew is not observed: the outcome is not established by this step · the frame is used: screenshot {visual: true} for the next point (2ms)',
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
import { sendInput, releaseHeld, mayBeHeld, crosses, frameScale } from '../dist/visual-frame.js';
// failOn / abortOn: the name of a mouse call, or [name, n] for its n-th call; hang: a call that never answers
const rig = ({ failOn, abortOn, hang } = {}) => {
  const calls = []; const args = []; const ctl = new AbortController(); const seen = {};
  const is = (rule, name) => !!rule && (Array.isArray(rule) ? rule[0] === name && rule[1] === seen[name] : rule === name);
  const did = (name) => async (...a) => {
    calls.push(name); args.push(a); seen[name] = (seen[name] ?? 0) + 1;
    if (is(abortOn, name)) ctl.abort();
    if (is(hang, name)) await new Promise(() => {});
    if (is(failOn, name)) throw new Error(`${name} failed`);
    return a;
  };
  const page = { isClosed: () => false, mouse: { move: did('move'), down: did('down'), up: did('up'), click: did('click'), dblclick: did('dblclick'), wheel: did('wheel') } };
  const frame = { id: 'V-0123abcd', page, geom: G, docGen: 3, inputGen: 7, at: performance.now(), kx: 1, ky: 1, width: 1280, height: 800 };
  const session = { signal: ctl.signal, visual: frame, visualGone: undefined, page, docGen: 3, inputGen: 7 };
  return { calls, args, ctl, page, session, aim: { frame, at: { x: 10, y: 20 }, to: { x: 90, y: 100 }, hit: { kind: 'canvas' } } };
};
const DRAG = { do: 'drag', point: P, to: { x: 90, y: 100 } };
const CLICK = { do: 'click', point: P };
const may = (re) => (e) => e instanceof VisualRefusal && e.code === 'input_may_have_run' && e.sent === true && (!re || re.test(e.message));

test('sendInput: a frame is used up before the first event leaves; a click is one move, one press, one release', async () => {
  const r = rig();
  await sendInput(r.session, CLICK, r.aim);
  assert.deepEqual(r.calls, ['move', 'down', 'up']);
  assert.deepEqual(r.args[0], [10, 20]);
  assert.deepEqual(r.args[1], [{ button: 'left', clickCount: 1 }]);
  assert.equal(r.session.visual, undefined);
  assert.match(r.session.visualGone.why, /used by an action/);
});
test('sendInput: a double click is two presses with their counts, a right click the right button, a hover a move alone', async () => {
  let r = rig(); await sendInput(r.session, { do: 'dblclick', point: P }, r.aim);
  assert.deepEqual(r.calls, ['move', 'down', 'up', 'down', 'up']);
  assert.deepEqual([r.args[1][0].clickCount, r.args[3][0].clickCount], [1, 2]);
  r = rig(); await sendInput(r.session, { do: 'rightclick', point: P }, r.aim);
  assert.deepEqual(r.calls, ['move', 'down', 'up']); assert.equal(r.args[1][0].button, 'right');
  r = rig(); await sendInput(r.session, { do: 'hover', point: P }, r.aim);
  assert.deepEqual(r.calls, ['move']);
});
test('sendInput: a drag is a move, a press, eight moves along a straight line to its end, and one release', async () => {
  const r = rig();
  await sendInput(r.session, DRAG, r.aim);
  assert.deepEqual(r.calls, ['move', 'down', ...Array(8).fill('move'), 'up']);
  assert.deepEqual(r.args[2], [20, 30]); // the first of eight equal parts of (10,20) → (90,100)
  assert.deepEqual(r.args[9], [90, 100]);
});
test('C01 a call cancelled before the input: nothing is sent, and the frame is not used up', async () => {
  const r = rig(); r.ctl.abort();
  await assert.rejects(sendInput(r.session, CLICK, r.aim), (e) => e.code === 'cancelled_before_input' && e.sent === false);
  assert.deepEqual(r.calls, []);
  assert.notEqual(r.session.visual, undefined);
});
test('C03 a cancel after the pointer moved: nothing is pressed, and it is not called "nothing sent"', async () => {
  for (const step of [CLICK, DRAG, { do: 'scroll', point: P, value: 'down 100' }]) {
    const r = rig({ abortOn: 'move' });
    await assert.rejects(sendInput(r.session, step, r.aim), may(/cancelled after the pointer moved to 10,20 and before anything was pressed: the page may show what it shows under a pointer/));
    assert.deepEqual(r.calls, ['move'], step.do);
  }
});
test('a first move that fails: nothing was pressed and nothing is released', async () => {
  const r = rig({ failOn: 'move' });
  await assert.rejects(sendInput(r.session, DRAG, r.aim), may(/nothing was pressed/));
  assert.deepEqual(r.calls, ['move']);
  assert.equal(mayBeHeld(r.page), false);
});
test('C04 a press the browser did not confirm: it is released once, never pressed again', async () => {
  for (const step of [CLICK, DRAG]) {
    const r = rig({ failOn: 'down' });
    await assert.rejects(sendInput(r.session, step, r.aim), may(/may have reached the page before it failed \(down failed\): not sent again/));
    assert.deepEqual(r.calls, ['move', 'down', 'up'], step.do);
    assert.equal(mayBeHeld(r.page), false);
  }
});
test('C05 a cancel while the button is held: the drag stops where it is and the button is released there', async () => {
  const held = rig({ abortOn: 'down' });
  await assert.rejects(sendInput(held.session, DRAG, held.aim), may(/cancelled while the button was held: the drag stopped where it was and the button was released there/));
  assert.deepEqual(held.calls, ['move', 'down', 'up']);
  const mid = rig({ abortOn: ['move', 4] }); // the third of the eight moves of the drag
  await assert.rejects(sendInput(mid.session, DRAG, mid.aim), may(/cancelled while the button was held/));
  assert.deepEqual(mid.calls, ['move', 'down', 'move', 'move', 'move', 'up']);
});
test('C05 a move that fails during a drag: the button is released, the drag is not sent again', async () => {
  const r = rig({ failOn: ['move', 3] });
  await assert.rejects(sendInput(r.session, DRAG, r.aim), may(/not sent again/));
  assert.deepEqual(r.calls, ['move', 'down', 'move', 'move', 'up']);
});
test('C05 a release that fails: the page is kept from further input until a release is confirmed', async () => {
  const r = rig({ failOn: 'up' });
  await assert.rejects(sendInput(r.session, DRAG, r.aim), may(/the button could not be released and may still be held on this page: no further input is sent to it until it is/));
  assert.deepEqual(r.calls.filter((c) => c === 'up').length, 1);
  assert.equal(mayBeHeld(r.page), true);
  await assert.rejects(releaseHeld(r.page), /may still be held .* could not be released now: open the page again/);
  assert.equal(mayBeHeld(r.page), true);
  r.page.mouse.up = async () => {}; // the browser answers again
  await releaseHeld(r.page);
  assert.equal(mayBeHeld(r.page), false);
  await releaseHeld(r.page); // nothing to do, nothing sent
});
test('a release that never answers is bounded: the call ends, and the page is marked', { timeout: 10_000 }, async () => {
  const r = rig({ hang: 'up' });
  const t0 = Date.now();
  await assert.rejects(sendInput(r.session, DRAG, r.aim), may(/could not be released/));
  assert.ok(Date.now() - t0 < 4000);
  assert.equal(mayBeHeld(r.page), true);
});
test('a click whose release fails is released once more, and reported as input that may have run', async () => {
  const r = rig({ failOn: ['up', 1] });
  await assert.rejects(sendInput(r.session, CLICK, r.aim), may(/may have reached the page before it failed \(up failed\): not sent again/));
  assert.deepEqual(r.calls, ['move', 'down', 'up', 'up']);
  assert.equal(mayBeHeld(r.page), false);
});
test('C07 a right button whose release failed is released as the right button, and input waits for it', async () => {
  const r = rig({ failOn: 'up' });
  await assert.rejects(sendInput(r.session, { do: 'rightclick', point: P }, r.aim), may(/could not be released and may still be held/));
  assert.equal(mayBeHeld(r.page), true);
  const ups = []; r.page.mouse.up = async (o) => { ups.push(o); };
  await releaseHeld(r.page);
  assert.deepEqual(ups, [{ button: 'right' }], 'the release names the button that went down');
  assert.equal(mayBeHeld(r.page), false);
  // the left button of a drag, the same way
  const d = rig({ failOn: 'up' });
  await assert.rejects(sendInput(d.session, DRAG, d.aim), may(/could not be released/));
  const left = []; d.page.mouse.up = async (o) => { left.push(o); };
  await releaseHeld(d.page);
  assert.deepEqual(left, [{ button: 'left' }]);
});
test('C07 a release that still fails keeps the page from input, whichever button it is', async () => {
  const r = rig({ failOn: 'up' });
  await assert.rejects(sendInput(r.session, { do: 'rightclick', point: P }, r.aim), may());
  await assert.rejects(releaseHeld(r.page), /may still be held/);
  await assert.rejects(releaseHeld(r.page), /may still be held/);
  assert.equal(mayBeHeld(r.page), true);
});
test('C08 a double click cancelled after its first click: the second is never sent, and the result says one click ran', async () => {
  const r = rig({ abortOn: ['up', 1] });
  await assert.rejects(sendInput(r.session, { do: 'dblclick', point: P }, r.aim), may(/cancelled between the two clicks of the double click at 10,20: one click reached the page and the second was not sent/));
  assert.deepEqual(r.calls, ['move', 'down', 'up'], 'one press and one release, no second press');
  assert.deepEqual(r.args[1], [{ button: 'left', clickCount: 1 }]);
  assert.equal(mayBeHeld(r.page), false);
  assert.equal(r.session.visual, undefined, 'the frame is used up: the input is not sent again');
  // a cancel that comes with the first press already: the same
  const early = rig({ abortOn: ['down', 1] });
  await assert.rejects(sendInput(early.session, { do: 'dblclick', point: P }, early.aim), may(/one click reached the page/));
  assert.deepEqual(early.calls, ['move', 'down', 'up']);
  // a double click that is not cancelled is still two presses, and a single click cancelled during itself is a click that ran
  const whole = rig(); await sendInput(whole.session, { do: 'dblclick', point: P }, whole.aim);
  assert.deepEqual(whole.calls, ['move', 'down', 'up', 'down', 'up']);
  const one = rig({ abortOn: ['up', 1] }); await sendInput(one.session, CLICK, one.aim);
  assert.deepEqual(one.calls, ['move', 'down', 'up']);
});
test('C09 a release answered late: the page is in order again without a second release, and a later mark is not taken away by it', { timeout: 15_000 }, async () => {
  const r = rig();
  // the release of the click itself fails; the one release that follows is answered, but late
  let late; let n = 0; r.page.mouse.up = (o) => { r.calls.push('up'); r.args.push([o]); if (++n === 1) return Promise.reject(new Error('up failed')); return new Promise((ok) => { late = ok; }); };
  await assert.rejects(sendInput(r.session, { do: 'rightclick', point: P }, r.aim), may(/could not be released/));
  assert.equal(mayBeHeld(r.page), true);
  late(); await new Promise((ok) => setImmediate(ok));
  assert.equal(mayBeHeld(r.page), false, 'the browser answered the release after all');
  const before = r.calls.length; await releaseHeld(r.page);
  assert.equal(r.calls.length, before, 'no second release is sent');
  // (1.4.4) while a release is unanswered, the call that follows sends no other one: the page would see the button
  // let go twice. The page stays kept; the answer, when it comes, is what puts it in order
  const s = rig(); const answers = [];
  s.page.mouse.up = () => new Promise((ok) => { answers.push(ok); });
  await assert.rejects(sendInput(s.session, DRAG, s.aim), may());                                    // mark 1, release 1 unanswered
  const sent = []; s.page.mouse.up = async (o) => { sent.push(o); };
  await assert.rejects(releaseHeld(s.page), /may still be held .* no second one is sent.* could not be released now/);
  assert.deepEqual(sent, [], 'no second release while the first is on its way');
  assert.equal(mayBeHeld(s.page), true);
  answers[0](); await new Promise((ok) => setImmediate(ok));
  assert.equal(mayBeHeld(s.page), false, 'the answer of the first release puts the page in order');
  // a mark that a later input set is not taken away by an answer that belongs to an earlier one
  const later = []; s.page.mouse.up = () => new Promise((ok) => { later.push(ok); });
  s.session.visual = s.aim.frame; s.aim.frame.at = performance.now();
  await assert.rejects(sendInput(s.session, DRAG, s.aim), may());                                    // mark 2 (left), release 2 unanswered
  assert.equal(mayBeHeld(s.page), true);
  answers[0](); await new Promise((ok) => setImmediate(ok));                                         // the old answer, once more: no news
  assert.equal(mayBeHeld(s.page), true, 'an answer of the first release does not clear the second mark');
  later[0](); await new Promise((ok) => setImmediate(ok));
  assert.equal(mayBeHeld(s.page), false);
  assert.deepEqual(sent, [], 'and no release was ever sent a second time');
});
test('C06 another page, a closed page, a navigation or an action since the checks: refused at the last moment, nothing sent', async () => {
  const cases = [
    [(r) => { r.session.page = { isClosed: () => false }; }, /another window or page is acted on now/],
    [(r) => { r.page.isClosed = () => true; }, /another window or page is acted on now/],
    [(r) => { r.session.docGen++; }, /the page navigated since it was captured/],
    [(r) => { r.session.inputGen++; }, /an action ran since it was captured/],
    [(r) => { r.aim.frame.at -= FRAME_TTL_MS + 1; }, /older than/],
  ];
  for (const [change, why] of cases) {
    const r = rig(); change(r);
    await assert.rejects(sendInput(r.session, DRAG, r.aim), (e) => e.code === 'stale_frame' && e.sent === false && why.test(e.message));
    assert.deepEqual(r.calls, []);
  }
  const r = rig(); r.session.visual = { ...r.aim.frame, id: 'V-ffffffff' }; // a newer frame took its place
  await assert.rejects(sendInput(r.session, CLICK, r.aim), (e) => e.code === 'invalid_frame' && e.sent === false);
  assert.deepEqual(r.calls, []);
});
test('a wheel turn that fails is input that may have run, and nothing is released', async () => {
  const r = rig({ failOn: 'wheel' });
  await assert.rejects(sendInput(r.session, { do: 'scroll', point: P, value: 'down 100' }, r.aim), may(/may have reached the page/));
  assert.deepEqual(r.calls, ['move', 'wheel']);
});
test('sendInput: a scroll value that is no direction is refused before the frame is used', async () => {
  const r = rig();
  await assert.rejects(sendInput(r.session, { do: 'scroll', point: P, value: 'sideways' }, r.aim), (e) => e.code === 'scope_mismatch' && e.sent === false);
  assert.deepEqual(r.calls, []);
  assert.notEqual(r.session.visual, undefined);
  await sendInput(r.session, { do: 'scroll', point: P, value: 'down 40%' }, r.aim);
  assert.deepEqual(r.calls, ['move', 'wheel']);
});

// ---- S05: the path of a drag against a covered place, worked out and not sampled
test('crosses: a path touches a rectangle anywhere along it, edges and corners included', () => {
  const R = { x: 100, y: 100, w: 50, h: 20 };
  const p = (x, y) => ({ x, y });
  assert.equal(crosses(R, p(0, 110), p(300, 110)), true); // straight through
  assert.equal(crosses(R, p(300, 110), p(0, 110)), true); // the same path the other way
  assert.equal(crosses(R, p(0, 0), p(300, 0)), false);
  assert.equal(crosses(R, p(120, 105), p(125, 110)), true); // wholly inside
  assert.equal(crosses(R, p(120, 0), p(120, 99.9)), false); // ends just above
  assert.equal(crosses(R, p(120, 0), p(120, 100)), true); // ends on the edge
  assert.equal(crosses(R, p(0, 100), p(300, 100)), true); // along the top edge
  assert.equal(crosses(R, p(0, 99.99), p(300, 99.99)), false);
  assert.equal(crosses(R, p(50, 50), p(100, 100)), true); // ends on a corner
  assert.equal(crosses(R, p(90, 110), p(110, 90)), true); // touches the top left corner in passing
  assert.equal(crosses(R, p(89, 110), p(109, 90)), false); // passes just outside that corner
  assert.equal(crosses(R, p(120, 110), p(120, 110)), true); // a path of no length, inside
  assert.equal(crosses(R, p(99, 110), p(99, 110)), false); // and outside
  assert.equal(crosses(R, p(150, 120), p(150, 120)), true); // on the far corner
});
test('crosses: a cover one pixel wide between two far ends is touched (twenty-five samples of the path missed it)', () => {
  const thin = { x: 501, y: 0, w: 1, h: 600 };
  const a = { x: 0, y: 300 }; const b = { x: 1200, y: 300 };
  assert.equal(crosses(thin, a, b), true);
  // what 1.4.0 did: the two ends and 23 places between them, none of which lies on the cover
  const sampled = Array.from({ length: 25 }, (_, i) => ({ x: a.x + ((b.x - a.x) * i) / 24, y: a.y + ((b.y - a.y) * i) / 24 })).some((q) => q.x >= thin.x && q.x <= thin.x + thin.w);
  assert.equal(sampled, false);
  assert.equal(crosses({ x: 500, y: 299.5, w: 400, h: 1 }, { x: 0, y: 0 }, { x: 1000, y: 600 }), true); // a thin cover lying across a slanted path
  assert.equal(crosses({ x: 0, y: 500, w: 100, h: 1 }, { x: 0, y: 0 }, { x: 1000, y: 600 }), false);
});
test('frameScale: 1 for a view that fits, and never more', () => {
  assert.equal(frameScale(1280, 800), 1); assert.equal(frameScale(2000, 1300), 1);
  assert.ok(frameScale(2560, 1305) < 1 && frameScale(2001, 100) < 1 && frameScale(1500, 1800) < 1);
});

// ---- I02 at the capture: an image that may hold FastQA's own cursor and glow is given no frame
import { captureFrame } from '../dist/visual-frame.js';
test('a frame is not given while the indicator is not confirmed gone from the page', async () => {
  let asked = 0;
  const page = { evaluate: async () => { asked++; }, screenshot: async () => { asked++; } };
  const got = await captureFrame({ page, docGen: 1, inputGen: 1 }, { mask: [], maskColor: '#000', note: '', layer: 'unknown' });
  assert.match(got.refused, /no frame: FastQA's own indicator of visual targeting could not be confirmed gone from the page/);
  assert.equal(asked, 0); // nothing was captured and nothing asked of the page
});

// ---- C06: what was read between the checks of a point and its input (what a form is sent with) is not trusted to
// have left the page as it was: the checks run once more, and the same thing must lie under the point
import { aim, confirm } from '../dist/visual-frame.js';
const looked = (hits) => {
  let i = 0; const r = rig();
  r.page.evaluate = async () => ({ geom: G, hit: hits[Math.min(i++, hits.length - 1)] });
  r.page.locator = () => ({ evaluateAll: async () => [] });
  Object.assign(r.aim.frame, { masks: [], geom: G });
  r.session.cfg = { privacy: { maskSelectors: [] } };
  return r;
};
const SAVE = { kind: 'control', tag: 'button', role: '', name: 'Save', type: '', disabled: false, masked: false };
test('C06 the same control under the point at the second look: the step goes on', async () => {
  const r = looked([SAVE, SAVE]);
  const step = { do: 'click', point: { frame: 'V-0123abcd', x: 10, y: 20 } };
  const a = await aim(r.session, step);
  const b = await confirm(r.session, step, a);
  assert.deepEqual(b.hit, SAVE);
  assert.notEqual(r.session.visual, undefined);
});
test('C06 another control under the point at the second look: refused, the frame ends, nothing is sent', async () => {
  for (const now of [{ ...SAVE, name: 'Delete' }, { ...SAVE, disabled: true }, { ...SAVE, kind: 'element', tag: 'div', name: '' }]) {
    const r = looked([SAVE, now]);
    const step = { do: 'click', point: { frame: 'V-0123abcd', x: 10, y: 20 } };
    const a = await aim(r.session, step);
    await assert.rejects(confirm(r.session, step, a), (e) => e instanceof VisualRefusal && e.sent === false && (e.code === 'target_uncertain' || e.code === 'disabled_target'));
    assert.deepEqual(r.calls, []);
    if (!now.disabled) { assert.equal(r.session.visual, undefined); assert.match(r.session.visualGone.why, /changed while the step was prepared/); }
  }
});
test('C06 a call cancelled between the two looks: refused before any input', async () => {
  const r = looked([SAVE, SAVE]);
  const step = { do: 'click', point: { frame: 'V-0123abcd', x: 10, y: 20 } };
  const a = await aim(r.session, step);
  r.ctl.abort();
  await assert.rejects(confirm(r.session, step, a), (e) => e.code === 'cancelled_before_input' && e.sent === false);
  assert.deepEqual(r.calls, []);
});

// ---- I06: what a frame keeps is released with it
import { keepFrame, endFrame } from '../dist/visual-frame.js';
test('I06 a frame that ends keeps nothing: its image, its watch and its timer are let go, and a newer frame is not touched', () => {
  const page = { isClosed: () => true };
  const mk = (id) => ({ id, page, at: performance.now(), raw: Buffer.alloc(1000), watch: { page, partial: false, id: 1 } });
  const session = { visual: undefined, visualGone: undefined };
  const one = mk('V-00000001'); keepFrame(session, one);
  assert.equal(session.visual, one);
  assert.ok(one.expiry, 'a frame nobody acts on ends by itself');
  assert.equal(one.expiry.hasRef(), false, 'its timer keeps no process open');
  endFrame(session, 'a newer frame was asked for');
  assert.equal(session.visual, undefined);
  assert.deepEqual([one.raw, one.watch, one.expiry], [undefined, undefined, undefined]);
  assert.deepEqual(session.visualGone, { id: 'V-00000001', why: 'a newer frame was asked for' });
  // ending when there is no frame is nothing; the end of an older frame is not the end of a newer one
  endFrame(session, 'again'); assert.equal(session.visualGone.why, 'a newer frame was asked for');
  const two = mk('V-00000002'); keepFrame(session, two);
  assert.ok(two.raw && two.watch && two.expiry);
  endFrame(session, 'done'); assert.equal(two.raw, undefined);
});
test('I06 a session that closes lets go of its frame in a page that stays open (an attached browser): the watch is ended there', async () => {
  const sent = [];
  const cdp = { send: async (method, params) => { sent.push([method, params?.expression ?? '']); return method === 'Page.getFrameTree' ? { frameTree: { frame: { id: 'F' } } } : method === 'Page.createIsolatedWorld' ? { executionContextId: 7 } : { result: { value: { kept: 0, partial: false, id: 1 } } }; } };
  const page = { isClosed: () => false, context: () => ({ newCDPSession: async () => cdp }) };
  const { startWatch } = await import('../dist/visual-watch.js');
  const watch = await startWatch(page);
  assert.ok(watch, 'the watch started in the stand-in page');
  const f = { id: 'V-00000003', page, at: performance.now(), raw: Buffer.alloc(1000), watch };
  const session = { visual: undefined, visualGone: undefined };
  keepFrame(session, f);
  const before = sent.length;
  // what Session.closeContext does with the frame it holds
  session.visual.release();
  await new Promise((ok) => setImmediate(ok)); await new Promise((ok) => setImmediate(ok));
  assert.deepEqual([f.raw, f.watch, f.expiry], [undefined, undefined, undefined]);
  const end = sent.slice(before).filter(([m, e]) => m === 'Runtime.evaluate' && /\.stop\(/.test(e));
  assert.equal(end.length, 1, 'the page is told to end the watch');
});
test('C09 a page whose button could not be released: the step is not "nothing was sent", for a release was', async () => {
  const r = rig({ failOn: 'up' });
  await assert.rejects(sendInput(r.session, DRAG, r.aim), may());
  assert.equal(mayBeHeld(r.page), true);
  r.session.visual = r.aim.frame; r.aim.frame.at = performance.now();
  const before = r.calls.length;
  await assert.rejects(sendInput(r.session, CLICK, r.aim), (e) => e.code === 'input_may_have_run' && e.sent === true && /the step at the point was not sent, and a release of the button was/.test(e.message));
  assert.deepEqual(r.calls.slice(before), ['up'], 'one release, and no move or press');
});
