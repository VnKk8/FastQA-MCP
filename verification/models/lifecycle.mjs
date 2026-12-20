// E3 model (verification/specs/E3-lifecycle.md): the life of a visual frame and of the input sent by its point, as a
// pure transition function over a small state, and a breadth-first explorer that visits every state reachable within
// the bounds below and checks the invariants on every state and every transition.
//
// It is a reference of the intended protocol, not a copy of visual-frame.ts: nothing here is imported from it. A
// finite enumeration is not a proof, and a property of this model is not a property of the TypeScript; the Node tests
// (bench/unit-verified-core.mjs, C07–C09) drive the production code for the cases this model makes sharp.
//
//   node verification/models/lifecycle.mjs            explore the correct model, print the counts
//   node verification/models/lifecycle.mjs --self-test inject each violation and show the shortest trace that finds it
//
// Two lanes, each with its own two pages. The low-level input a transition sends is returned with it (`out`), so the
// invariants can look at exactly what reached a page and why: `intent` (the action itself) or `cleanup` (a release).

import { pathToFileURL } from 'node:url';

export const BOUNDS = { lanes: 2, pagesPerLane: 2, generations: 2, framesPerLane: 2 };
/**
 * Events each lane may take (-1: no limit but the value bounds). The two runs the tests use: 'one-lane' explores every
 * state of lane 0 while lane 1 waits; 'two-lanes' lets both lanes act, interleaved, each for a bounded number of events.
 */
export const RUNS = { 'one-lane': [-1, 0], 'two-lanes': [6, 3] };

/** The low-level steps of each visual action: one action, several events (a double click is two presses of ONE action). */
export const PROGRAMS = {
  click: [['move'], ['down', 'left'], ['up', 'left']],
  rightclick: [['move'], ['down', 'right'], ['up', 'right']],
  dblclick: [['move'], ['down', 'left'], ['up', 'left'], ['down', 'left'], ['up', 'left']],
  drag: [['move'], ['down', 'left'], ['move'], ['up', 'left']],
};

const page = () => ({ gen: 0, held: 'none', truth: 'none', quarantined: false, late: 'none' });
const lane = (budget) => ({ open: true, cur: 0, pages: [page(), page()], frame: null, made: 0, consumed: 0, act: null, budget });
export const initial = (budgets = RUNS['one-lane']) => ({ lanes: [lane(budgets[0]), lane(budgets[1])] });
// page.held: the button the server believes may be down (what it keeps); page.truth: the button that may physically be
// down (what the browser may have). Only the explorer reads truth; the protocol may only act on held.

/** A copy of a state, by hand: the shape is fixed and this is the hot path of the explorer. */
const clone = (s) => ({ lanes: s.lanes.map((L) => ({ ...L, pages: L.pages.map((p) => ({ ...p })), frame: L.frame && { ...L.frame },
  act: L.act && { ...L.act, pending: L.act.pending && { ...L.act.pending } } })) });

/** Every event that may be tried in a state (the transition decides whether it is enabled). */
export function events(s) {
  const out = [];
  s.lanes.forEach((L, l) => {
    if (!L.open || L.budget === 0) return;
    const simple = ['capture', 'expire', 'navigate', 'switch', 'confirm', 'abort', 'request', 'ack', 'fail', 'timeout', 'cleanup',
      'retry-ok', 'retry-fail', 'close', 'semantic', 'late-0', 'late-1', 'under-same', 'under-other'];
    for (const type of simple) out.push({ type, lane: l });
    for (const kind of Object.keys(PROGRAMS)) for (let ref = 0; ref < s.lanes.length; ref++) out.push({ type: 'validate', lane: l, kind, ref });
  });
  return out;
}

/**
 * The transition: the next state and the input it sends, or null when the event is not enabled. `bug` names one
 * deliberate defect (see BUGS) for the self-test; the correct protocol is bug = undefined.
 */
export function step(s0, ev, bug) {
  const s = clone(s0); const L = s.lanes[ev.lane]; const P = L.pages[L.cur]; const out = [];
  const emit = (pageIx, op, button, purpose) => {
    out.push({ lane: ev.lane, page: pageIx, op, button, purpose });
    L.pages[pageIx].late = 'none'; // the channel is in order: a later event makes an old late answer carry no news
  };
  let result = null; // how the action ended, when it ended here: an output of the transition, not kept
  const A = L.act; const end = (r) => { result = r; L.act = null; };
  const authorized = (ref) => {
    const F = s.lanes[ref].frame;
    if (!F) return false;
    return (ref === ev.lane || bug === 'confirm-accepts-other-lane') && F.valid && (!F.used || bug === 'frame-reused')
      && F.page === L.cur && (F.gen === P.gen || bug === 'confirm-ignores-generation') && !P.quarantined;
  };
  switch (ev.type) {
    case 'capture':
      if (A || L.made >= BOUNDS.framesPerLane) return null;
      L.frame = { n: L.made, page: L.cur, gen: P.gen, valid: true, used: false }; L.made++;
      break;
    case 'expire': if (!L.frame?.valid) return null; L.frame.valid = false; break;
    case 'navigate': if (P.gen >= BOUNDS.generations - 1) return null; P.gen++; break;
    case 'switch': if (A) return null; L.cur = 1 - L.cur; break;
    case 'validate': {
      if (A || !s.lanes[ev.ref].frame) return null;
      if (!authorized(ev.ref)) { if (L.frame && ev.ref === ev.lane) L.frame.valid = false; end('refused'); break; }
      L.act = { kind: ev.kind, ref: ev.ref, frame: s.lanes[ev.ref].frame.n, page: L.cur, ready: false, cancel: false, sent: false,
        pc: 0, emitted: -1, pending: null, cleanup: 'none', looked: 'none' };
      break;
    }
    case 'confirm': {
      // the last look before the first event: every check again, and the frame is used up before anything leaves
      if (!A || A.ready) return null;
      if (A.cancel) { end('cancelled_before_input'); break; }
      if (!authorized(A.ref)) { end('refused'); break; }
      const F = s.lanes[A.ref].frame;
      if (bug !== 'frame-reused') F.used = true;
      if (A.ref === ev.lane) L.consumed |= 1 << F.n;
      A.ready = true;
      break;
    }
    case 'abort': if (!A || A.cancel) return null; A.cancel = true; break;
    // (1.4.4) the look under the pointer, once, after the move was answered and before the first press: a page can
    // answer a pointer (a row shows its actions under it). Another thing there: nothing is pressed, and the action
    // ends as input that may have run (the pointer did move).
    case 'under-same': case 'under-other': {
      if (!A || !A.ready || A.pending || A.cleanup !== 'none' || A.cancel || A.pc !== 1 || A.looked !== 'none') return null;
      if (ev.type === 'under-same') A.looked = 'same';
      else if (bug === 'press-without-look') A.looked = 'other';
      else end('input_may_have_run');
      break;
    }
    case 'request': {
      if (!A || !A.ready || A.pending || A.cleanup !== 'none') return null;
      const prog = PROGRAMS[A.kind]; const Pg = L.pages[A.page];
      const [op, button] = prog[A.pc];
      const ignoreCancel = bug === 'dblclick-ignores-cancel' && A.kind === 'dblclick' && A.pc === 3;
      if (A.cancel && !ignoreCancel) {
        // cancellation acknowledged: nothing new is pressed or moved; a button that may be down is released (cleanup)
        if (Pg.held !== 'none') A.cleanup = 'needed';
        else end(A.sent ? 'input_may_have_run' : 'cancelled_before_input');
        break;
      }
      // (1.4.4) the pointer rests at the point: nothing is pressed before the page was looked at once more under it
      if (A.pc === 1 && A.looked !== 'same' && bug !== 'press-without-look') return null;
      emit(A.page, op, button, 'intent'); A.sent = true; A.emitted = A.pc;
      if (op === 'down') { Pg.held = button; Pg.truth = button; }
      A.pending = { op, button, cleanup: false };
      break;
    }
    case 'ack': case 'fail': case 'timeout': {
      if (!A || !A.pending) return null;
      const Pg = L.pages[A.page]; const { op, button, cleanup } = A.pending;
      // (1.4.3: a wait can end for any event, not only a release. The event itself is not taken back by that: it may
      // still reach the page, in the order it was sent.)
      A.pending = null;
      if (cleanup) {
        if (ev.type === 'ack') { Pg.truth = Pg.truth === button ? 'none' : Pg.truth; Pg.held = 'none'; }
        else {
          if (ev.type === 'timeout') Pg.late = button;
          if (bug === 'failed-cleanup-forgets-button') Pg.held = 'none'; else Pg.quarantined = true;
        }
        end('input_may_have_run');
        break;
      }
      if (op === 'up') A.upOut = ev.type === 'timeout';
      if (ev.type === 'ack') {
        if (op === 'up') { if (Pg.truth === button) Pg.truth = 'none'; if (Pg.held === button) Pg.held = 'none'; }
        A.pc++;
        if (A.pc === PROGRAMS[A.kind].length) end('ok');
        break;
      }
      // A release whose wait ended is still on its way: it IS the release of this press. No second one is sent after
      // it; the same one is waited for once more, bounded, as a cleanup would be.
      if (ev.type === 'timeout' && op === 'up' && bug !== 'second-release-while-first-on-its-way') {
        A.cleanup = 'pending'; A.pending = { op: 'up', button, cleanup: true };
        break;
      }
      if (ev.type === 'timeout' && op === 'up') Pg.late = button;
      // a failed or unanswered event may have reached the page: never sent again, a possibly held button is released
      if (bug === 'down-repeated-after-failure' && op === 'down') break; // the same press is requested once more
      if (Pg.held !== 'none') A.cleanup = 'needed';
      else end(bug === 'move-failure-reported-nothing-sent' && op === 'move' ? 'cancelled_before_input' : 'input_may_have_run');
      break;
    }
    case 'cleanup': {
      if (!A || A.cleanup !== 'needed' || A.pending) return null;
      const Pg = L.pages[A.page];
      const button = bug === 'cleanup-uses-left-button' ? 'left' : Pg.held;
      emit(A.page, 'up', button, 'cleanup');
      A.cleanup = 'pending'; A.pending = { op: 'up', button, cleanup: true };
      break;
    }
    case 'retry-ok': case 'retry-fail': {
      // releaseHeld: before further input on a quarantined page, one more release of the button that may be held
      if (A || !P.quarantined) return null;
      // (1.4.4, T11) a release that is still on its way is waited for, also after the call returned to the host: the
      // next call sends no other one. Only a release that failed is followed by one more.
      if (P.late !== 'none' && bug !== 'release-resent-at-reentry') return null;
      const button = bug === 'cleanup-uses-left-button' ? 'left' : P.held;
      emit(L.cur, 'up', button, 'cleanup');
      if (ev.type === 'retry-ok') {
        if (P.truth === button) P.truth = 'none';
        if (P.held === button || bug === 'cleanup-uses-left-button') { P.held = 'none'; P.quarantined = false; }
      }
      break;
    }
    case 'late-0': case 'late-1': {
      // the answer to an up that timed out arrives: it was delivered. It confirms that release and touches no frame
      const Pg = L.pages[ev.type === 'late-0' ? 0 : 1];
      if (Pg.late === 'none') return null;
      if (Pg.truth === Pg.late) Pg.truth = 'none';
      if (Pg.held === Pg.late && !(A && A.page === (ev.type === 'late-0' ? 0 : 1))) { Pg.held = 'none'; Pg.quarantined = false; }
      Pg.late = 'none';
      if (bug === 'late-completion-ends-frame' && L.frame) L.frame.valid = false;
      break;
    }
    case 'close': {
      s.lanes[ev.lane] = { ...lane(0), open: false, cur: 0 };
      if (bug === 'close-clears-other-lane') { const o = s.lanes[1 - ev.lane]; if (o.frame) o.frame = null; }
      break;
    }
    case 'semantic': {
      // an act by name or a script step on the lane's page: input, and an action that ends the frame
      if (A || (P.quarantined && bug !== 'semantic-on-quarantined-page')) return null;
      emit(L.cur, 'semantic', 'none', 'intent');
      if (L.frame) L.frame.valid = false;
      break;
    }
    default: return null;
  }
  const M = s.lanes[ev.lane];
  if (M.open && M.budget > 0) M.budget--;
  return { state: s, out, result };
}

/** The deliberate defects the self-test injects, each with the invariants expected to catch it. */
export const BUGS = {
  'confirm-ignores-generation': ['T1'],
  'confirm-accepts-other-lane': ['T1'],
  'frame-reused': ['T1', 'T2'],
  'dblclick-ignores-cancel': ['T3'],
  'cleanup-uses-left-button': ['T9', 'S1'],
  'semantic-on-quarantined-page': ['T4'],
  'move-failure-reported-nothing-sent': ['T5'],
  'down-repeated-after-failure': ['T6'],
  'close-clears-other-lane': ['T7'],
  'late-completion-ends-frame': ['T8'],
  'second-release-while-first-on-its-way': ['T10'],
  'release-resent-at-reentry': ['T11'],
  'press-without-look': ['T12'],
  'failed-cleanup-forgets-button': ['S1', 'S2'],
};

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** The invariants of one state: '' when they hold, else the id and what failed. */
export function checkState(s) {
  for (const [l, L] of s.lanes.entries()) {
    if (!L.open) continue;
    for (const [p, Pg] of L.pages.entries()) {
      if (Pg.truth !== 'none' && Pg.held !== Pg.truth) return `S1 lane ${l} page ${p}: the ${Pg.truth} button may be down but the server keeps "${Pg.held}"`;
      const owned = L.act && L.act.page === p;
      if (Pg.truth !== 'none' && !owned && !Pg.quarantined) return `S2 lane ${l} page ${p}: the ${Pg.truth} button may be down, no action owns it and the page is not quarantined`;
    }
  }
  return '';
}

/** The invariants of one transition (pre, event, post, what was sent): '' when they hold. */
export function checkStep(pre, ev, post, out, result) {
  const l = ev.lane; const A0 = pre.lanes[l].act; const A1 = post.lanes[l].act; const L0 = pre.lanes[l];
  if (A1?.ready && !A0?.ready) {
    const F = pre.lanes[A1.ref].frame; const Pg = L0.pages[L0.cur];
    if (A1.ref !== l) return `T1 lane ${l} was authorized by a frame of lane ${A1.ref}`;
    if (!F || !F.valid || F.used || F.page !== L0.cur || F.gen !== Pg.gen || Pg.quarantined) return `T1 lane ${l} was authorized by a frame that is not its fresh, unused frame of this page and generation`;
    if (L0.consumed & (1 << F.n)) return `T2 frame ${F.n} of lane ${l} authorized a second action`;
  }
  for (const e of out) {
    const Pg = pre.lanes[e.lane].pages[e.page];
    if (A0?.cancel && e.purpose === 'intent') return `T3 lane ${l}: ${e.op} sent as part of the action after its cancellation was acknowledged`;
    if (Pg.quarantined && !(e.op === 'up' && e.purpose === 'cleanup' && e.button === Pg.held)) return `T4 lane ${l} page ${e.page}: ${e.op} reached a quarantined page`;
    if (e.purpose === 'cleanup' && Pg.truth !== 'none' && e.button !== Pg.truth) return `T9 lane ${l} page ${e.page}: the ${Pg.truth} button was "cleaned up" by a ${e.button} release`;
    if (e.op === 'up' && e.purpose === 'cleanup' && A0?.upOut) return `T10 lane ${l} page ${e.page}: a second release was sent while the release of this press was still on its way`;
    if (e.op === 'up' && e.purpose === 'cleanup' && !A0 && pre.lanes[l].pages[e.page].late !== 'none') return `T11 lane ${l} page ${e.page}: after the call had returned, the next one sent a second release while the first was still on its way`;
    if (e.purpose === 'intent' && e.op === 'down' && A0 && A0.pc === 1 && A0.looked !== 'same') return `T12 lane ${l}: a button went down at the point though the page was not seen to show the same thing under the pointer (looked: ${A0.looked})`;
    if (e.purpose === 'intent' && A0 && A0.emitted >= A0.pc) return `T6 lane ${l}: step ${A0.pc} (${e.op}) of the ${A0.kind} was sent again after it may have run`;
  }
  if (A0 && A0.sent && /^(refused|cancelled_before_input)$/.test(result ?? '')) {
    return `T5 lane ${l}: a ${A0.kind} that sent input was reported as "${result}" (nothing sent)`;
  }
  if (!same(pre.lanes[1 - l], post.lanes[1 - l])) return `T7 an event of lane ${l} changed lane ${1 - l}`;
  if (/^late-/.test(ev.type) && !same(pre.lanes[l].frame, post.lanes[l].frame)) return `T8 a late answer on lane ${l} changed its current frame`;
  return '';
}

const label = (ev) => `${ev.type}${ev.kind ? `(${ev.kind}${ev.ref !== ev.lane ? `, frame of lane ${ev.ref}` : ''})` : ''}@L${ev.lane}`;

/**
 * Breadth-first over every reachable state, each visited once. Returns the counts and, on the first violation, the
 * shortest trace that reaches it (breadth-first: no shorter trace exists within the bounds).
 */
export function explore(bug, { run = 'one-lane', maxStates = 2_000_000 } = {}) {
  const t0 = performance.now();
  const start = initial(RUNS[run]); const k0 = JSON.stringify(start);
  const parent = new Map([[k0, null]]);
  let frontier = [start]; let depth = 0; let transitions = 0;
  const trace = (key, last) => {
    const evs = [last];
    for (let k = key; parent.get(k); k = parent.get(k)[0]) evs.unshift(parent.get(k)[1]);
    return evs.filter(Boolean).map(label);
  };
  while (frontier.length) {
    const next = [];
    for (const s of frontier) {
      const key = JSON.stringify(s);
      for (const ev of events(s)) {
        const r = step(s, ev, bug);
        if (!r) continue;
        transitions++;
        const why = checkStep(s, ev, r.state, r.out, r.result) || checkState(r.state);
        if (why) return { ok: false, run, violation: why, trace: trace(key, ev), states: parent.size, transitions, depth: depth + 1, ms: Math.round(performance.now() - t0) };
        const k = JSON.stringify(r.state);
        if (parent.has(k)) continue;
        parent.set(k, [key, ev]);
        next.push(r.state);
        if (parent.size > maxStates) throw new Error(`more than ${maxStates} states: the bounds are too wide`);
      }
    }
    if (next.length) depth++;
    frontier = next;
  }
  return { ok: true, run, states: parent.size, transitions, depth, ms: Math.round(performance.now() - t0) };
}

/** Each injected defect, explored: found, by which invariant, and the shortest trace. */
export function selfTest() {
  return Object.entries(BUGS).map(([bug, expected]) => {
    // one lane first (every state of it); a defect between lanes needs the second lane to act as well
    let r = explore(bug);
    if (r.ok) r = explore(bug, { run: 'two-lanes' });
    return { bug, expected, run: r.run, found: !r.ok, invariant: r.violation?.match(/^[A-Z]\d+/)?.[0], violation: r.violation, trace: r.trace, states: r.states, ms: r.ms };
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.includes('--self-test')) {
    for (const r of selfTest()) {
      console.log(`${r.found ? 'found' : 'MISSED'} ${r.bug} (expected ${r.expected.join('/')}) in the ${r.run} run after ${r.states} states, ${r.ms} ms`);
      if (r.found) console.log(`  ${r.violation}\n  trace: ${r.trace.join(' → ')}`);
    }
  } else {
    for (const run of Object.keys(RUNS)) {
      const r = explore(undefined, { run });
      console.log(`${run} (budgets ${JSON.stringify(RUNS[run])}, bounds ${JSON.stringify(BOUNDS)}): ${r.ok ? 'all invariants hold' : `VIOLATION ${r.violation}\n  trace: ${r.trace.join(' → ')}`}`);
      console.log(`  ${r.states} states, ${r.transitions} transitions, depth ${r.depth}, ${r.ms} ms`);
    }
  }
}
