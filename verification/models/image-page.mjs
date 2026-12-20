// E3 model, second part (verification/specs/E3-lifecycle.md, "1.4.4: the page kept for image work"): the life of the
// one page FastQA keeps for work on its own images (a screenshot made smaller, two captures compared), of the callers
// that wait for it and of the work a cancelled caller leaves behind. A pure transition function over a small state and
// a breadth-first explorer, as lifecycle.mjs.
//
// It is a reference of the intended protocol, not a copy of compute.ts: nothing here is imported from it. A finite
// enumeration is not a proof, and a property of this model is not a property of the TypeScript; bench/image-work.mjs
// drives the production code with injected faults for the cases this model makes sharp.
//
//   node verification/models/image-page.mjs             explore the correct model, print the counts
//   node verification/models/image-page.mjs --self-test  inject each violation and show the trace that finds it

import { pathToFileURL } from 'node:url';

/** calls: how many callers arrive in one run; pages: how many pages may ever be made; leftMax: LEFT_MAX of the model (4 in compute.ts). */
export const BOUNDS = { calls: 4, pages: 3, leftMax: 2 };

// A page: st making (being made) | ready | dead (takes no new work) | closed. kept: it is the one new work goes to.
// ctx: its browser context exists. waiters: callers waiting for it to be made. run: work whose caller waits.
// left: work whose caller was let go (cancelled) and that has not ended. late: its making was given up.
const page = () => ({ st: 'making', kept: true, ctx: false, waiters: 0, run: 0, left: 0, late: false });
export const initial = () => ({ pages: [], calls: 0, down: false });
const clone = (s) => ({ pages: s.pages.map((p) => ({ ...p })), calls: s.calls, down: s.down });

/** The events that only a clock sends: with nothing else happening, these alone must bring everything to rest (L1). */
export const TIMERS = ['make-timeout', 'bound', 'bound-left', 'idle'];
const PER_PAGE = ['ctx-made', 'made', 'make-timeout', 'cancel-wait', 'job-end', 'cancel-job', 'left-end', 'bound', 'bound-left', 'idle', 'crash'];
export function events(s) {
  const out = [{ type: 'call' }, { type: 'shutdown' }];
  s.pages.forEach((_, p) => { for (const type of PER_PAGE) out.push({ type, page: p }); });
  return out;
}

/** The next state, or null when the event is not enabled. `bug` names one deliberate defect (BUGS). */
export function step(s0, ev, bug) {
  const s = clone(s0); const P = ev.page === undefined ? undefined : s.pages[ev.page];
  const close = (p) => { p.st = 'closed'; p.kept = false; p.ctx = false; p.left = 0; }; // closing ends what was left in it
  const rest = (p) => { if (!p.run && !p.waiters && p.st === 'dead') close(p); }; // a dead page nothing uses is closed
  const retire = (p) => { p.st = 'dead'; if (bug !== 'dead-page-reused') p.kept = false; rest(p); };
  switch (ev.type) {
    case 'call': {
      if (s.down || s.calls >= BOUNDS.calls) return null;
      let k = s.pages.find((p) => p.kept && (p.st === 'making' || p.st === 'ready' || (bug === 'dead-page-reused' && p.st === 'dead')));
      if (!k) { if (s.pages.length >= BOUNDS.pages) return null; k = page(); s.pages.push(k); }
      s.calls++;
      if (k.st === 'making') k.waiters++; else k.run++;
      break;
    }
    case 'ctx-made':
      if (P.st !== 'making' || P.ctx || (P.late && P.ctxSeen)) return null;
      if (P.late) { P.ctxSeen = true; if (bug === 'late-context-not-closed') P.ctx = true; break; } // made late: closed at once, never kept
      P.ctx = true; break;
    case 'made':
      if (P.st !== 'making' || !P.ctx || P.late) return null;
      P.st = 'ready'; P.run += P.waiters; P.waiters = 0; break;
    case 'make-timeout':
      // the making is given up: its callers are let go with an error, what was made of it is closed, it is not kept
      if (P.st !== 'making' || P.late || bug === 'no-make-timeout') return null;
      P.late = true; P.waiters = 0; P.kept = bug === 'late-page-kept'; P.ctx = false; break;
    case 'cancel-wait': if (P.st !== 'making' || !P.waiters) return null; P.waiters--; break;
    case 'job-end': if (!P.run || P.st === 'closed') return null; P.run--; rest(P); break;
    case 'cancel-job':
      // the caller is let go; its work goes on in the page, counted, and one too many retires the page
      if (!P.run || P.st === 'closed') return null;
      P.run--; P.left++;
      if (P.left > BOUNDS.leftMax && bug !== 'left-unbounded') retire(P); else rest(P);
      break;
    case 'left-end': if (!P.left) return null; P.left--; break;
    case 'bound': if (!P.run || P.st === 'closed') return null; P.run--; retire(P); break; // work that did not end: its caller is let go, the page not trusted again
    case 'bound-left': if (!P.left || P.st === 'closed' || bug === 'left-unbounded') return null; retire(P); break; // work left behind that did not end
    case 'idle': if (P.st !== 'ready' || P.run || P.waiters || !P.kept) return null; close(P); break;
    case 'crash': if (P.st !== 'ready') return null; retire(P); break;
    case 'shutdown': if (s.down) return null; s.down = true; for (const p of s.pages) { p.waiters = 0; p.run = 0; p.late = p.st === 'making' ? true : p.late; if (p.st !== 'making') close(p); else { p.kept = false; p.ctx = false; } } break;
    default: return null;
  }
  return s;
}

/** The deliberate defects the self-test injects, each with the invariant expected to catch it. */
export const BUGS = {
  'no-make-timeout': ['L1'],          // 1.4.3: a page that is never made held its callers for ever
  'left-unbounded': ['I2'],           // 1.4.3: work a cancelled call left was not bounded while the page stayed in use
  'late-page-kept': ['I4'],
  'dead-page-reused': ['I3'],
  'late-context-not-closed': ['L1'],
};

/** The invariants of one state: '' when they hold. L1 is walked with the clocks of the model under test (`stepFn`). */
export function checkState(s, stepFn = step) {
  if (s.pages.filter((p) => p.kept).length > 1) return 'I4 two pages are kept at once';
  for (const [i, p] of s.pages.entries()) {
    if (p.kept && p.late) return `I4 page ${i}: a page whose making was given up is kept`;
    if (p.kept && p.st === 'ready' && p.left > BOUNDS.leftMax) return `I2 page ${i}: ${p.left} pieces of work left behind in a page that still takes work (at most ${BOUNDS.leftMax})`;
    if (p.st === 'closed' && (p.run || p.left || p.ctx)) return `I5 page ${i}: closed with work or a context left`;
  }
  // L1: with nothing else happening, the clocks alone bring everything to rest: no caller waits, no work is left
  // running, no context is left open (a late context is closed as it appears, so one that has not appeared is none).
  let t = s;
  for (let n = 0; n < 64; n++) {
    let moved = false;
    for (const ev of events(t)) { if (!TIMERS.includes(ev.type)) continue; const next = stepFn(t, ev); if (next) { t = next; moved = true; break; } }
    if (!moved) break;
  }
  for (const [i, p] of t.pages.entries()) {
    if (p.waiters) return `L1 page ${i}: ${p.waiters} caller(s) still wait for a page that is never made, with every clock run out`;
    if (p.run || p.left) return `L1 page ${i}: work still runs with every clock run out`;
    if (p.ctx) return `L1 page ${i}: a context is left open with every clock run out`;
  }
  return '';
}
/** The invariants of one transition: '' when they hold. */
export function checkStep(pre, ev, post) {
  if (ev.type === 'call') {
    const i = post.pages.findIndex((p, j) => (p.run + p.waiters) > ((pre.pages[j]?.run ?? 0) + (pre.pages[j]?.waiters ?? 0)));
    const p = pre.pages[i];
    if (p && (p.st === 'dead' || p.st === 'closed' || p.late)) return `I3 page ${i}: new work was given to a page that takes none (${p.late ? 'given up' : p.st})`;
  }
  return '';
}

export function explore(bug, { maxStates = 2_000_000 } = {}) {
  const t0 = performance.now(); const key = (s) => JSON.stringify(s);
  const stepB = (s, ev) => step(s, ev, bug);
  const first = initial(); const seen = new Map([[key(first), null]]); let frontier = [first]; let transitions = 0; let depth = 0;
  const trace = (k) => { const out = []; for (let e = seen.get(k); e; e = seen.get(e.from)) out.unshift(e.label); return out; };
  const stateBad = (s) => checkState(s, stepB);
  { const bad = stateBad(first); if (bad) return { ok: false, violation: bad, trace: [], states: 1, transitions, depth, ms: 0 }; }
  while (frontier.length) {
    const next = []; depth++;
    for (const s of frontier) {
      const ks = key(s);
      for (const ev of events(s)) {
        const post = stepB(s, ev); if (!post) continue;
        transitions++;
        const label = `${ev.type}${ev.page === undefined ? '' : `(page ${ev.page})`}`;
        const bad = checkStep(s, ev, post); const kp = key(post);
        if (bad) return { ok: false, violation: bad, trace: [...trace(ks), label], states: seen.size, transitions, depth, ms: Math.round(performance.now() - t0) };
        if (seen.has(kp)) continue;
        seen.set(kp, { from: ks, label });
        const sb = stateBad(post);
        if (sb) return { ok: false, violation: sb, trace: trace(kp), states: seen.size, transitions, depth, ms: Math.round(performance.now() - t0) };
        if (seen.size > maxStates) throw new Error('more states than the bound');
        next.push(post);
      }
    }
    frontier = next;
  }
  return { ok: true, states: seen.size, transitions, depth: depth - 1, ms: Math.round(performance.now() - t0) };
}
export function selfTest() {
  return Object.entries(BUGS).map(([bug, expected]) => {
    const r = explore(bug);
    const id = r.ok ? '' : r.violation.split(' ')[0];
    return { bug, expected, found: !r.ok && expected.includes(id), id, violation: r.violation, trace: r.trace, states: r.states };
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.includes('--self-test')) {
    let bad = 0;
    for (const r of selfTest()) { if (!r.found) bad++; console.log(`${r.found ? 'found' : 'MISSED'} ${r.bug} (expected ${r.expected.join('/')})${r.id ? ` by ${r.id}` : ''} after ${r.states} states: ${(r.trace ?? []).join(' → ')}\n      ${r.violation ?? 'no violation'}`); }
    process.exit(bad ? 1 : 0);
  }
  const r = explore();
  console.log(r.ok ? `image page (bounds ${JSON.stringify(BOUNDS)}): all invariants hold\n  ${r.states} states, ${r.transitions} transitions, depth ${r.depth}, ${r.ms} ms` : `VIOLATION ${r.violation}\n  ${r.trace.join(' → ')}`);
  process.exit(r.ok ? 0 : 1);
}
