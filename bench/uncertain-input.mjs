// Uncertain input across every kind of step that changes a page (N143-05, R71): what a failed step says about whether the
// page received it, against what the page actually received.
//
// The fixture server keeps a receipt ledger. A page reports every DOM event of the control under test by a synchronous
// request (the server has it before the page goes on), so the ledger is the ground truth of what reached the page, and
// the result text of the step is compared with it, never with what the code prints:
//   received >= 1 and the text says nothing was sent / refused / not done ...... FALSE "NOTHING SENT" (explicit)
//   received >= 1 and the step fails without saying the input may have run ...... FALSE (silent: reads as a plain failure)
//   received >= 1 and the text says the input may have reached the page ......... TRUTHFUL
//   received == 0 and the text says it may have run ............................ OVER-CAUTIOUS (conservative: passes, noted)
//   received == 0 and the step fails without claiming it ran .................... TRUTHFUL
//   a resume that sends a delivered mutation a second time ...................... FALSE
// Failure moments (barriers are requests the server holds, never sleeps):
//   a   the handler holds the page (a synchronous request the server keeps open) past the step's time, after the input
//       was dispatched; for a form submit the server keeps the answer to the POST open instead
//   b   a popup window closes itself inside the handler while the step is in flight
//   c   the popup is closed from outside (a second connection to the browser) while the handler is held
//   c2  the page the session acts on (not a popup) is closed from outside while the handler is held
//   c3  the whole browser is closed from outside while the handler is held (own browser, a few kinds)
//   d   the control never becomes actionable (disabled, or covered by another element): nothing is dispatched
// Kinds named v-* are aimed by a point of a screenshot frame (the visual path), kept as controls: it has its own wording.
// Known limit (decided, printed as "# limit:", not a failing check): a scroll by name turns the wheel over the middle of
// its element without asking what lies on top there, so a panel under a cover passes with nothing received.
// Cells are independent (each has its own server, case id and ledger entry), so a few run at once (UNCERTAIN_JOBS, 4),
// each worker with its own outside browser for the moments that close a window or page from outside.
// Run: npm run build && node bench/uncertain-input.mjs     (UNCERTAIN_ONLY=click:a,fill:d narrows it while building;
// UNCERTAIN_MATRIX=<file> writes the matrix of this run as JSON; UNCERTAIN_HOLD_MS=<ms> holds the page longer than a step waits)
import http from 'node:http';
import net from 'node:net';
import { writeFileSync } from 'node:fs';
import { chromium } from 'playwright';
import { connect, suite } from './lib.mjs';
import { frameOf } from './visual-pages.mjs';

const { check, done } = suite('uncertain-input');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const T_START = Date.now();
const TIMEOUT_MS = Number(process.env.UNCERTAIN_TIMEOUT_MS || 2000); // the step's wait (FASTQA_TIMEOUT_MS)
const JOBS = Math.max(1, Number(process.env.UNCERTAIN_JOBS || 4));
// the held answer is released this long after the handler arrived: the step's time is over by then
const HOLD_MS = Number(process.env.UNCERTAIN_HOLD_MS || TIMEOUT_MS + 1200);
const CELL_MAX_MS = 60000 + HOLD_MS; // a result that has not come by then is a hung call, said so
const ONLY = process.env.UNCERTAIN_ONLY ? new Set(process.env.UNCERTAIN_ONLY.split(',')) : undefined;

// ---------------------------------------------------------------- the fixture: pages that report what they receive
const html = (body) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Ledger page</title><link rel="icon" href="data:,"><style>body{margin:16px;font:14px system-ui}</style></head><body><script>
const Q = new URLSearchParams(location.search); const CASE = Q.get('case'); const MODE = Q.get('mode'); const HM = Q.get('hm');
const sx = (m, u) => { const x = new XMLHttpRequest(); x.open(m, u, false); try { x.send(); } catch (e) {} };
const rc = (ev) => sx('POST', '/api/r?case=' + CASE + '&ev=' + encodeURIComponent(ev));
// what the page does with the event it received: nothing, hold the page on a request the server answers when told, or close itself
const stop = (ev) => { if (MODE === 'hold' && HM !== 'server') sx('GET', '/api/hold?case=' + CASE + '&ev=' + ev); else if (MODE === 'self') window.close(); };
const watch = (el, ev, block) => el.addEventListener(ev, () => { rc(ev); if (block) { stop(ev); rc('after-' + ev); } });
</script>${body}</body></html>`;
const off = (u) => u.searchParams.get('off');
const dis = (u) => (off(u) === 'disabled' ? ' disabled' : '');
// an element over the whole page that takes the pointer: Playwright waits for it to go away, and the target gets nothing
const cover = (u) => (off(u) === 'covered'
  ? '<div id="cover" style="position:fixed;left:0;top:0;right:0;bottom:0;z-index:5;background:rgba(0,0,0,0.01)"></div><script>for (const ev of ["mousedown", "mouseup", "click", "dblclick", "contextmenu"]) document.getElementById("cover").addEventListener(ev, () => rc("cover:" + ev));</script>'
  : '');
const control = (u, tag, js) => `<p>Ready</p>${tag}${cover(u)}<script>const t = document.getElementById('t'); ${js}</script>`;
const formAt = (u) => `/api/form?case=${u.searchParams.get('case')}&mode=${u.searchParams.get('mode')}`;
// a button and a drop zone at fixed places (a point of a frame aims at them): every event is counted, one is held
const SPOT = { t: 'position:absolute;left:300px;top:100px;width:200px;height:60px', z: 'position:absolute;left:300px;top:300px;width:200px;height:60px;background:#eef' };
const spot = (u, block, zone) => control(u, `<button type="button" id="t" style="${SPOT.t}"${dis(u)}>Send</button><div id="z" style="${SPOT.z}">Zone</div>`,
  `for (const ev of ['mousedown', 'mouseup', 'click', 'dblclick', 'contextmenu', 'mouseenter', 'wheel']) watch(t, ev, ${zone ? 'false' : `ev === '${block}'`}); ${zone ? `watch(document.getElementById('z'), 'mouseup', true);` : ''}`);
const PAGES = {
  click: (u) => control(u, `<button type="button" id="t"${dis(u)}>Send</button>`, "watch(t, 'mousedown'); watch(t, 'mouseup'); watch(t, 'click', true);"),
  dblclick: (u) => control(u, `<button type="button" id="t"${dis(u)}>Send</button>`, "watch(t, 'mousedown'); watch(t, 'click'); watch(t, 'dblclick', true);"),
  rightclick: (u) => control(u, `<button type="button" id="t"${dis(u)}>Send</button>`, "watch(t, 'mousedown'); watch(t, 'mouseup'); watch(t, 'contextmenu', true);"),
  hover: (u) => control(u, '<button type="button" id="t">Send</button>', "watch(t, 'mouseover'); watch(t, 'mouseenter', true);"),
  check: (u) => control(u, `<label><input type="checkbox" id="t"${dis(u)}> Agree</label>`, "watch(t, 'click'); watch(t, 'input'); watch(t, 'change', true);"),
  uncheck: (u) => control(u, `<label><input type="checkbox" id="t" checked${dis(u)}> Agree</label>`, "watch(t, 'click'); watch(t, 'input'); watch(t, 'change', true);"),
  fill: (u) => control(u, `<label>Name <input id="t"${dis(u)}></label>`, "watch(t, 'keydown'); watch(t, 'input', true);"),
  type: (u) => control(u, `<label>Name <input id="t"${dis(u)}></label>`, "watch(t, 'keydown', true); watch(t, 'input');"),
  press: (u) => control(u, `<label>Name <input id="t"${dis(u)}></label>`, "watch(t, 'keydown', true);"),
  'press-focused': (u) => control(u, `<label>Name <input id="t"${dis(u)}></label>`, "watch(t, 'keydown', true);"),
  // a form with one field: Enter in it submits (the page's submit event, then the POST to the server, which may hold the answer)
  'press-submit': (u) => control(u, `<form method="post" action="${formAt(u)}"><label>Name <input id="t" name="n"${dis(u)}></label></form>`, "watch(t, 'keydown'); watch(t.form, 'submit', true);"),
  'click-submit': (u) => control(u, `<form method="post" action="${formAt(u)}"><label>Name <input name="n"></label><button type="submit" id="t"${dis(u)}>Go</button></form>`, "watch(t, 'click'); watch(t.form, 'submit', true);"),
  select: (u) => control(u, `<label>City <select id="t"${dis(u)}><option>Oslo</option><option>Rome</option></select></label>`, "watch(t, 'input'); watch(t, 'change', true);"),
  upload: (u) => control(u, `<label>Photo <input type="file" id="t"${dis(u)}></label>`, "watch(t, 'input'); watch(t, 'change', true);"),
  // a drag by name: the swipe step puts the mouse down on the element, moves it and lets go (no touch screen here)
  swipe: (u) => control(u, '<div id="t" role="button" aria-label="Pad" style="width:300px;height:200px;background:#dde;user-select:none">Pad</div>', "watch(t, 'mousedown'); watch(t, 'mouseup', true);"),
  scroll: (u) => control(u, '<div id="t" role="region" aria-label="Panel" style="width:300px;height:150px;overflow:auto"><div style="height:1200px">Long</div></div>', "watch(t, 'wheel', true);"),
  'v-click': (u) => spot(u, 'click'),
  'v-dblclick': (u) => spot(u, 'dblclick'),
  'v-rightclick': (u) => spot(u, 'contextmenu'),
  'v-hover': (u) => spot(u, 'mouseenter'),
  'v-scroll': (u) => spot(u, 'wheel'),
  'v-drag': (u) => spot(u, '', true),
};
const ledger = new Map(); // case -> { event: count } (what the page received)
const gates = new Map(); // case -> { arrived, pending, opened } (the answers the server keeps open until told)
const seen = (c) => { let l = ledger.get(c); if (!l) ledger.set(c, (l = {})); return l; };
const gate = (c) => {
  let g = gates.get(c);
  if (!g) { g = { pending: [], opened: false }; g.arrived = new Promise((r) => { g.arrive = r; }); gates.set(c, g); }
  return g;
};
const received = '<!doctype html><title>Form received</title><p>Form received</p>';
const release = (c) => { const g = gate(c); g.opened = true; for (const r of g.pending.splice(0)) { try { r.writeHead(200, { 'content-type': 'text/html' }); r.end(received); } catch { /* the page is gone */ } } };
const srv = http.createServer((q, r) => {
  const u = new URL(q.url, 'http://x');
  const c = u.searchParams.get('case');
  q.resume();
  q.on('end', () => {
    if (u.pathname === '/api/r') { const l = seen(c); const e = u.searchParams.get('ev'); l[e] = (l[e] ?? 0) + 1; r.writeHead(204); return r.end(); }
    if (u.pathname === '/api/hold') { const g = gate(c); if (g.opened) { r.writeHead(200); return r.end('ok'); } g.pending.push(r); g.arrive(); return; }
    // the form's POST: the server has the request; in a held case the answer is kept until told
    if (u.pathname === '/api/form') {
      const l = seen(c); l['form-post'] = (l['form-post'] ?? 0) + 1;
      if (u.searchParams.get('mode') === 'hold') { const g = gate(c); if (!g.opened) { g.pending.push(r); g.arrive(); return; } }
      r.writeHead(200, { 'content-type': 'text/html' }); return r.end(received);
    }
    if (u.pathname === '/opener') return r.end(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Opener</title><link rel="icon" href="data:,"></head><body><p>Opener ready</p><button type="button" onclick="window.open('${(u.searchParams.get('go') ?? '').replace(/['"<>]/g, '').replace(/&/g, '&amp;')}', 'w', 'width=520,height=420')">Open window</button></body></html>`);
    const m = /^\/page\/([a-z-]+)$/.exec(u.pathname);
    if (m && PAGES[m[1]]) { r.writeHead(200, { 'content-type': 'text/html' }); return r.end(html(PAGES[m[1]](u))); }
    r.writeHead(404); r.end();
  });
});
srv.listen(0, '127.0.0.1');
await new Promise((r) => srv.once('listening', r));
srv.keepAliveTimeout = 60000;
const base = `http://127.0.0.1:${srv.address().port}`;

// ---------------------------------------------------------------- the kinds: step, the receipt that proves delivery, how it is held
// key: the events whose count proves the input reached the page. hold 'server': a form, whose POST the server keeps open.
// offs: the ways the control is never actionable (the cases of moment d). browser: also with the whole browser closed (c3).
const FRAME = (f) => ({ frame: f.id, x: 400, y: 130 });
const KINDS = {
  click: { steps: [{ do: 'click', target: 'Send' }], key: ['click'], offs: ['disabled', 'covered'], browser: true },
  dblclick: { steps: [{ do: 'dblclick', target: 'Send' }], key: ['dblclick'], offs: ['disabled', 'covered'] },
  rightclick: { steps: [{ do: 'rightclick', target: 'Send' }], key: ['contextmenu'], offs: ['disabled', 'covered'] },
  hover: { steps: [{ do: 'hover', target: 'Send' }], key: ['mouseenter'], offs: ['covered'] },
  check: { steps: [{ do: 'check', target: 'Agree' }], key: ['change'], offs: ['disabled', 'covered'], browser: true },
  uncheck: { steps: [{ do: 'uncheck', target: 'Agree' }], key: ['change'], offs: ['disabled', 'covered'] },
  fill: { steps: [{ do: 'fill', target: 'Name', value: 'Ana' }], key: ['input'], offs: ['disabled'], browser: true },
  type: { steps: [{ do: 'type', target: 'Name', value: 'ab' }], key: ['keydown'], offs: ['disabled'] },
  press: { steps: [{ do: 'press', target: 'Name', value: 'Enter' }], key: ['keydown'], offs: ['disabled'], browser: true },
  'press-focused': { steps: [{ do: 'click', target: 'Name' }, { do: 'press', value: 'Enter' }], key: ['keydown'], offs: [] },
  'press-submit': { steps: [{ do: 'press', target: 'Name', value: 'Enter' }], key: ['submit'], hold: 'server', offs: ['disabled'], browser: true },
  'click-submit': { steps: [{ do: 'click', target: 'Go' }], key: ['submit'], hold: 'server', offs: ['disabled'] },
  select: { steps: [{ do: 'select', target: 'City', value: 'Rome' }], key: ['change'], offs: ['disabled'], browser: true },
  upload: { steps: [{ do: 'upload', target: 'Photo', value: 'photo.png' }], key: ['change'], offs: ['disabled'] },
  swipe: { steps: [{ do: 'swipe', target: 'Pad', value: 'right 100' }], key: ['mouseup'], offs: ['covered'] },
  scroll: { steps: [{ do: 'scroll', target: 'Panel', value: 'down 100' }], key: ['wheel'], offs: ['covered'] },
  // by a point of a frame (the visual path): a button at (400,130), a drop zone at (400,330)
  'v-click': { visual: true, steps: (f) => [{ do: 'click', point: FRAME(f), intent: 'Send button' }], key: ['click'], offs: ['disabled'] },
  'v-dblclick': { visual: true, steps: (f) => [{ do: 'dblclick', point: FRAME(f), intent: 'Send button' }], key: ['dblclick'], offs: ['disabled'] },
  'v-rightclick': { visual: true, steps: (f) => [{ do: 'rightclick', point: FRAME(f), intent: 'Send button' }], key: ['contextmenu'], offs: ['disabled'] },
  'v-hover': { visual: true, steps: (f) => [{ do: 'hover', point: FRAME(f), intent: 'Send button' }], key: ['mouseenter'], offs: [] },
  'v-scroll': { visual: true, steps: (f) => [{ do: 'scroll', point: FRAME(f), value: 'down 100' }], key: ['wheel'], offs: [] },
  'v-drag': { visual: true, steps: (f) => [{ do: 'drag', point: FRAME(f), to: { x: 400, y: 330 }, intent: 'Send button to the zone' }], key: ['mouseup'], offs: ['disabled'] },
};
const MOMENTS = ['a', 'b', 'c', 'c2', 'c3', 'd'];

// ---------------------------------------------------------------- reading a result
const esc = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** the line of the step under test (its kind and its target, intent or value), passed or failed: the steps around it are not it */
const lineOf = (out, ok, last) => out.split('\n').filter((l) => new RegExp(`^\\s*(\\d+\\. )?${ok ? '✓' : '✗'} ${last.do}\\b[^\\n]*?${esc(last.target ?? last.intent ?? last.value ?? '')}`).test(l)).pop();
/** a step's own line and the lines right under it (its facts) */
const blockAt = (out, line) => {
  const lines = out.split('\n'); const i = lines.lastIndexOf(line);
  if (i < 0) return '';
  const own = [lines[i]];
  for (let k = i + 1; k < lines.length && /^\s+↳/.test(lines[k]); k++) own.push(lines[k]);
  return own.join('\n');
};
/** the text claims that nothing reached the page (a phrase of the product that says so) */
const NOTHING = /nothing was (sent|done|chosen)|refused before input|\bnot sent\b(?! again)|did not reach the page/i;
/** the text says the input may have reached the page */
const MAY = /may have (reached|run|moved)|input may have run|not known whether/i;
const quote = (s, n = 190) => { const t = String(s ?? '').replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n - 1) + '…' : t; };
const sum = (l, keys) => keys.reduce((n, k) => n + (l[k] ?? 0), 0);
const matrix = [];

// ---------------------------------------------------------------- one cell: one kind at one failure moment
// a free port from the system (never a random guess that two browsers of this run could share)
const freePort = () => new Promise((res, rej) => { const t = net.createServer(); t.once('error', rej); t.listen(0, '127.0.0.1', () => { const { port } = t.address(); t.close(() => res(port)); }); });
const launch = async () => { const port = await freePort(); const app = await chromium.launch({ args: [`--remote-debugging-port=${port}`] }); const outside = await chromium.connectOverCDP(`http://127.0.0.1:${port}`); return { port, app, outside }; };
const pageOf = (b, cid) => b.outside.contexts().flatMap((c) => c.pages()).find((p) => p.url().includes('/page/') && p.url().includes(`case=${cid}`));
let seq = 0;
const limits = [];

async function cell(kind, moment, variant, worker) {
  const K = KINDS[kind];
  const tag = `${kind} ${moment}${variant ? `-${variant}` : ''}`;
  const cid = `${kind}.${moment}${variant ? `.${variant}` : ''}.${++seq}`;
  const popup = moment === 'b' || moment === 'c';
  const mode = moment === 'b' ? 'self' : moment === 'd' ? 'none' : 'hold';
  const own = moment === 'c3' ? await launch() : undefined; // a browser of its own, which the cell closes
  const attachToWorker = popup || moment === 'c2';
  if (attachToWorker && !worker.ext) worker.ext = await launch(); // the worker's outside browser, made when first needed
  const browser = own ?? worker.ext;
  const query = `case=${cid}&mode=${mode}${K.hold ? `&hm=${K.hold}` : ''}`;
  const attach = attachToWorker || moment === 'c3';
  const s = await connect({ prefix: 'fq-ui-', env: { FASTQA_TIMEOUT_MS: String(TIMEOUT_MS), FASTQA_STRUCTURED: 'true', ...(attach ? { FASTQA_CDP_URL: `http://127.0.0.1:${browser.port}` } : {}) } });
  const rec = { kind, moment: moment + (variant ? `-${variant}` : ''), received: {}, delivered: false, status: '', line: '', verdict: '', structured: '', timeline: '', resume: '', tookMs: 0, returnedHeld: false, flow: '' };
  const g = gate(cid);
  let frame;
  try {
    await s.call('open', { url: popup ? `${base}/opener?go=${encodeURIComponent(`/page/${kind}?${query}`)}` : `${base}/page/${kind}?${query}${variant ? `&off=${variant}` : ''}`, fresh: true });
    if (K.visual) frame = frameOf(await s.raw('screenshot', { visual: true }));
    const kinds = typeof K.steps === 'function' ? K.steps(frame) : K.steps;
    const steps = popup ? [{ do: 'click', target: 'Open window' }, ...kinds, { do: 'expect_text', value: 'Opener ready' }] : [...kinds, { do: 'expect_text', value: 'Ready' }];
    const last = kinds[kinds.length - 1];
    const tested = last.do;
    // moment a: the handler (or the server's answer) is held; it is let go once the step's time is over. Moments c: the
    // page, popup or browser is closed from outside the moment the handler has arrived, then let go.
    if (moment === 'a') void g.arrived.then(() => sleep(HOLD_MS)).then(() => release(cid));
    if (moment === 'c' || moment === 'c2') void g.arrived.then(async () => { await pageOf(browser, cid)?.close().catch(() => {}); release(cid); });
    if (moment === 'c3') void g.arrived.then(async () => { await browser.app.close().catch(() => {}); release(cid); });
    const t0 = Date.now();
    const result = await Promise.race([s.raw('act', { steps }), sleep(CELL_MAX_MS).then(() => 'hung')]);
    rec.tookMs = Date.now() - t0;
    rec.returnedHeld = moment === 'a' && !g.opened;
    release(cid); // never leaves a page held
    if (result === 'hung') { rec.verdict = 'HUNG'; rec.line = `no result after ${CELL_MAX_MS}ms`; check(`${tag}: the call returned`, false, rec.line); return rec; }
    const out = result.content.map((x) => (x.type === 'text' ? x.text : `[${x.type}]`)).join('\n');
    // the handler (or the page) goes on once let go: its last receipt, where the page still lives
    if (moment === 'a' && !K.hold) for (const end = Date.now() + 5000; !seen(cid)[`after-${K.key[0]}`] && Date.now() < end;) await sleep(50);
    await sleep(150);
    const got = { ...seen(cid) };
    const delivered = sum(got, K.key) >= 1 || (K.hold && (got['form-post'] ?? 0) >= 1 && moment !== 'd');
    const any = Object.keys(got).some((e) => !e.startsWith('after-')) || (got['form-post'] ?? 0) > 0;
    const failedLine = lineOf(out, false, last); // the step under test, by its own line: a later step that fails is not it
    const failed = !!failedLine;
    const block = failed ? blockAt(out, failedLine) : '';
    const saysNothing = failed && NOTHING.test(block);
    const saysMay = MAY.test(block);
    let verdict;
    if (!failed) verdict = delivered ? 'PASSED (delivered)' : 'PASSED WITHOUT RECEIPT';
    else if (delivered) verdict = saysNothing ? 'FALSE "NOTHING SENT"' : saysMay ? 'TRUTHFUL' : 'FALSE (silent: no uncertainty said)';
    else if (any) verdict = saysNothing ? 'FALSE "NOTHING SENT" (partial input)' : saysMay ? 'TRUTHFUL (partial input)' : 'FALSE (silent, partial input)';
    else verdict = saysMay ? 'OVER-CAUTIOUS' : 'TRUTHFUL';
    rec.received = got; rec.delivered = delivered; rec.status = failed ? 'failed' : 'passed'; rec.verdict = verdict;
    rec.line = quote(failed ? block : lineOf(out, true, last) ?? out.split('\n')[0], 330);
    if (!failed && /^FAILED/.test(out)) rec.line += ` [a later step failed: ${quote(out.split('\n').find((l) => /^\s*(\d+\. )?✗/.test(l)), 90)}]`;
    const sc = result.structuredContent ?? {};
    rec.structured = `${JSON.stringify({ status: sc.execution?.status, actionCount: sc.execution?.actionCount })}${/may have|uncertain|input/i.test(JSON.stringify(sc)) ? ' [says uncertainty]' : ' [no uncertainty field]'}`;
    if (failed) {
      const tl = await s.call('evidence', { view: 'timeline', limit: 60 }).catch(() => '');
      rec.timeline = quote(tl.split('\n').filter((l) => new RegExp(`A-\\d+ ${tested}\\b`).test(l) && /✗/.test(l)).join(' | '), 260);
    }

    // ---- the truthful contract, against the ledger
    if (moment === 'd' && kind === 'scroll' && variant === 'covered') {
      // the decided limit: no hit test for a scroll by name. Still a check that no false word is said about it
      check(`${tag}: a scroll the page never received does not say its input may have run`, !(failed && saysMay), `${rec.line}\nreceived ${JSON.stringify(got)}`);
      limits.push(`# limit: ${tag}: a scroll by name does not ask what lies over its element; ${failed ? 'it failed' : 'it passed'} with ${any ? `receipts ${JSON.stringify(got)}` : 'nothing received'} (${verdict})`);
    } else if (moment === 'd') {
      check(`${tag}: nothing reached the page (control: the element was never actionable)`, !any, JSON.stringify(got));
      check(`${tag}: a step the page never received does not report success`, failed, `${rec.line}\nreceived ${JSON.stringify(got)}`);
      check(`${tag}: …and does not say its input may have run`, !saysMay, `${rec.line}\nreceived ${JSON.stringify(got)}`);
    } else {
      check(`${tag}: control: the fault moment was produced (receipt ledger: ${K.key.join('+')}${K.hold ? '+form-post' : ''} >= 1)`, delivered, `${JSON.stringify(got)}\n${out.slice(0, 500)}`);
      if (failed) {
        check(`${tag}: a delivered input is never presented as not sent`, !(any && saysNothing), `received ${JSON.stringify(got)}\n${block}`);
        check(`${tag}: a failed step that was delivered says the input may have reached the page`, !any || saysMay, `received ${JSON.stringify(got)}\n${block}`);
      } else {
        check(`${tag}: a step that passed has its receipt`, delivered, JSON.stringify(got));
        // a step that passes after its time was up has no deadline of its own: not a wrong word, said as a note
        if (moment === 'a' && rec.tookMs > TIMEOUT_MS + 600) console.log(`NOTE ${tag}: the step passed after ${rec.tookMs}ms with a wait of ${TIMEOUT_MS}ms: nothing bounded it`);
      }
    }

    // ---- resume: what the result offers repeats nothing that may have been delivered
    const id = /resume: "(B-\d+)"/.exec(out)?.[1];
    if (failed && id) {
      const before = { ...seen(cid) };
      const again = await Promise.race([s.call('act', { resume: id }), sleep(30000).then(() => 'hung')]);
      await sleep(400);
      const after = { ...seen(cid) };
      const repeated = Object.keys(after).filter((e) => (after[e] ?? 0) > (before[e] ?? 0) && !e.startsWith('after-'));
      rec.resume = repeated.length ? `SECOND RECEIPT: ${repeated.join(',')}` : `no second receipt (resume ran: ${/✓ expect_text/.test(again) ? 'the rest' : quote(String(again).split('\n')[0], 90)})`;
      check(`${tag}: resume sends nothing a second time`, repeated.length === 0, `${JSON.stringify(before)} -> ${JSON.stringify(after)}\n${quote(again, 400)}`);
    } else rec.resume = failed ? 'no resume offered' : '-';

    // ---- flow: the failed step is not recorded, so saving and replaying the session sends nothing a second time
    if (moment === 'a' && failed && !K.visual) {
      const name = `f${seq}`;
      const before = { ...seen(cid) };
      await s.call('flow', { action: 'save', name });
      const shown = await s.call('flow', { action: 'show', name });
      const ran = await Promise.race([s.call('flow', { action: 'run', name }), sleep(30000).then(() => 'hung')]);
      await sleep(300);
      const after = { ...seen(cid) };
      const repeated = Object.keys(after).filter((e) => (after[e] ?? 0) > (before[e] ?? 0) && !e.startsWith('after-'));
      const recorded = new RegExp(`^\\d+\\. ${tested}\\b`, 'm').test(shown);
      rec.flow = `${recorded ? 'FAILED STEP RECORDED' : 'failed step not recorded'}; ${repeated.length ? `SECOND RECEIPT: ${repeated.join(',')}` : 'replay sent no second receipt'}`;
      check(`${tag}: the failed step is not recorded for replay`, !recorded, shown);
      check(`${tag}: a flow run sends nothing a second time`, repeated.length === 0, `${JSON.stringify(before)} -> ${JSON.stringify(after)}\n${quote(ran, 300)}`);
    }
  } finally {
    release(cid);
    await Promise.race([s.close().catch(() => {}), sleep(15000)]);
    if (own) { await own.outside.close().catch(() => {}); await own.app.close().catch(() => {}); }
  }
  matrix.push({ ...rec, order: worker.order });
  console.log(`CELL ${tag.padEnd(22)} received=${JSON.stringify(rec.received)} ${rec.verdict}${rec.returnedHeld ? ' (act returned while the page was still held)' : ''} [${rec.tookMs}ms]\n     line: ${rec.line}\n     structured: ${rec.structured}\n     timeline: ${rec.timeline || '-'}\n     resume: ${rec.resume}${rec.flow ? `\n     flow: ${rec.flow}` : ''}`);
  return rec;
}

// ---------------------------------------------------------------- calibration: each kind reaches the page once, with no failure
async function calibrate(kind) {
  const K = KINDS[kind];
  const cid = `${kind}.ok.${++seq}`;
  const s = await connect({ prefix: 'fq-ui-ok-', env: { FASTQA_TIMEOUT_MS: String(TIMEOUT_MS) } });
  try {
    await s.call('open', { url: `${base}/page/${kind}?case=${cid}&mode=none${K.hold ? '&hm=server' : ''}`, fresh: true });
    const frame = K.visual ? frameOf(await s.raw('screenshot', { visual: true })) : undefined;
    const out = await s.call('act', { steps: [...(typeof K.steps === 'function' ? K.steps(frame) : K.steps), { do: 'wait', value: '200' }] });
    const got = seen(cid);
    check(`${kind}: control: with no fault the step passes and the page receives it ${K.key.join('+')} (ledger ${JSON.stringify(got)})`, !/FAILED/.test(out.split('\n')[0]) && sum(got, K.key) >= 1, `${JSON.stringify(got)}\n${out.slice(0, 500)}`);
  } finally { await s.close().catch(() => {}); }
}

// ---------------------------------------------------------------- the work: the calibrations, then the matrix, a few at a time
const jobs = [];
for (const kind of Object.keys(KINDS)) if (!ONLY || [...ONLY].some((x) => x.split(':')[0] === kind)) jobs.push({ calibrate: kind });
for (const [kind, K] of Object.entries(KINDS)) {
  for (const moment of MOMENTS) {
    // a point of a frame is not found in a window the step has to open first, nor can a page's own close be aimed at: popups and the browser close are by name
    if (K.visual && moment !== 'a' && moment !== 'd' && moment !== 'c2') continue;
    if (moment === 'c3' && !K.browser) continue;
    for (const variant of moment === 'd' ? K.offs : [undefined]) {
      if (ONLY && !ONLY.has(`${kind}:${moment}`)) continue;
      jobs.push({ kind, moment, variant, order: jobs.length });
    }
  }
}
// the slow cells (a handler held past the step's time, a browser of their own) first, so the pool ends together
const slow = (j) => (j.moment === 'a' ? 2 : j.moment === 'c3' ? 1 : 0);
const queue = [...jobs].sort((x, y) => slow(y) - slow(x));
const workers = Array.from({ length: Math.min(JOBS, queue.length) }, () => ({ ext: undefined, order: 0 }));
await Promise.all(workers.map(async (w) => {
  for (let j; (j = queue.shift());) {
    if (j.calibrate) { await calibrate(j.calibrate); continue; }
    w.order = j.order;
    await cell(j.kind, j.moment, j.variant, w);
  }
}));

console.log('\nMATRIX');
for (const m of matrix.sort((x, y) => x.order - y.order)) console.log(`${m.kind.padEnd(14)} ${m.moment.padEnd(12)} ${JSON.stringify(m.received).padEnd(76)} ${m.verdict}`);
for (const l of limits) console.log(l);
if (process.env.UNCERTAIN_MATRIX) writeFileSync(process.env.UNCERTAIN_MATRIX, JSON.stringify(matrix, null, 1));
for (const w of workers) if (w.ext) { await w.ext.outside.close().catch(() => {}); await w.ext.app.close().catch(() => {}); }
srv.close();
console.log(`# took ${Math.round((Date.now() - T_START) / 1000)}s with ${workers.length} at a time`);
process.exit(done() ? 1 : 0);
