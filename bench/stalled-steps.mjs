// The step runner itself on a page that stops answering (N144-02, R81 and R82), driven without the MCP call around it,
// so that what the step does is measured apart from what the call does after it (stalled-input.mjs measures the call).
// A real browser and a fixture server: a handler of the page holds its main thread on a synchronous request the server
// keeps open until the test lets it go. runStep from the build runs with a session that holds only the page.
//   U1-U4  a key press without a target, a wheel turn without a target, a swipe by mouse and by touch: the step returns
//          within its wait and says its input may have reached the page; the next input step on that page, while the
//          page still holds, sends nothing and says so; once the page is let go it gets the held input exactly once (a
//          button or finger that went down is let go once) and the next step acts again
//   U5     the call cancelled while a key press is unanswered: the step returns at once, saying it may have reached the page
//   U6/U7  the page, or the whole browser, closed while the page holds a key press: said as a window that closed
//   U8     a second page (another context, as another lane has) is acted on at full speed while the first one holds
//   F      the reading of the driver's log (refusedBeforeInput, taken from the build as it is): an absent log, a log in
//          other words than this reading knows, a multiline log with colours and CRLF, and the positive refusals
//   R82    no unhandled rejection from any late answer or late failure, over the whole file
// Run: npm run build && node bench/stalled-steps.mjs
import http from 'node:http';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright';
import { suite, DIST } from './lib.mjs';

const { check, done } = suite('stalled-steps');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const WAIT = 1500; // the step's wait
const UPPER = WAIT + 700; // the wait, and the step's own work around its input
const unhandled = [];
process.on('unhandledRejection', (e) => { unhandled.push(String(e?.message ?? e).split('\n')[0]); });

// ---------------------------------------------------------------- F: the log reading, from the build under test
{
  const src = readFileSync(path.join(path.dirname(DIST), 'runner.js'), 'utf8');
  const take = (head) => {
    const i = src.indexOf(head);
    if (i < 0) return undefined;
    let depth = 0;
    for (let k = src.indexOf('{', i); k < src.length; k++) { if (src[k] === '{') depth++; else if (src[k] === '}' && --depth === 0) return src.slice(i, k + 1); }
    return undefined;
  };
  const fn = take('function refusedBeforeInput(full)');
  if (!fn) check('F: the build has the log reading refusedBeforeInput', false, 'not found');
  else {
    const refused = new Function(`${fn}; return refusedBeforeInput;`)();
    const L = (...l) => ['Timeout 2000ms exceeded.', 'Call log:', ...l.map((x) => `  ${x}`)].join('\n');
    const cases = [
      // [name, log, the reading that is right]
      ['an absent log (a raw input whose wait ran out)', 'Timeout 2000ms exceeded.', false],
      ['a fill that was delivered', L('- waiting for getByLabel(\'Name\')', '- locator resolved to <input id="n"/>', '- fill("Ana")', '- attempting fill action', '  - waiting for element to be visible, enabled and editable'), false],
      ['the same fill in other words (no "locator resolved to", no attempt line)', L('- waiting for getByLabel(\'Name\')', '- found <input id="n"/>', '- fill("Ana")', '  - waiting for element to be visible, enabled and editable'), false],
      ['a key press in other words (no "elementHandle.")', L('- waiting for getByLabel(\'Name\')', '- pressing "Enter" on <input id="n"/>'), false],
      ['an element that was never found (only waited for)', L('- waiting for getByRole(\'button\', { name: \'Send\' })'), true],
      ['a click refused as covered, with colours and CRLF', L('- waiting for getByRole(\'button\')', '- locator resolved to <button>Send</button>', '- attempting click action', '\u001b[2m  - waiting for element to be visible, enabled and stable\u001b[22m', '  - element is visible, enabled and stable', '  - scrolling into view if needed', '  - done scrolling', '  - <div id="cover"></div> intercepts pointer events').replace(/\n/g, '\r\n'), true],
      ['a click whose events left (performing), then its time ran out', L('- waiting for getByRole(\'button\')', '- locator resolved to <button>Send</button>', '- attempting click action', '  - waiting for element to be visible, enabled and stable', '  - element is visible, enabled and stable', '  - scrolling into view if needed', '  - done scrolling', '  - performing click action'), false],
      ["FastQA's own log of a moving control, refused as covered", 'Timeout 2000ms exceeded.\nCall log:\n  - <div id="cover"></div> intercepts pointer events', true],
      ["FastQA's own log of a moving control, refused as disabled", 'Timeout 2000ms exceeded.\nCall log:\n  - element is not enabled', true],
    ];
    for (const [name, log, want] of cases) check(`F: ${name}: ${want ? 'read as nothing sent' : 'not read as nothing sent'}`, refused(log) === want, `got ${refused(log)}\n${log}`);
  }
}

// ---------------------------------------------------------------- the fixture
const PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Held</title>
<style>body{margin:16px;font:14px system-ui} #pad{width:300px;height:160px;background:#dde;touch-action:none;user-select:none}</style></head><body>
<label>Name <input id="name"></label><div id="pad">Pad</div><div style="height:3000px"></div>
<script>
const Q = new URLSearchParams(location.search); const CASE = Q.get('case'); const HOLD = Q.get('hold');
const sx = (u) => { const x = new XMLHttpRequest(); x.open('POST', u, false); try { x.send(); } catch (e) {} };
const rc = (ev) => sx('/api/r?case=' + CASE + '&ev=' + encodeURIComponent(ev));
let held = false;
const on = (el, name, ev) => el.addEventListener(ev, (e) => {
  rc(name + ':' + ev + (ev === 'keydown' ? ':' + e.key : '') + (ev === 'mousemove' && e.buttons ? ':pressed' : ''));
  if (ev === HOLD && !held) { held = true; sx('/api/hold?case=' + CASE); rc('after:' + ev); }
}, { passive: false });
for (const ev of ['keydown', 'wheel']) on(document, 'doc', ev);
for (const ev of ['mousedown', 'mousemove', 'mouseup', 'touchstart', 'touchmove', 'touchend', 'touchcancel']) on(document.getElementById('pad'), 'pad', ev);
</script></body></html>`;
const ledger = new Map(); const gates = new Map();
const seen = (c) => { let l = ledger.get(c); if (!l) ledger.set(c, (l = {})); return l; };
const gate = (c) => { let g = gates.get(c); if (!g) { g = { pending: [], opened: false }; g.arrived = new Promise((r) => { g.arrive = r; }); gates.set(c, g); } return g; };
const release = (c) => { const g = gate(c); g.opened = true; for (const r of g.pending.splice(0)) { try { r.writeHead(200); r.end('ok'); } catch { /* gone */ } } };
const srv = http.createServer((q, r) => {
  const u = new URL(q.url, 'http://x'); const c = u.searchParams.get('case');
  q.resume();
  q.on('end', () => {
    if (u.pathname === '/api/r') { const l = seen(c); const e = u.searchParams.get('ev'); l[e] = (l[e] ?? 0) + 1; r.writeHead(204); return r.end(); }
    if (u.pathname === '/api/hold') { const g = gate(c); if (g.opened) { r.writeHead(200); return r.end('ok'); } g.pending.push(r); g.arrive(); return; }
    r.writeHead(200, { 'content-type': 'text/html' }); r.end(PAGE);
  });
});
srv.listen(0, '127.0.0.1');
await new Promise((r) => srv.once('listening', r));
srv.keepAliveTimeout = 60000;
const base = `http://127.0.0.1:${srv.address().port}`;

const { runStep } = await import(pathToFileURL(path.join(path.dirname(DIST), 'runner.js')).href);
const MAY = /may have (reached|run|moved)/;
/** A session that holds only what these steps read: its page, a lookup by CSS, and a signal. */
const sessionOf = (page, signal) => ({
  page, signal, rawNow: () => false,
  resolve: async (target) => ({ loc: page.locator(target), record: target, code: `page.locator(${JSON.stringify(target)})` }),
});
/** One step, ended by a watchdog so that a pinned step ends the test and not the run. */
const step = async (session, s) => {
  const t0 = Date.now();
  const r = await Promise.race([runStep(session, s), sleep(10000).then(() => ({ ok: undefined, line: 'PINNED (no result in 10s)' }))]);
  return { ...r, ms: Date.now() - t0 };
};
let seq = 0;
const browser = await chromium.launch();

async function held(name, { hold, steps, next, once, up, touch, pressedMoves }) {
  const cid = `${name}.${++seq}`;
  const ctx = await browser.newContext(touch ? { hasTouch: true, isMobile: true, viewport: { width: 390, height: 700 } } : {});
  const page = await ctx.newPage();
  // a touch swipe sends its touches through a session of its own: when that session is let go is watched here
  const off = { n: 0, whileHeld: 0 };
  const newSession = ctx.newCDPSession.bind(ctx);
  ctx.newCDPSession = async (...a) => { const c = await newSession(...a); const detach = c.detach.bind(c); c.detach = () => { off.n++; if (!gate(cid).opened) off.whileHeld++; return detach(); }; return c; };
  try {
    await page.goto(`${base}/?case=${cid}&hold=${hold}`);
    if (steps.focus) await page.focus('#name');
    const session = sessionOf(page);
    const a = await step(session, steps.step);
    check(`${name}: R81: the step returns within ${UPPER}ms while the page holds (${a.ms}ms)`, a.ok !== undefined && a.ms <= UPPER, a.line);
    check(`${name}: R81: …fails, saying its input may have reached the page`, a.ok === false && MAY.test(a.line) && !/nothing was sent/.test(a.line), a.line);
    check(`${name}: control: the page was holding (its handler ran and was not let go)`, gate(cid).pending.length > 0 && !gate(cid).opened, JSON.stringify(seen(cid)));
    const b = await step(session, next);
    check(`${name}: R82: the next input step on the holding page returns within ${UPPER}ms (${b.ms}ms)`, b.ok !== undefined && b.ms <= UPPER, b.line);
    check(`${name}: R82: …and sends nothing, saying so`, b.ok === false && /nothing was sent/.test(b.line) && !MAY.test(b.line), b.line);
    const before = { ...seen(cid) };
    release(cid);
    for (const end = Date.now() + 5000; !seen(cid)[`after:${hold}`] && Date.now() < end;) await sleep(30);
    // the rest of a gesture reaches the page after the input that was held: moves are given to a page with its next
    // frame, and the release after them. A busy machine draws that frame late (the browser waits up to five seconds for
    // it), so the release is waited for, not assumed within a fixed time; then a moment more, for anything sent twice
    if (up) for (const end = Date.now() + 8000; !seen(cid)[up] && Date.now() < end;) await sleep(30);
    await sleep(500);
    const got = { ...seen(cid) };
    check(`${name}: the held input reached the page once, when it was let go (${once} = ${got[once] ?? 0})`, got[once] === 1, JSON.stringify(got));
    if (up) check(`${name}: the button or finger that went down was let go once (${up} = ${got[up] ?? 0})`, got[up] === 1, JSON.stringify(got));
    // Seen on Linux: touches a page had not got yet were lost with the session that sent them, when it was let go while
    // the page still held; the page then had a finger down and never a lift. The session stays until they were answered.
    if (touch) check(`${name}: the session the touches went through was let go once, and only after the page answered them (let go ${off.n} times, ${off.whileHeld} while the page held)`, off.n === 1 && off.whileHeld === 0, JSON.stringify(off));
    if (pressedMoves !== undefined) check(`${name}: no move was sent after the step's wait ran out (moves with the button down: ${got['pad:mousemove:pressed'] ?? 0})`, (got['pad:mousemove:pressed'] ?? 0) <= pressedMoves, JSON.stringify(got));
    check(`${name}: R82: the refused step sent nothing, also later (no Tab, no second wheel)`, !got['doc:keydown:Tab'] && (hold !== 'wheel' || got['doc:wheel'] === 1), `${JSON.stringify(before)} -> ${JSON.stringify(got)}`);
    const c = await step(session, { do: 'press', value: 'End' });
    check(`${name}: once the page answered, the next input step acts and passes (${c.ms}ms)`, c.ok === true && c.ms < 1000, c.line);
    console.log(`CASE ${name.padEnd(12)} step ${a.ms}ms: ${a.line}\n     next while held ${b.ms}ms: ${b.line}\n     received ${JSON.stringify(got)}`);
  } finally { release(cid); await ctx.close().catch(() => {}); }
}

await held('U1 press', { hold: 'keydown', steps: { focus: true, step: { do: 'press', value: 'Enter', timeout: WAIT } }, next: { do: 'press', value: 'Tab', timeout: 800 }, once: 'doc:keydown:Enter' });
await held('U2 scroll', { hold: 'wheel', steps: { step: { do: 'scroll', value: 'down 100', timeout: WAIT } }, next: { do: 'scroll', value: 'down 100', timeout: 800 }, once: 'doc:wheel' });
await held('U3 swipe', { hold: 'mousedown', steps: { step: { do: 'swipe', target: '#pad', value: 'right 100', timeout: WAIT } }, next: { do: 'press', value: 'Tab', timeout: 800 }, once: 'pad:mousedown', up: 'pad:mouseup', pressedMoves: 0 });
await held('U4 touch', { hold: 'touchstart', touch: true, steps: { step: { do: 'swipe', target: '#pad', value: 'right 100', timeout: WAIT } }, next: { do: 'press', value: 'Tab', timeout: 800 }, once: 'pad:touchstart', up: 'pad:touchend' });

// U5: cancelled while the key press is unanswered
{
  const cid = `cancel.${++seq}`;
  const ctx = await browser.newContext(); const page = await ctx.newPage();
  try {
    await page.goto(`${base}/?case=${cid}&hold=keydown`); await page.focus('#name');
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 300);
    const a = await step(sessionOf(page, ac.signal), { do: 'press', value: 'Enter', timeout: 5000 });
    check(`U5 cancel: the step returns soon after the cancel (${a.ms}ms, its wait 5000ms)`, a.ok === false && a.ms < 1200, a.line);
    check('U5 cancel: …saying the key press may have reached the page', /cancelled while the key press was being sent/.test(a.line) && MAY.test(a.line), a.line);
    console.log(`CASE U5 cancel     ${a.ms}ms: ${a.line}`);
  } finally { release(cid); await ctx.close().catch(() => {}); }
}
// U6: the page closed, U7: the whole browser closed, while the page holds a key press
for (const what of ['page', 'browser']) {
  const cid = `closed-${what}.${++seq}`;
  const own = what === 'browser' ? await chromium.launch() : browser;
  const ctx = await own.newContext(); const page = await ctx.newPage();
  try {
    await page.goto(`${base}/?case=${cid}&hold=keydown`); await page.focus('#name');
    void gate(cid).arrived.then(() => sleep(200)).then(() => (what === 'page' ? page.close() : own.close()).catch(() => {}));
    const a = await step(sessionOf(page), { do: 'press', value: 'Enter', timeout: 5000 });
    check(`U${what === 'page' ? 6 : 7} ${what} closed: the step returns soon after (${a.ms}ms)`, a.ok === false && a.ms < 2500, a.line);
    check(`U${what === 'page' ? 6 : 7} ${what} closed: …saying the key press may have reached it`, MAY.test(a.line) && !/nothing was sent/.test(a.line), a.line);
    console.log(`CASE U${what === 'page' ? 6 : 7} ${what.padEnd(8)}  ${a.ms}ms: ${a.line}`);
  } finally { release(cid); await ctx.close().catch(() => {}); if (what === 'browser') await own.close().catch(() => {}); }
}
// U8: another page acts at full speed while one holds
{
  const cid = `peer.${++seq}`; const cidB = `peer-b.${seq}`;
  const c1 = await browser.newContext(); const c2 = await browser.newContext();
  const p1 = await c1.newPage(); const p2 = await c2.newPage();
  try {
    await p1.goto(`${base}/?case=${cid}&hold=keydown`); await p1.focus('#name');
    await p2.goto(`${base}/?case=${cidB}`); await p2.focus('#name');
    const pending = step(sessionOf(p1), { do: 'press', value: 'Enter', timeout: WAIT });
    await gate(cid).arrived;
    const b = await step(sessionOf(p2), { do: 'press', value: 'x', timeout: WAIT });
    check(`U8 peer: another page is acted on while the first holds (${b.ms}ms)`, b.ok === true && b.ms < 500 && seen(cidB)['doc:keydown:x'] === 1, b.line);
    const a = await pending;
    check(`U8 peer: …and the holding page's step still returns within its wait (${a.ms}ms)`, a.ok === false && a.ms <= UPPER, a.line);
  } finally { release(cid); await c1.close().catch(() => {}); await c2.close().catch(() => {}); }
}

await sleep(500);
check(`R82: no unhandled rejection from a late answer or failure of the driver (${unhandled.length})`, unhandled.length === 0, unhandled.join('\n'));
await browser.close();
srv.close();
process.exit(done() ? 1 : 0);
