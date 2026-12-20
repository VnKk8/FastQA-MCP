// N144-01, N144-02 (the visual part), N144-05: a cancel, a deadline or a change of the page that comes while the look
// under the pointer is still unanswered. The production sendInput is driven with a page whose every answer the test
// holds and lets go (controlled barriers, no timing decides an outcome): the move is answered, the look is held, the
// call is cancelled while it is held, and then the look answers "the same thing". What the mouse was asked to do is
// recorded call by call, and the contract is checked on that record:
//   R77 a cancel while the first look is held: no press, no wheel, and the result says the pointer moved
//   R78 a cancel while the look before the second press of a double click is held: no second press, one click said
//   R79 a cancel while an earlier release is waited for at the start of the next call: no new input at all
//   R80 a look that never answers: the call ends within its bound; a late answer presses nothing and touches no newer call
//   R86 the shortest trace the lifecycle model finds for its injected defect, replayed on the production code
// with controls that must still pass (a look that answers at once, a cancel after the button went down, a cancel
// between the moves of a drag). Development only: nothing here ships.
import test from 'node:test';
import assert from 'node:assert/strict';

// the bound of an event and of a look, short here so a look that never answers is tested in seconds
process.env.FASTQA_TIMEOUT_MS ??= '1200';
const TIMEOUT = Number(process.env.FASTQA_TIMEOUT_MS);
const DIST = process.env.FASTQA_TEST_DIST ? new URL(`file:///${process.env.FASTQA_TEST_DIST.replace(/\\/g, '/').replace(/index\.js$/, '')}`) : new URL('../dist/', import.meta.url);
const { sendInput, releaseHeld, mayBeHeld, VisualRefusal } = await import(new URL('visual-frame.js', DIST).href);
const { startWatch } = await import(new URL('visual-watch.js', DIST).href);
const { explore } = await import('../verification/models/lifecycle.mjs');

const unhandled = [];
process.on('unhandledRejection', (e) => unhandled.push(String(e?.message ?? e)));

const HIT = { kind: 'control', tag: 'button', role: '', name: 'Save', type: '', disabled: false, masked: false };
const G = { w: 1280, h: 800, vw: 1280, vh: 800, sx: 0, sy: 0, dpr: 1, zoom: 1, vx: 0, vy: 0 };
const deferred = () => { let ok; let no; const promise = new Promise((a, b) => { ok = a; no = b; }); return { promise, ok, no }; };
const show = (j) => JSON.stringify(j);
const ops = (journal) => journal.map((j) => j[0]);
const settles = (p, ms) => Promise.race([p.then(() => 'resolved', (e) => e), new Promise((r) => setTimeout(() => r('still pending'), ms))]);
const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));

/**
 * A page that answers like a browser, with a watch on it as a frame has one. Every call of the mouse is recorded in
 * `journal`, and so is every look ('look' for what lies under the pointer, 'under' for the watch's own look).
 * hold: the n-th look of what lies under the pointer is not answered until the test lets it go (looks[n - 1].ok).
 * mouse: per call name, a function that may stand in for the answer (it gets the call's number).
 */
async function rig({ kind = 'click', hold = [], mouse: hooks = {}, endHit = HIT } = {}) {
  const journal = []; const ctl = new AbortController(); const seen = {};
  const looks = []; const asked = []; // asked[n]: resolves when the n-th look is asked
  for (let i = 0; i < 8; i++) asked.push(deferred());
  const mouse = {};
  for (const name of ['move', 'down', 'up', 'wheel']) {
    mouse[name] = async (...a) => {
      seen[name] = (seen[name] ?? 0) + 1; journal.push([name, ...a]);
      if (hooks[name]) return hooks[name](seen[name], ...a);
    };
  }
  const cdp = { send: async (m, p) => {
    if (m === 'Page.getFrameTree') return { frameTree: { frame: { id: 'F' } } };
    if (m === 'Page.createIsolatedWorld') return { executionContextId: 1 };
    if (m === 'Runtime.evaluate' && /underInPage/.test(p.expression)) { journal.push(['under']); return { result: { value: '' } }; }
    if (m === 'Runtime.evaluate' && /startInPage/.test(p.expression)) return { result: { value: { kept: 1, partial: false, id: 1 } } };
    return { result: { value: undefined } };
  }, detach: async () => {} };
  let n = 0;
  const page = {
    isClosed: () => false, mouse,
    context: () => ({ newCDPSession: async () => cdp }),
    locator: () => ({ evaluateAll: async () => [] }),
    evaluate: (_fn, arg) => {
      const k = n++; journal.push(['look', arg?.x, arg?.y]);
      const d = deferred(); looks[k] = d; asked[k].ok();
      // a look at the end of a drag answers with what lies there
      const hit = arg && arg.x === 90 && arg.y === 100 ? endHit : HIT;
      if (!hold.includes(k + 1)) d.ok({ geom: G, hit });
      return d.promise.then((v) => v ?? { geom: G, hit });
    },
  };
  const watch = await startWatch(page);
  assert.ok(watch, 'the watch of the test page starts');
  const frame = { id: 'V-0123abcd', page, geom: G, docGen: 3, inputGen: 7, at: performance.now(), kx: 1, ky: 1, width: 1280, height: 800, masks: [], watch };
  const session = { signal: ctl.signal, visual: frame, page, docGen: 3, inputGen: 7, cfg: { privacy: { maskSelectors: [] } } };
  const step = kind === 'drag' ? { do: 'drag', point: { frame: frame.id, x: 10, y: 20 }, to: { x: 90, y: 100 } }
    : kind === 'scroll' ? { do: 'scroll', value: 'down 100', point: { frame: frame.id, x: 10, y: 20 } }
    : { do: kind, point: { frame: frame.id, x: 10, y: 20 } };
  const a = { frame, at: { x: 10, y: 20 }, ...(kind === 'drag' ? { to: { x: 90, y: 100 }, toHit: HIT } : {}), hit: HIT };
  /** a new frame, with a watch, for the next call on the same page */
  const next = async () => {
    const f = { ...frame, id: 'V-0123abce', at: performance.now(), watch: await startWatch(page) };
    session.visual = f;
    return { frame: f, at: { x: 30, y: 40 }, hit: HIT };
  };
  return { journal, ctl, page, session, step, a, looks, asked, next };
}
const mayHaveRun = (e) => e instanceof VisualRefusal && e.code === 'input_may_have_run' && e.sent === true;
const PRESS = new Set(['down', 'wheel']);
const intentAfter = (journal, from) => journal.slice(from).filter((j) => PRESS.has(j[0]) || j[0] === 'move');

// ---- controls: the look answers at once and every action is sent whole -------------------------------------------
test('control: a look that answers at once lets every kind of action through, whole', async () => {
  const want = { click: ['move', 'look', 'under', 'down', 'up'], rightclick: ['move', 'look', 'under', 'down', 'up'],
    dblclick: ['move', 'look', 'under', 'down', 'up', 'look', 'under', 'down', 'up'], scroll: ['move', 'look', 'under', 'wheel'] };
  for (const [kind, seq] of Object.entries(want)) {
    const r = await rig({ kind });
    await sendInput(r.session, r.step, r.a);
    const got = ops(r.journal).filter((o) => o !== 'under' || seq.includes('under'));
    assert.deepEqual(got.filter((o) => !['look', 'under'].includes(o)), seq.filter((o) => !['look', 'under'].includes(o)), `${kind}: ${show(r.journal)}`);
  }
  const d = await rig({ kind: 'drag' });
  await sendInput(d.session, d.step, d.a);
  const moves = ops(d.journal).filter((o) => o === 'move').length;
  assert.deepEqual(ops(d.journal).filter((o) => o === 'down' || o === 'up'), ['down', 'up'], `drag: ${show(d.journal)}`);
  assert.equal(moves, 9, 'a drag: the move to the start and eight moves to the end');
});

// ---- R77: a cancel while the first look is held ---------------------------------------------------------------------
for (const kind of ['click', 'rightclick', 'dblclick', 'drag', 'scroll']) {
  test(`R77 ${kind}: cancelled while the look under the pointer is held, then the look answers "the same": nothing is pressed`, { timeout: 10_000 }, async () => {
    const r = await rig({ kind, hold: [1] });
    const call = sendInput(r.session, r.step, r.a);
    await r.asked[0].promise; // the move was answered and the look is asked
    r.ctl.abort();
    const early = await settles(call, 300); // a cancel ends the wait for the look: the call does not wait for the page
    r.looks[0].ok({ geom: G, hit: HIT }); // and only then does the look answer: the same thing lies there
    const got = early === 'still pending' ? await settles(call, 3000) : early;
    await tick(50);
    console.log(`# R77 ${kind}: ${show(r.journal)} → ${got instanceof Error ? `${got.code} sent=${got.sent}: ${got.message}` : got}${early === 'still pending' ? ' (the call waited for the held look)' : ''}`);
    assert.deepEqual(r.journal.filter((j) => PRESS.has(j[0])), [], 'no press and no wheel turn after the cancel was seen');
    assert.equal(r.journal.filter((j) => j[0] === 'move').length, 1, 'no move after the first one');
    assert.ok(mayHaveRun(got), `the pointer moved: input that may have run, never "nothing was sent" (${got?.message ?? got})`);
    assert.match(got.message, /cancelled/);
    assert.match(got.message, /nothing (else )?was (sent|pressed)/);
    assert.doesNotMatch(got.message, /^nothing was sent/);
    assert.notEqual(early, 'still pending', 'the cancel ended the call while the look was still held (bounded return)');
  });
}

// ---- R78: a cancel while the look before the second press is held ---------------------------------------------------
test('R78 a double click cancelled while the look before its second press is held: one click, no second press', { timeout: 10_000 }, async () => {
  const r = await rig({ kind: 'dblclick', hold: [2] });
  const call = sendInput(r.session, r.step, r.a);
  await r.asked[1].promise;
  r.ctl.abort();
  const early = await settles(call, 300);
  r.looks[1].ok({ geom: G, hit: HIT });
  const got = early === 'still pending' ? await settles(call, 3000) : early;
  await tick(50);
  console.log(`# R78: ${show(r.journal)} → ${got instanceof Error ? `${got.code} sent=${got.sent}: ${got.message}` : got}`);
  assert.equal(r.journal.filter((j) => j[0] === 'down').length, 1, 'no second press after the cancel was seen');
  assert.equal(r.journal.filter((j) => j[0] === 'up').length, 1, 'the first click was released once, and nothing more');
  assert.ok(mayHaveRun(got), String(got?.message ?? got));
  assert.match(got.message, /one click reached the page and the second was not sent/);
  assert.notEqual(early, 'still pending', 'bounded return');
});

// ---- R79: a cancel while an earlier release is waited for at the start of the next call -----------------------------
test('R79 cancelled while the release of an earlier input is awaited at the start of the next call: the release may finish, nothing new leaves', { timeout: 20_000 }, async () => {
  // the first call: its release is answered after the 2 s it is waited for, so the page is kept with that release on its way
  const upLate = deferred();
  const r = await rig({ kind: 'drag', mouse: { up: (n) => (n === 1 ? upLate.promise : undefined) } });
  assert.ok(mayHaveRun(await settles(sendInput(r.session, r.step, r.a), TIMEOUT + 4000)));
  assert.equal(mayBeHeld(r.page), true, 'the page is kept while its release is unanswered');
  const before = r.journal.length;
  const b = await r.next();
  const call = sendInput(r.session, { do: 'click', point: { frame: b.frame.id, x: 30, y: 40 } }, b);
  await tick(100); // the call waits for the release that is on its way
  r.ctl.abort();
  upLate.ok(); // and then the browser answers that release
  const got = await settles(call, 3000);
  await tick(50);
  console.log(`# R79: after the first call ${show(r.journal.slice(before))} → ${got instanceof Error ? `${got.code} sent=${got.sent}: ${got.message}` : got}`);
  assert.deepEqual(intentAfter(r.journal, before), [], 'no move, press or wheel turn after the cancel');
  assert.deepEqual(r.journal.slice(before).filter((j) => j[0] === 'up'), [], 'no second release: the one on its way was answered');
  assert.ok(got instanceof VisualRefusal && got.sent === false && got.code === 'cancelled_before_input', `${got?.code} sent=${got?.sent}: ${got?.message ?? got}`);
  assert.equal(mayBeHeld(r.page), false, 'the late answer confirmed the release');
});

// ---- R80: a look that never answers ---------------------------------------------------------------------------------
test('R80 a look that never answers: the call ends within its bound, nothing is pressed; its late answer presses nothing and leaves the next call alone', { timeout: 20_000 }, async () => {
  const r = await rig({ kind: 'click', hold: [1] });
  const t0 = Date.now();
  const got = await settles(sendInput(r.session, r.step, r.a), TIMEOUT + 2500);
  const took = Date.now() - t0;
  console.log(`# R80 a look that never answers: ${show(r.journal)} after ${took} ms → ${got instanceof Error ? `${got.code} sent=${got.sent}: ${got.message}` : got}`);
  assert.notEqual(got, 'still pending', `the call ended within its bound (${TIMEOUT} ms and margin)`);
  assert.ok(mayHaveRun(got), String(got?.message ?? got));
  assert.match(got.message, /nothing was pressed/);
  assert.deepEqual(r.journal.filter((j) => PRESS.has(j[0])), []);
  // the next call on the same page, with a frame of its own, is acted on; the old look answers in the middle of it
  const before = r.journal.length;
  const b = await r.next();
  const nextCall = sendInput(r.session, { do: 'click', point: { frame: b.frame.id, x: 30, y: 40 } }, b);
  r.looks[0].ok({ geom: G, hit: HIT });
  await nextCall;
  await tick(100);
  console.log(`# R80 the next call, with the late answer of the old look in between: ${show(r.journal.slice(before))}`);
  assert.deepEqual(r.journal.slice(before).filter((j) => PRESS.has(j[0]) || j[0] === 'up').map((j) => j[0]), ['down', 'up'], 'one click, the new call\'s own');
  assert.deepEqual(unhandled, [], 'no unhandled rejection');
});

test('R80 a look whose answer fails after the call ended: no unhandled rejection, nothing pressed', { timeout: 20_000 }, async () => {
  const r = await rig({ kind: 'click', hold: [1] });
  const call = sendInput(r.session, r.step, r.a);
  await r.asked[0].promise;
  r.ctl.abort();
  const early = await settles(call, 300);
  r.looks[0].no(new Error('Target page, context or browser has been closed'));
  const got = early === 'still pending' ? await settles(call, 3000) : early;
  await tick(100);
  assert.ok(mayHaveRun(got), String(got?.message ?? got));
  assert.deepEqual(r.journal.filter((j) => PRESS.has(j[0])), []);
  assert.deepEqual(unhandled, [], 'no unhandled rejection');
});

// ---- the page changed while the look was held (generation) ----------------------------------------------------------
for (const [what, change] of [['navigated', (s) => { s.docGen++; }], ['another page is acted on', (s) => { s.page = { isClosed: () => false }; }]]) {
  test(`generation: the page ${what} while the look was held, then the look answers "the same": nothing is pressed`, { timeout: 10_000 }, async () => {
    const r = await rig({ kind: 'click', hold: [1] });
    const call = sendInput(r.session, r.step, r.a);
    await r.asked[0].promise;
    change(r.session);
    r.looks[0].ok({ geom: G, hit: HIT });
    const got = await settles(call, 3000);
    console.log(`# generation (${what}): ${show(r.journal)} → ${got instanceof Error ? `${got.code} sent=${got.sent}: ${got.message}` : got}`);
    assert.deepEqual(r.journal.filter((j) => PRESS.has(j[0])), [], 'no press on a page that is not the one the point was checked on');
    assert.ok(mayHaveRun(got), String(got?.message ?? got));
  });
}

// ---- controls of the cleanup: a release after a cancel is allowed ---------------------------------------------------
test('control: cancelled as the button goes down: the press is released once, and nothing else is pressed', { timeout: 10_000 }, async () => {
  for (const kind of ['click', 'drag']) {
    const r = await rig({ kind });
    r.page.mouse.down = async (...a) => { r.journal.push(['down', ...a]); r.ctl.abort(); };
    const got = await settles(sendInput(r.session, r.step, r.a), 3000);
    console.log(`# cancel at the press (${kind}): ${show(r.journal)} → ${got instanceof Error ? got.code : got}`);
    assert.equal(r.journal.filter((j) => j[0] === 'down').length, 1);
    assert.equal(r.journal.filter((j) => j[0] === 'up').length, 1, 'the one release is allowed (cleanup)');
    // a click whose press and release both went out is a click that was sent: said as done, never as nothing sent
    if (kind === 'click') assert.equal(got, 'resolved');
    else { assert.ok(mayHaveRun(got)); assert.equal(r.journal.filter((j) => j[0] === 'move').length, 1, 'a drag cancelled at its press moves no further'); }
  }
});
test('control: a drag cancelled between its moves stops where it is and is released once', { timeout: 10_000 }, async () => {
  const r = await rig({ kind: 'drag', mouse: { move: (n) => { if (n === 3) r.ctl.abort(); } } });
  const got = await settles(sendInput(r.session, r.step, r.a), 3000);
  assert.equal(r.journal.filter((j) => j[0] === 'move').length, 3, show(r.journal));
  assert.deepEqual(r.journal.filter((j) => j[0] === 'down' || j[0] === 'up').map((j) => j[0]), ['down', 'up']);
  assert.ok(mayHaveRun(got));
  assert.match(got.message, /cancelled while the button was held/);
});

// ---- R86: the model's counterexample, replayed on the production code -----------------------------------------------
test('R86 the lifecycle model finds the press after a cancel during the look, and the production code does not do it', { timeout: 10_000 }, async () => {
  const m = explore('press-after-cancel-during-look');
  assert.equal(m.ok, false, 'the injected defect is found');
  assert.match(m.violation, /^T3 /);
  console.log(`# R86 model: ${m.violation}\n#   trace: ${m.trace.join(' → ')}`);
  // the same events on the production code: validate, confirm, move and its answer, the look begins, abort, the look answers "same", request
  const want = ['validate(click)@L0', 'confirm@L0', 'request@L0', 'ack@L0', 'look-begin@L0', 'abort@L0', 'look-same@L0', 'request@L0'];
  assert.deepEqual(m.trace.slice(-want.length), want, 'the shortest trace is the one replayed below');
  const r = await rig({ kind: 'click', hold: [1] });
  const call = sendInput(r.session, r.step, r.a); // validate and confirm were done by aim(); the move is requested and answered
  await r.asked[0].promise; // look-begin
  r.ctl.abort(); // abort
  r.looks[0].ok({ geom: G, hit: HIT }); // look-same
  const got = await settles(call, 3000); // request: the press the model's defect sends
  assert.deepEqual(r.journal.filter((j) => PRESS.has(j[0])), [], `production: ${show(r.journal)}`);
  assert.ok(mayHaveRun(got));
});
