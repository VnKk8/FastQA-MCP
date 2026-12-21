// The reads and keys around a page that stops answering, or is only busy for a moment (the review of the bounded
// calls): every read a tool makes is bounded, a busy moment is not taken for a page that holds, and typing without a
// target goes key by key.
//   A: audit and evidence {view: "visual" | "forms"} on a page that holds its main thread end within the step's wait and
//      say so; an accessibility check step does too; a cancel, close or open {fresh: true} sent while an audit runs on
//      such a page is answered within that wait; a healthy page with many thousands of controls is still audited when
//      axe takes longer than the step's wait.
//   B: typing without a target into a healthy field whose handler takes 40 ms a key passes (each key has the step's
//      wait); a page that holds at the 5th key gets that key once and no key after it, and the line says how many were
//      typed; a call cancelled while it types sends no key after the cancel.
//   C: a step that fails by its wait while the page is busy for 1.8 s (one long task, shorter than the wait) still
//      lists the page and judges it; a page that holds for good is refused after the wait, as before.
//   D: a frame of another site that holds is said as "the page or a frame in it" wherever the refusal is worded.
//   E: a visual capture given up on a page that answers late ends the watch it began in the page (an attached browser,
//      asked over its own debugging connection).
// The step's wait is 2 s. The watchdog of each call ends a pinned call by letting the page go, so the suite never hangs.
// Run: npm run build && node bench/stalled-reads.mjs     (READS_ONLY=A,B narrows it)
import http from 'node:http';
import net from 'node:net';
import { chromium } from 'playwright';
import { connect, rawServer, suite } from './lib.mjs';

const { check, done } = suite('stalled-reads');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const T = 2000;
const BOUND_MS = T + 2000; // one wait of the step and 2 s of work around it
const WATCH_MS = 20000;
const ONLY = process.env.READS_ONLY ? new Set(process.env.READS_ONLY.split(',')) : undefined;
const quote = (s, n = 400) => { const t = String(s ?? '').replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n - 1) + '…' : t; };
const HELD_WORDS = /did not answer|has not answered/;

// ---------------------------------------------------------------- the fixture
const ledger = new Map(); // case -> [{ ev, t }]
const gates = new Map(); // case -> pending responses of /api/hold
const seen = (c) => { let l = ledger.get(c); if (!l) ledger.set(c, (l = [])); return l; };
const release = (c) => { for (const r of gates.get(c)?.splice(0) ?? []) { try { r.writeHead(200); r.end('ok'); } catch { /* gone */ } } };
const releaseAll = () => { for (const c of gates.keys()) release(c); };
const held = (c) => (gates.get(c)?.length ?? 0) > 0;
const page = (title, body) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title><link rel="icon" href="data:,"></head><body>${body}</body></html>`;
const SX = `const Q = new URLSearchParams(location.search); const CASE = Q.get('case');
const sx = (u) => { const x = new XMLHttpRequest(); x.open('POST', u, false); try { x.send(); } catch (e) {} };
const rc = (ev) => sx('/api/r?case=' + CASE + '&ev=' + encodeURIComponent(ev)); const hold = () => sx('/api/hold?case=' + CASE);`;
const PAGES = {
  // a button that holds the page a moment after its click (the step passes first)
  held: () => page('Held', `<h1>Held</h1><button id="go">Go</button><label>Name <input id="name"></label><input type="password" aria-label="Secret" value="x">
<script>${SX} document.getElementById('go').addEventListener('click', () => setTimeout(hold, Number(Q.get('in') || 300)));</script>`),
  // a field whose input handler takes KEYMS of main thread for each key
  slowkeys: (q) => page('Slow field', `<label>Search <input id="q" autofocus></label><p id="n">0</p>
<script>let n = 0; document.getElementById('q').addEventListener('input', () => { const t = performance.now() + ${Number(q.get('ms') || 40)}; while (performance.now() < t) {} document.getElementById('n').textContent = String(++n); });</script>`),
  // a field that reports each key and holds the page at key number AT
  typehold: () => page('Type hold', `<label>Name <input id="name" autofocus></label>
<script>${SX} const AT = Number(Q.get('at') || 5); let k = 0;
document.getElementById('name').addEventListener('keydown', (e) => { rc('key:' + e.key); if (++k === AT) hold(); });</script>`),
  // a field that reports each input without holding anything (fetch, so the page never waits for it)
  beacon: () => page('Type', `<label>Search <input id="q" autofocus></label><label>Other <input id="o"></label>
<script>const CASE = new URLSearchParams(location.search).get('case');
document.getElementById('q').addEventListener('input', (e) => fetch('/api/r?case=' + CASE + '&ev=q' + e.target.value.length, { method: 'POST', keepalive: true }));</script>`),
  // "Arm" makes the page busy for BUSY ms, 1.9 s after its click; "Pay" is disabled
  busy: (q) => page('Busy', `<h1>Busy</h1><button onclick="setTimeout(() => { const t = performance.now() + ${Number(q.get('busy') || 1800)}; while (performance.now() < t) {} }, 1900)">Arm</button><button>Submit order</button><button disabled>Pay</button>`),
  // a host page that answers, with a frame of another site (another process) that holds a moment after it loads
  host: (q, port) => page('Host', `<h1>Host</h1><button onclick="document.getElementById('o').textContent = 'Saved'">Save</button><p id="o"></p>
<iframe title="embed" src="http://localhost:${port}/embed?case=${q.get('case')}" style="width:300px;height:100px"></iframe>`),
  embed: () => `<!doctype html><body><p>Embed</p><script>${SX} setTimeout(hold, 1500);</script></body>`,
  // many thousands of controls, healthy
  heavy: (q) => page('Heavy', `<h1>Heavy</h1><table>${Array.from({ length: Number(q.get('n') || 4000) }, (_, i) => `<tr><td><a href="#r${i}">Row ${i}</a></td><td><button>Edit ${i}</button></td><td><input aria-label="Qty ${i}" value="${i}"></td></tr>`).join('')}</table>`),
  // a page that holds once the cover the browser driver draws for a capture is taken away again (its element leaves
  // the document): the image is taken, and the reads of the capture after it wait until the test lets the page go
  glass: () => page('Glass', `<h1>Glass</h1><label>Name <input id="name"></label><input type="password" aria-label="Secret" value="x">
<script>${SX} let once = false; new MutationObserver((ms) => { for (const m of ms) for (const n of m.removedNodes) if (/^x-pw-glass$/i.test(n.nodeName) && !once) { once = true; rc('glass-off'); setTimeout(hold, 0); } }).observe(document.documentElement, { childList: true });</script>`),
};
const srv = http.createServer((q, r) => {
  const u = new URL(q.url, 'http://x');
  const c = u.searchParams.get('case');
  q.resume();
  q.on('end', () => {
    if (u.pathname === '/api/r') { seen(c).push({ ev: u.searchParams.get('ev'), t: Date.now() }); r.writeHead(204); return r.end(); }
    if (u.pathname === '/api/hold') { if (!gates.has(c)) gates.set(c, []); gates.get(c).push(r); return; }
    const make = PAGES[u.pathname.slice(1)];
    if (!make) { r.writeHead(404); return r.end(); }
    r.writeHead(200, { 'content-type': 'text/html' }); r.end(make(u.searchParams, srv.address().port));
  });
});
srv.listen(0, '127.0.0.1'); await new Promise((r) => srv.once('listening', r));
srv.keepAliveTimeout = 60000;
const base = `http://127.0.0.1:${srv.address().port}`;
let seq = 0;
const cid = (n) => `${n}.${++seq}`;

/** One call with its time; one the watchdog ends lets every page go first, so that it can end at all. */
async function timed(s, tool, args, watch = WATCH_MS) {
  const t0 = Date.now();
  const call = s.call(tool, args).catch((e) => `(error) ${e?.message}`);
  const first = await Promise.race([call, sleep(watch).then(() => null)]);
  if (first !== null) return { out: first, ms: Date.now() - t0, pinned: false };
  releaseAll();
  return { out: await Promise.race([call, sleep(20000).then(() => '(no result)')]), ms: Date.now() - t0, pinned: true };
}
/** A page that holds its main thread, after a click that passed; with `inMs` only after the call of the click returned (no read of it was given up yet). */
async function holdNow(s, c, inMs) {
  await timed(s, 'open', { url: `${base}/held?case=${c}${inMs ? `&in=${inMs}` : ''}`, fresh: true });
  await timed(s, 'act', { steps: [{ do: 'click', target: 'Go' }] });
  check(`control: the click's call returned before the page held (${c})`, !inMs || !held(c));
  for (let i = 0; i < 80 && !held(c); i++) await sleep(50);
  check(`control: the page holds (${c})`, held(c));
}

// ---------------------------------------------------------------- A: audit and evidence views on a page that holds
async function partA() {
  const s = await connect({ prefix: 'fq-reads-a-', env: { FASTQA_TIMEOUT_MS: String(T) } });
  try {
    for (const [name, tool, args, words] of [
      ['audit', 'audit', {}, /^Not audited: /],
      ['evidence visual', 'evidence', { view: 'visual' }, /^Not read: /],
      ['evidence forms', 'evidence', { view: 'forms' }, /^Not read: /],
      ['an accessibility check step', 'act', { steps: [{ do: 'expect_accessible' }] }, /✗ expect_accessible/],
    ]) {
      const c = cid('A');
      await holdNow(s, c, 1500);
      const r = await timed(s, tool, args);
      check(`A: ${name} on a page that holds ends within ${BOUND_MS}ms (took ${r.ms}ms)`, !r.pinned && r.ms <= BOUND_MS, quote(r.out));
      check(`A: …and says the page did not answer, not a result`, words.test(r.out) && HELD_WORDS.test(r.out) && !/No WCAG|rule\(s\) violated|issues? found/.test(r.out), quote(r.out));
      release(c); await sleep(400);
      const after = await timed(s, 'snapshot', {});
      check(`A: …and once the page answers, the lane reads it again`, !after.pinned && /button "Go"/.test(after.out) && !HELD_WORDS.test(after.out), quote(after.out, 200));
    }
  } finally { releaseAll(); await Promise.race([s.close().catch(() => {}), sleep(15000)]); }

  // a cancel, close or open {fresh: true} sent while an audit runs on a page that holds (raw JSON-RPC, so they overlap)
  for (const mode of ['cancel', 'close', 'fresh']) {
    const c = cid('A5');
    const s2 = await rawServer({ env: { FASTQA_TIMEOUT_MS: String(T) }, prefix: 'fq-reads-a5-' });
    let id = 10;
    const start = (name, args) => { const k = ++id; const p = s2.answer(k).then((m) => s2.textOf(m)); s2.write(s2.tool(k, name, args)); return { k, p }; };
    const within = (p, ms) => Promise.race([p, sleep(ms).then(() => null)]);
    try {
      await start('open', { url: `${base}/held?case=${c}&in=1500` }).p;
      await start('act', { steps: [{ do: 'click', target: 'Go' }] }).p;
      for (let i = 0; i < 80 && !held(c); i++) await sleep(50);
      const audit = start('audit', {});
      await sleep(500);
      const t0 = Date.now();
      let out;
      if (mode === 'cancel') { s2.write(s2.notify('notifications/cancelled', { requestId: audit.k, reason: 'test' })); out = await within(start('snapshot', {}).p, WATCH_MS); }
      else if (mode === 'close') out = await within(start('close', {}).p, WATCH_MS);
      else out = await within(start('open', { url: `${base}/held?case=${c}-2`, fresh: true }).p, WATCH_MS);
      const ms = Date.now() - t0;
      check(`A: ${mode === 'cancel' ? 'a cancel of the audit, then a snapshot,' : mode === 'close' ? 'close' : 'open {fresh: true}'} while an audit runs on a page that holds is answered within ${BOUND_MS}ms (took ${ms}ms)`, out !== null && ms <= BOUND_MS, quote(out));
      if (mode !== 'cancel') check(`A: …and does what it was asked`, mode === 'close' ? /closed/i.test(out ?? '') : /url: /.test(out ?? ''), quote(out));
    } finally { releaseAll(); await within(s2.close().catch(() => {}), 5000); s2.child.kill(); }
  }

  // a healthy page with many thousands of controls: axe takes longer than the step's wait and is still let finish
  const s3 = await connect({ prefix: 'fq-reads-a3-', env: { FASTQA_TIMEOUT_MS: String(T) } });
  try {
    await s3.call('open', { url: `${base}/heavy?n=4000` });
    const r = await timed(s3, 'audit', {}, 60000);
    check(`A: a healthy page of 12000 controls is audited, not called held (took ${r.ms}ms with a step wait of ${T}ms)`, !r.pinned && /No WCAG|rule\(s\) violated/.test(r.out) && !HELD_WORDS.test(r.out), quote(r.out));
  } finally { await Promise.race([s3.close().catch(() => {}), sleep(15000)]); }
}

// ---------------------------------------------------------------- B: typing without a target, key by key
async function partB() {
  const s = await connect({ prefix: 'fq-reads-b-', env: { FASTQA_TIMEOUT_MS: String(T) } });
  try {
    // 150 keys at 40 ms each: 6 s of typing, every key answered within the wait
    await s.call('open', { url: `${base}/slowkeys?ms=40` });
    const text = 'a'.repeat(150);
    const r = await timed(s, 'act', { steps: [{ do: 'click', target: 'Search' }, { do: 'type', value: text }, { do: 'expect_value', target: 'Search', value: text }] }, 40000);
    check(`B: 150 keys into a field that takes 40 ms a key are all typed and the check passes (${r.ms}ms)`, !r.pinned && !/✗/.test(r.out) && /✓ expect_value/.test(r.out), quote(r.out));
    check(`B: …and the page is not called held`, !HELD_WORDS.test(r.out) && !/not judged/.test(r.out), quote(r.out));

    // the page holds at the 5th key of 10
    const c = cid('B');
    await s.call('open', { url: `${base}/typehold?case=${c}&at=5`, fresh: true });
    const h = await timed(s, 'act', { steps: [{ do: 'click', target: 'Name' }, { do: 'type', value: 'abcdefghij' }] });
    const line = h.out.split('\n').find((l) => /✗ type/.test(l)) ?? '';
    check(`B: a page that holds at key 5 ends the step within ${BOUND_MS + T}ms (took ${h.ms}ms)`, !h.pinned && h.ms <= BOUND_MS + T, quote(h.out));
    check('B: …the line says 4 of 10 keys were typed, the 5th may have reached the page, and the 5 after it were never typed', /4 of 10 keys were typed, key 5 may have reached the page and is not sent again, and the 5 keys after it were never typed/.test(line), line);
    release(c);
    for (let i = 0; i < 40 && seen(c).length < 5; i++) await sleep(50);
    await sleep(800);
    const keys = seen(c).map((e) => e.ev);
    check(`B: …the page got keys a to e once each and no key after the one it held on (${keys.join(',')})`, keys.join(',') === 'key:a,key:b,key:c,key:d,key:e', keys.join(','));
  } finally { releaseAll(); await Promise.race([s.close().catch(() => {}), sleep(15000)]); }

  // a call cancelled while it types: no key reaches the page after the cancel (raw JSON-RPC)
  const c = cid('B9');
  const s2 = await rawServer({ prefix: 'fq-reads-b9-' });
  let id = 10;
  const start = (name, args) => { const k = ++id; const p = s2.answer(k).then((m) => s2.textOf(m)); s2.write(s2.tool(k, name, args)); return { k, p }; };
  try {
    await start('open', { url: `${base}/beacon?case=${c}` }).p;
    await start('act', { steps: [{ do: 'click', target: 'Search' }] }).p;
    const typing = start('act', { steps: [{ do: 'type', value: 'x'.repeat(300) }] });
    for (let i = 0; i < 100 && seen(c).length < 20; i++) await sleep(20);
    const tCancel = Date.now();
    s2.write(s2.notify('notifications/cancelled', { requestId: typing.k, reason: 'test' }));
    const next = await Promise.race([start('act', { steps: [{ do: 'fill', target: 'Other', value: 'zz' }] }).p, sleep(WATCH_MS).then(() => null)]);
    await sleep(1500);
    const before = seen(c).filter((e) => e.t <= tCancel).length;
    const after = seen(c).filter((e) => e.t > tCancel + 250);
    check(`B: a call cancelled while it types sends no key after the cancel (${before} keys before it, ${after.length} arrived later than 250 ms after it)`, before > 0 && before < 300 && after.length === 0, JSON.stringify(after.slice(0, 5)));
    check('B: …and the next call of the lane runs at once', next !== null && /✓ fill/.test(next), quote(next));
  } finally { await Promise.race([s2.close().catch(() => {}), sleep(5000)]); s2.child.kill(); }
}

// ---------------------------------------------------------------- C: a failed step on a page busy for a moment
async function partC() {
  const s = await connect({ prefix: 'fq-reads-c-', env: { FASTQA_TIMEOUT_MS: String(T) } });
  try {
    await s.call('open', { url: `${base}/busy?busy=1800` });
    const r = await timed(s, 'act', { steps: [{ do: 'click', target: 'Arm' }, { do: 'click', target: 'Pay' }] });
    const now = r.out.split('--- page now ---')[1] ?? '';
    check(`C: a step that fails by its wait on a page busy for 1.8 s ends within ${BOUND_MS + T}ms (took ${r.ms}ms)`, !r.pinned && r.ms <= BOUND_MS + T, quote(r.out));
    check('C: …the page is listed after it, not called held', /button "Submit order"/.test(now) && !/not read|not ready/.test(now), quote(r.out, 900));
    check('C: …and its QA line judges it (never "not judged")', /QA: /.test(r.out) && !/not judged/.test(r.out), quote(r.out, 900));
    const again = await timed(s, 'act', { steps: [{ do: 'expect_visible', target: 'Submit order' }] });
    check('C: …and the next call acts on the page at once', !again.pinned && /✓ expect_visible/.test(again.out) && again.ms < 1500, quote(again.out, 200));
    // a page that holds for good is still refused once the wait has passed
    const c = cid('C');
    await holdNow(s, c);
    const f = await timed(s, 'act', { steps: [{ do: 'click', target: 'Go' }] });
    check(`C: a step on a page that holds for good is refused within ${BOUND_MS + T}ms (took ${f.ms}ms)`, !f.pinned && f.ms <= BOUND_MS + T && /✗ click/.test(f.out) && HELD_WORDS.test(f.out), quote(f.out, 600));
  } finally { releaseAll(); await Promise.race([s.close().catch(() => {}), sleep(15000)]); }
}

// ---------------------------------------------------------------- D: a frame of another site that holds
async function partD() {
  const c = cid('D');
  const s = await connect({ prefix: 'fq-reads-d-', env: { FASTQA_TIMEOUT_MS: String(T) } });
  try {
    await s.call('open', { url: `${base}/host?case=${c}` });
    for (let i = 0; i < 100 && !held(c); i++) await sleep(50);
    check('D: control: the frame of the other site holds', held(c));
    const r = await timed(s, 'act', { steps: [{ do: 'click', target: 'Save' }, { do: 'expect_text', value: 'Saved' }] });
    const refusals = r.out.split('\n').filter((l) => HELD_WORDS.test(l));
    check('D: every refusal of the call names the page or a frame in it', refusals.length > 0 && refusals.every((l) => /the page or a frame in it/.test(l)), refusals.join('\n'));
    check('D: …and no refusal says only that a script on the page holds it', !/a script on it holds it/.test(r.out), quote(r.out, 900));
    const snap = await timed(s, 'snapshot', {});
    check('D: …and a snapshot then says the same', !HELD_WORDS.test(snap.out) || /the page or a frame in it/.test(snap.out), quote(snap.out, 300));
  } finally { releaseAll(); await Promise.race([s.close().catch(() => {}), sleep(15000)]); }
}

// ---------------------------------------------------------------- E: a visual capture that answers late
async function partE() {
  const port = await new Promise((r) => { const x = net.createServer(); x.listen(0, '127.0.0.1', () => { const p = x.address().port; x.close(() => r(p)); }); });
  const app = await chromium.launch({ args: [`--remote-debugging-port=${port}`] });
  const s = await connect({ prefix: 'fq-reads-e-', env: { FASTQA_TIMEOUT_MS: String(T), FASTQA_CDP_URL: `http://127.0.0.1:${port}` } });
  try {
    const c = cid('E');
    await s.call('open', { url: `${base}/glass?case=${c}` });
    const r = await timed(s, 'screenshot', { visual: true });
    check(`E: control: the page held after the image was taken, and the capture was given up by the wait (${r.ms}ms)`, held(c) && /^Nothing was captured: .*the screen could not be read/.test(r.out), quote(r.out));
    // the page answers again: the capture goes on and ends late, and the watch it began must be gone then
    release(c);
    await sleep(3000);
    // asked of the browser itself, by a second client beside the server's (a session of the driver: Node.js 20 has no WebSocket of its own)
    const ask = async () => {
      const peer = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
      try {
        const page = peer.contexts().flatMap((x) => x.pages()).find((p) => p.url().includes(`case=${c}`));
        if (!page) return 'page not found';
        const cdp = await page.context().newCDPSession(page);
        const worlds = [];
        cdp.on('Runtime.executionContextCreated', (e) => { if (e.context.name === 'fastqa-watch') worlds.push(e.context.id); });
        await cdp.send('Runtime.enable'); // the worlds there are reported before this is answered
        if (!worlds.length) return 'no watch world';
        const r = await cdp.send('Runtime.evaluate', { expression: '!!globalThis.__fqw', contextId: worlds.at(-1), returnByValue: true });
        return r.result?.value === true ? 'watching' : 'ended';
      } finally { await peer.close().catch(() => {}); }
    };
    const watching = await Promise.race([ask().catch((e) => `not asked: ${String(e).slice(0, 120)}`), sleep(10000).then(() => 'not asked')]);
    check(`E: the watch the given-up capture began in the page is ended once it answers (${watching})`, watching === 'ended' || watching === 'no watch world', watching);
  } finally { await Promise.race([s.close().catch(() => {}), sleep(15000)]); await app.close().catch(() => {}); }
}

try {
  for (const [k, fn] of [['A', partA], ['B', partB], ['C', partC], ['D', partD], ['E', partE]]) if (!ONLY || ONLY.has(k)) await fn();
} finally { releaseAll(); srv.close(); }
process.exit(done() ? 1 : 0);
