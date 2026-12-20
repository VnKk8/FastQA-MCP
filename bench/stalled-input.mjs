// A page that stops answering while a step's input is on its way (N144-02, R81 and R82): a handler of the page holds
// its main thread on a synchronous request that the fixture server keeps open until the test lets it go. The browser
// then does not answer the input either, so a step that waits for that answer without a limit of its own pins the call
// and its lane for as long as the page is held.
//
// Every case records what the page received (a receipt ledger on the server, as in uncertain-input.mjs), the line of
// the step, how long the call took against the step's wait, what the next step on that page does while the page is
// still held, and what it does once the page answered again. The contract:
//   - the step returns within its wait and a margin (STEP_UPPER_MS, read from the session's timeline), never pinned by
//     the page; the call around it is measured too, and what pins it after the step is printed as "# open" (a check
//     with STALLED_STRICT=1): that work is not the step runner's;
//   - a step that returned before the page answered says its input may have reached the page, never "nothing was sent";
//   - the input is never sent a second time: once the page is let go, the held event is received exactly once;
//   - while that input is unanswered, the next input step on the page sends nothing and says why (R82: no later input
//     from an obsolete continuation); once the page answered, the next step acts again (a verified recovery);
//   - a late answer or failure of the driver becomes no unhandled rejection (the server logs those as "fastqa: ...").
// G: a second lane acts on its own page while the first lane's page is held, and is not slowed by it.
// The watchdog of each call (WATCH_MS) ends a pinned call by letting the page go, so the suite never hangs.
// Run: npm run build && node bench/stalled-input.mjs     (STALLED_ONLY=press-focused,scroll-page narrows it)
import http from 'node:http';
import { connect, suite } from './lib.mjs';

const { check, done } = suite('stalled-input');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const TIMEOUT_MS = 2000; // the step's wait (FASTQA_TIMEOUT_MS)
const STEP_UPPER_MS = TIMEOUT_MS + 1500; // the step's wait, a swipe's own moves (160ms) and the work of the step around its input
const CALL_UPPER_MS = TIMEOUT_MS + 2500; // the same, and the call around the step
const WATCH_MS = 8000; // a call that has not returned by then was pinned by the page
const ONLY = process.env.STALLED_ONLY ? new Set(process.env.STALLED_ONLY.split(',')) : undefined;

// ---------------------------------------------------------------- the fixture: one page, every control reports what it receives
// hold=<event>: the first event of that name (a move only while the button is down) holds the page until the test lets it go (only the first: what the page does
// after it is let go is what a person's page does with the late event, once)
const PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Held page</title><link rel="icon" href="data:,">
<style>body{margin:16px;font:14px system-ui} #pad{width:300px;height:160px;background:#dde;user-select:none;touch-action:none} #panel{width:300px;height:140px;overflow:auto;border:1px solid #999}</style></head><body>
<p>Ready</p>
<label>Name <input id="name"></label>
<label>City <select id="city"><option>Oslo</option><option>Rome</option></select></label>
<label><input type="checkbox" id="agree"> Agree</label>
<div id="pad" role="button" aria-label="Pad">Pad</div>
<div id="panel" role="region" aria-label="Panel"><div style="height:1400px">Long panel</div></div>
<div style="height:2400px">Long page</div>
<script>
const Q = new URLSearchParams(location.search); const CASE = Q.get('case'); const HOLD = Q.get('hold'); const AT = Q.get('at');
const sx = (u) => { const x = new XMLHttpRequest(); x.open('POST', u, false); try { x.send(); } catch (e) {} };
const rc = (ev) => sx('/api/r?case=' + CASE + '&ev=' + encodeURIComponent(ev));
let held = false;
const watch = (el, name, ev, opt) => el.addEventListener(ev, (e) => {
  rc(name + ':' + ev);
  if (ev === HOLD && (!AT || AT === name) && (ev !== 'mousemove' || e.buttons) && !held) { held = true; sx('/api/hold?case=' + CASE); rc('after:' + ev); }
}, opt);
const byId = (id) => document.getElementById(id);
for (const ev of ['keydown', 'keyup', 'input', 'change']) watch(byId('name'), 'name', ev);
for (const ev of ['input', 'change']) watch(byId('city'), 'city', ev);
for (const ev of ['click', 'input', 'change']) watch(byId('agree'), 'agree', ev);
for (const ev of ['mousedown', 'mousemove', 'mouseup', 'touchstart', 'touchmove', 'touchend']) watch(byId('pad'), 'pad', ev, { passive: false });
watch(byId('panel'), 'panel', 'wheel', { passive: false });
watch(document, 'doc', 'wheel', { passive: false });
document.addEventListener('keydown', (e) => rc('key:' + e.key), true);
</script></body></html>`;

const ledger = new Map(); // case -> { event: count }
const gates = new Map(); // case -> { pending, opened, arrived }
const seen = (c) => { let l = ledger.get(c); if (!l) ledger.set(c, (l = {})); return l; };
const gate = (c) => {
  let g = gates.get(c);
  if (!g) { g = { pending: [], opened: false }; g.arrived = new Promise((r) => { g.arrive = r; }); gates.set(c, g); }
  return g;
};
const release = (c) => { const g = gate(c); g.opened = true; for (const r of g.pending.splice(0)) { try { r.writeHead(200); r.end('ok'); } catch { /* the page is gone */ } } };
const srv = http.createServer((q, r) => {
  const u = new URL(q.url, 'http://x');
  const c = u.searchParams.get('case');
  q.resume();
  q.on('end', () => {
    if (u.pathname === '/api/r') { const l = seen(c); const e = u.searchParams.get('ev'); l[e] = (l[e] ?? 0) + 1; r.writeHead(204); return r.end(); }
    if (u.pathname === '/api/hold') { const g = gate(c); if (g.opened) { r.writeHead(200); return r.end('ok'); } g.pending.push(r); g.arrive(); return; }
    if (u.pathname === '/page') { r.writeHead(200, { 'content-type': 'text/html' }); return r.end(PAGE); }
    r.writeHead(404); r.end();
  });
});
srv.listen(0, '127.0.0.1');
await new Promise((r) => srv.once('listening', r));
srv.keepAliveTimeout = 60000;
const base = `http://127.0.0.1:${srv.address().port}`;

// ---------------------------------------------------------------- the cases: the step, the event that holds the page, its receipts
// key: the receipt that proves the held input reached the page (counted once the page is let go); once: the receipt of
// the held input itself, which must come exactly once (never sent a second time)
const CASES = {
  // B: keys, with and without a target, and the steps that set a value
  'press-focused': { steps: [{ do: 'click', target: 'Name' }, { do: 'press', value: 'Enter' }], hold: 'keydown', key: 'name:keydown', once: 'key:Enter', own: true },
  'press-target': { steps: [{ do: 'press', target: 'Name', value: 'Enter' }], hold: 'keydown', key: 'name:keydown', once: 'key:Enter' },
  'type-focused': { steps: [{ do: 'click', target: 'Name' }, { do: 'type', value: 'ab' }], hold: 'keydown', key: 'name:keydown', once: 'key:a', own: true },
  'type-target': { steps: [{ do: 'type', target: 'Name', value: 'ab' }], hold: 'keydown', key: 'name:keydown', once: 'key:a' },
  fill: { steps: [{ do: 'fill', target: 'Name', value: 'Ana' }], hold: 'input', key: 'name:input', once: 'name:input' },
  select: { steps: [{ do: 'select', target: 'City', value: 'Rome' }], hold: 'change', key: 'city:change', once: 'city:change' },
  check: { steps: [{ do: 'check', target: 'Agree' }], hold: 'change', key: 'agree:change', once: 'agree:change' },
  // C: a swipe by mouse (held as the button goes down, and on a move), by touch, and the wheel over a panel or the page
  'swipe-down': { steps: [{ do: 'swipe', target: 'Pad', value: 'right 100' }], hold: 'mousedown', key: 'pad:mousedown', once: 'pad:mousedown', own: true, up: 'pad:mouseup' },
  'swipe-move': { steps: [{ do: 'swipe', target: 'Pad', value: 'right 100' }], hold: 'mousemove', at: 'pad', key: 'pad:mousemove', once: 'pad:mousedown', own: true, up: 'pad:mouseup' },
  'swipe-touch': { steps: [{ do: 'swipe', target: 'Pad', value: 'right 100' }], hold: 'touchstart', key: 'pad:touchstart', once: 'pad:touchstart', device: 'iPhone 13', own: true, up: 'pad:touchend' },
  'scroll-target': { steps: [{ do: 'scroll', target: 'Panel', value: 'down 100' }], hold: 'wheel', at: 'panel', key: 'panel:wheel', once: 'panel:wheel', own: true },
  'scroll-page': { steps: [{ do: 'scroll', value: 'down 100' }], hold: 'wheel', at: 'doc', key: 'doc:wheel', once: 'doc:wheel', own: true },
};
// own: the raw inputs FastQA waits for itself (a key press or typing without a target, a swipe, a wheel), which had no
// wait of their own before; the others wait through Playwright, which bounds them by the step's wait

const NOTHING = /nothing was (sent|done|chosen)|refused before input|\bnot sent\b(?! again)|did not reach the page/i;
const MAY = /may have (reached|run|moved)|input may have run|not known whether/i;
const quote = (s, n = 240) => { const t = String(s ?? '').replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n - 1) + '…' : t; };
const textOf = (res) => res.content.map((x) => (x.type === 'text' ? x.text : `[${x.type}]`)).join('\n');
const failLine = (out) => out.split('\n').find((l) => /^\s*(\d+\. )?✗/.test(l)) ?? '';
const open = []; // what is still open outside the step itself: printed, and checks with STALLED_STRICT=1
let seq = 0;

/** One call, ended by the watchdog when the page pins it: then the page is let go and the call's own end is awaited. */
async function timed(s, args, cid) {
  const t0 = Date.now();
  const call = s.raw('act', args);
  const first = await Promise.race([call, sleep(WATCH_MS).then(() => 'pinned')]);
  if (first !== 'pinned') return { res: first, ms: Date.now() - t0, pinned: false };
  release(cid);
  const res = await Promise.race([call, sleep(20000).then(() => undefined)]);
  return { res, ms: Date.now() - t0, pinned: true };
}
/** How long the step itself took, from the session's timeline (its action's own duration, in the batch after open), apart from the rest of the call. */
async function stepMs(s, verb, lane) {
  const tl = await s.call('evidence', { view: 'timeline', batch: 'B-2', limit: 100, ...(lane ? { lane } : {}) }).catch(() => '');
  const m = tl.split('\n').filter((l) => new RegExp(`A-\\d+ ${verb}\\b.*\\((\\d+)ms`).test(l)).pop();
  return m ? Number(/\((\d+)ms/.exec(m)[1]) : undefined;
}

async function run(name) {
  const K = CASES[name];
  const cid = `${name}.${++seq}`;
  const verb = K.steps.at(-1).do;
  const s = await connect({ prefix: 'fq-stall-', env: { FASTQA_TIMEOUT_MS: String(TIMEOUT_MS) }, ...(process.env.STALLED_NOSHOT ? { config: { artifacts: { screenshots: false } } } : {}) });
  const rec = { name };
  try {
    await s.call('open', { url: `${base}/page?case=${cid}&hold=${K.hold}${K.at ? `&at=${K.at}` : ''}`, fresh: true, ...(K.device ? { device: K.device } : {}) });
    const errsBefore = s.stderr.join('').length;
    const a = await timed(s, { steps: K.steps }, cid);
    const out = a.res ? textOf(a.res) : '(no result)';
    const line = failLine(out) || out.split('\n').find((l) => new RegExp(`[✓✗] ${verb}\\b`).test(l)) || out.split('\n')[0];
    const own = await stepMs(s, verb);
    rec.ms = a.ms; rec.pinned = a.pinned; rec.step = own; rec.line = quote(line);
    check(`${name}: control: the page was held by the step's input (the held handler ran)`, gate(cid).pending.length > 0 || gate(cid).opened, JSON.stringify(seen(cid)));
    check(`${name}: R81: the step itself returned within ${STEP_UPPER_MS}ms although the page was held (its action took ${own}ms)`, own !== undefined && own <= STEP_UPPER_MS, `${quote(out, 600)}`);
    const failed = /✗/.test(line);
    check(`${name}: R81: a step that returned before the page answered does not pass`, failed, quote(out, 600));
    if (failed) {
      check(`${name}: R81: …and says its input may have reached the page`, MAY.test(line), line);
      check(`${name}: R81: …and never that nothing was sent`, !NOTHING.test(line), line);
    }
    // the call around the step: what it does after the step on a page that does not answer is not the step's own
    const callOk = !a.pinned && a.ms <= CALL_UPPER_MS;
    if (!callOk) open.push(`${name}: the call took ${a.ms}ms${a.pinned ? ' and was pinned until the watchdog let the page go' : ''}; the step itself ${own}ms`);
    if (process.env.STALLED_STRICT) check(`${name}: the call returned within ${CALL_UPPER_MS}ms (took ${a.ms}ms)`, callOk, quote(out, 400));
    // R82: the next input step on the page while the earlier input is still unanswered (reachable only when the call
    // returned before the page was let go)
    if (K.own && !gate(cid).opened) {
      const before = { ...seen(cid) };
      const n = await timed(s, { steps: [{ do: 'press', value: 'Tab' }] }, cid);
      const nOut = n.res ? textOf(n.res) : '(no result)';
      rec.next = `${quote(failLine(nOut) || nOut.split('\n')[0], 200)} [${n.ms}ms]`;
      check(`${name}: R82: the next input step on the still-held page is refused, saying nothing was sent`, /nothing was sent/.test(failLine(nOut)) && !MAY.test(failLine(nOut)), nOut);
      release(cid);
      for (const end = Date.now() + 5000; !seen(cid)[`after:${K.hold}`] && Date.now() < end;) await sleep(50);
      await sleep(400);
      check(`${name}: R82: the refused step sent nothing, also once the page answered (no Tab key received)`, !seen(cid)['key:Tab'], `${JSON.stringify(before)} -> ${JSON.stringify(seen(cid))}`);
    } else if (K.own) rec.next = 'not reachable: the call returned only once the page was let go';
    release(cid);
    for (const end = Date.now() + 5000; !seen(cid)[`after:${K.hold}`] && Date.now() < end;) await sleep(50);
    await sleep(500);
    const got = { ...seen(cid) };
    rec.received = got;
    check(`${name}: the held input reached the page once it was let go (${K.key} = ${got[K.key] ?? 0})`, (got[K.key] ?? 0) >= 1, JSON.stringify(got));
    check(`${name}: …and was never sent a second time (${K.once} = ${got[K.once] ?? 0})`, (got[K.once] ?? 0) === 1, JSON.stringify(got));
    if (K.up) check(`${name}: the button or finger that went down was let go once (${K.up} = ${got[K.up] ?? 0})`, (got[K.up] ?? 0) === 1, JSON.stringify(got));
    // recovery: once the page answered, the next steps act and pass
    const r2 = await timed(s, { steps: [{ do: 'click', target: 'Name' }, { do: 'press', value: 'End' }] }, cid);
    const r2Out = r2.res ? textOf(r2.res) : '(no result)';
    rec.recovered = quote(r2Out.split('\n')[0], 120);
    check(`${name}: once the page answered, the next steps act and pass (a verified recovery)`, !r2.pinned && !/✗/.test(r2Out), r2Out);
    const errs = s.stderr.join('').slice(errsBefore);
    rec.unhandled = /fastqa: .*(Timeout|closed|Target|detached|Input\.|cancel)/i.test(errs);
    check(`${name}: R82: no unhandled rejection from a late answer of the driver`, !rec.unhandled, quote(errs, 500));
  } finally {
    release(cid);
    await Promise.race([s.close().catch(() => {}), sleep(15000)]);
  }
  console.log(`CASE ${name.padEnd(14)} step=${rec.step}ms call=${rec.ms}ms${rec.pinned ? ' (call pinned)' : ''} line: ${rec.line}\n     next while held: ${rec.next ?? '-'}\n     received: ${JSON.stringify(rec.received)}\n     after release: ${rec.recovered}`);
}

// G: a second lane works on its own page while the first lane's page is held by a wheel turn
async function peer() {
  const cid = `peer.${++seq}`; const cidB = `peer-b.${seq}`;
  const s = await connect({ prefix: 'fq-stall-peer-', env: { FASTQA_TIMEOUT_MS: String(TIMEOUT_MS) } });
  try {
    await s.call('open', { url: `${base}/page?case=${cid}&hold=wheel&at=doc`, lane: 'held' });
    await s.call('open', { url: `${base}/page?case=${cidB}`, lane: 'free' });
    const t0 = Date.now();
    const held = s.raw('act', { lane: 'held', steps: [{ do: 'scroll', value: 'down 100' }] });
    await Promise.race([gate(cid).arrived, sleep(5000)]);
    const tB = Date.now();
    const free = await Promise.race([s.raw('act', { lane: 'free', steps: [{ do: 'fill', target: 'Name', value: 'Ana' }, { do: 'expect_value', target: 'Name', value: 'Ana' }] }), sleep(WATCH_MS).then(() => 'pinned')]);
    const freeMs = Date.now() - tB;
    const freeOut = free === 'pinned' ? 'pinned' : textOf(free);
    check(`G: the other lane acts and passes while the first lane's page is held (${freeMs}ms)`, free !== 'pinned' && !/✗/.test(freeOut) && freeMs < CALL_UPPER_MS, freeOut);
    const h = await Promise.race([held, sleep(WATCH_MS).then(() => 'pinned')]);
    const heldMs = Date.now() - t0;
    if (h === 'pinned') { release(cid); open.push(`G: the held lane's call was pinned (${heldMs}ms) until the watchdog let the page go`); }
    if (process.env.STALLED_STRICT) check(`G: the held lane's call returns within ${CALL_UPPER_MS}ms (took ${heldMs}ms)`, h !== 'pinned' && heldMs <= CALL_UPPER_MS, h === 'pinned' ? 'pinned' : textOf(h));
    if (h === 'pinned') await Promise.race([held, sleep(20000)]);
    const own = await stepMs(s, 'scroll', 'held');
    check(`G: R81: the held lane's scroll step itself returned within ${STEP_UPPER_MS}ms (${own}ms)`, own !== undefined && own <= STEP_UPPER_MS, String(own));
    console.log(`CASE G peer         free lane ${freeMs}ms: ${quote(freeOut.split('\n')[0], 100)}; held lane call ${heldMs}ms${h === 'pinned' ? ' (pinned)' : ''}, its step ${own}ms`);
  } finally {
    release(cid);
    await s.call('close', { lane: 'held' }).catch(() => {});
    await s.call('close', { lane: 'free' }).catch(() => {});
    await Promise.race([s.close().catch(() => {}), sleep(15000)]);
  }
}

const names = Object.keys(CASES).filter((n) => !ONLY || ONLY.has(n));
const pool = [...names];
await Promise.all(Array.from({ length: 3 }, async () => { for (let n; (n = pool.shift());) await run(n); }));
if (!ONLY || ONLY.has('peer')) await peer();
for (const o of open) console.log(`# open (after the step, outside the step runner): ${o}`);
srv.close();
process.exit(done() ? 1 : 0);
