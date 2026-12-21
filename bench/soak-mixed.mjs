// PROD-144-C / N144-08: a bounded mixed-lane soak with fault injection whose every journey has a test-side ground truth.
// One server, LANES lanes at once for MINUTES. Each lane loops over journeys:
//   the ordinary path  open fresh, a batch that types a lane-unique reference and a lane-unique secret (a {{variable}}) into
//                      an order form and places it, a batch that checks stock; on odd rounds the page fires a failing call
//                      the user never sees (a planted failure FastQA must report), on even rounds nothing fails (quiet)
//   the visual path    a frame, a click by a point on one of three look-alike controls, a plain screenshot
//   a canvas           a frame, a click by a point on a node drawn on a canvas, then the page's own Save; on some rounds a
//                      drag from one node to the other; on some rounds a canvas that is redrawn after the frame was taken, by a
//                      gate the harness opens (a point on it must be refused)
//   faults, on the old schedule: evidence, a cancelled wait, a cancelled frame, a frame id that is not one, a point outside
//   the image, a point of a used frame, a page that leaves by itself under a frame (a gate the harness opens, no timing
//   race), a lane closed; and every CRASH_S seconds the browser the server drives is killed from outside.
// The oracle is never the tool's own success text. The fixture keeps a journal of what it received, and the harness
// compares it with what each call claimed:
//   · orders: the fixture records, for every order, the lane of the page, the reference typed into it and the owner of the
//     secret typed into it; a completed correct journey needs exactly one receipt, on its lane, with its reference and quantity
//   · planted failures must show in the results (a missing one is a false clean); a finding on a quiet journey is counted
//   · a click or drag by a point must arrive at the intended control (the visual app of the lane, one instance per lane, keeps
//     the edits and the saved boards); an expected refusal (used frame, frame of no session, point outside the image, a
//     canvas redrawn since the frame, a page that left) must come with its reason and nothing may arrive
//   · every open/act result must carry its own lane, no session id may be seen on two lanes
//   · the size of every frame and plain screenshot is decoded from the image and compared with what the result says and with
//     the viewport the harness learned from the first frame of the lane
//   · a secret per lane must not appear in any result, in any file under FASTQA_DIR, or in the server's log
// The raw run record (--out) holds the journeys, the fixture's journal, per lane and per window the work, the latencies, the
// time to cancel, the faults and the refusals by reason, and per window the resources: server size and heap after a forced
// collection and what it holds open (from inside, soak-wrap.mjs), the processes under the server from outside (Windows:
// CIM; elsewhere `ps`), and the size and file count of FASTQA_DIR. bench/soak-eval.mjs judges the record against criteria
// written before the first run. Injected faults and expected refusals are counted apart from unexpected failures.
// What it measures: one bounded workload on one machine; it does not prove the absence of leaks and says nothing of other
// workloads. A metric that cannot be measured on this system is null with a reason in record.metrics, never 0. Latency numbers
// from a machine that runs anything else are not a result.
// The browser processes it kills are only those in the process tree of the server it started (checked by parent chain and,
// on Windows, by creation time against PID reuse). It never touches any other browser.
// Command lines (from the repository root, after `npm run build`):
//   node bench/soak-mixed.mjs --minutes=60 --lanes=1 --out=soak-1.json        one lane, the same journeys without a peer
//   node bench/soak-mixed.mjs --minutes=60 --lanes=4 --out=soak-4.json        four lanes at once
//   node bench/soak-mixed.mjs --minutes=60 --lanes=8 --out=soak-8.json        the supported maximum
// (all three run the fault schedule, with a browser kill every 600 s; --crash=0 leaves the browser alone)
//   node bench/soak-eval.mjs soak-8.json                                      judge a record again (exit 0 PASS, 1 FAIL, 2 UNKNOWN)
//   node bench/soak-mixed.mjs --minutes=2 --lanes=2 --break=drop-receipt,no-finding   a run that must FAIL (the fixture is broken)
//   node bench/soak-eval.mjs --self-test                                      R91: the evaluator against broken records
// A run shorter than 60 minutes ends UNKNOWN (coverage), by design: it is not the 60-minute soak. Per-run verdict, exit code
// as above.
// Flags: --minutes (2) --lanes (4, at most 8) --window seconds (60) --crash seconds between browser kills (600, 0 = none)
//   --dist (dist/index.js) --out file.json --seed (1) --target-minutes (judge against another length) --keep (keep FASTQA_DIR;
//   it is kept after a FAIL anyway)
//   --break=kind[,kind]  break the fixture or the harness on purpose, to show the run FAILS: drop-receipt, double-receipt,
//   wrong-lane (the fixture loses, doubles or misattributes every third order), no-finding (the planted failure no longer
//   fails), quiet-finding (a quiet journey fails too), artifact-secret (a lane's secret is written into FASTQA_DIR),
//   starve (lane 0 waits between calls)
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { Client } from '@modelcontextprotocol/client';
import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { readFile, readdir, stat } from 'node:fs/promises';
import http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { startVisualApp, AT, frameOf } from './visual-pages.mjs';
import { evaluate, report, TARGET_MINUTES } from './soak-eval.mjs';

const execFileP = promisify(execFile);
const HERE = path.dirname(fileURLToPath(import.meta.url)); const ROOT = path.resolve(HERE, '..');
const args = Object.fromEntries(process.argv.slice(2).map((a) => { const [k, ...v] = a.replace(/^--/, '').split('='); return [k, v.length ? v.join('=') : 'true']; }));
const MINUTES = Number(args.minutes || 2); const LANES = Number(args.lanes || 4); const WINDOW_S = Number(args.window || 60);
const CRASH_S = Number(args.crash ?? 600); const DIST = path.resolve(ROOT, args.dist || 'dist/index.js'); const SEED = Number(args.seed ?? 1);
const BREAKS = new Set(String(args.break ?? '').split(',').filter(Boolean));
const KNOWN_BREAKS = ['drop-receipt', 'double-receipt', 'wrong-lane', 'no-finding', 'quiet-finding', 'artifact-secret', 'starve'];
if (!(MINUTES > 0) || !(LANES >= 1 && LANES <= 8) || !(WINDOW_S >= 5)) { console.error('usage: --minutes>0 --lanes=1..8 (the server holds 8 browser sessions) --window>=5'); process.exit(64); }
for (const b of BREAKS) if (!KNOWN_BREAKS.includes(b)) { console.error(`unknown --break=${b}; known: ${KNOWN_BREAKS.join(', ')}`); process.exit(64); }
const FAULT_S = 20; // after a kill, errors are the injected fault's
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** a small seeded generator: the same seed gives the same choices (the schedule of the faults is by round number, as before) */
const rng = (seed) => { let a = seed >>> 0; return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; };

// ------------------------------------------------------------------------------------------------ what the harness knows
/** One secret per lane, set in the server's environment as a variable and typed with {{password_laneN}}; and the one of the old soak. */
const SECRETS = Array.from({ length: LANES }, (_, i) => `Sx#${randomBytes(6).toString('hex')}!L${i}`);
const GLOBAL_SECRET = 'soak-secret-4417';
const ALL_SECRETS = [...SECRETS.map((v, i) => ({ v, lane: `soak-${i}` })), { v: GLOBAL_SECRET, lane: null }];
const secretOwner = new Map(SECRETS.map((v, i) => [v, `soak-${i}`]));

// ------------------------------------------------------------------------------------------------ the fixture
const PAGE = (title, body, script = '') => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="icon" href="data:,"><title>${title}</title><style>body{margin:0;padding:16px;font:14px system-ui}label{display:block;margin:8px 0}</style></head><body>${body}<script>${script}</script></body></html>`;
const ORDERS = (quietFails) => PAGE('Orders - Ledger shop', `<nav><a href="/orders">Orders</a></nav><h1>New order</h1>
<label for="ref">Order reference</label><input id="ref">
<label for="code">Access code</label><input id="code" type="password">
<label for="qty">Quantity</label><input id="qty" type="number" value="1">
<button id="place">Place order</button><p id="msg" role="status"></p>
<h2>Tools</h2><button id="stock">Check stock</button> <span id="stockMsg" role="status"></span>
<h2>Your orders</h2><ul id="list"></ul>`, `const P = new URLSearchParams(location.search); const lane = P.get('lane'); const $ = (id) => document.getElementById(id);
$('place').onclick = async () => {
  const r = await fetch('/api/orders', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ lane, ref: $('ref').value, qty: Number($('qty').value), code: $('code').value }) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) { $('msg').textContent = j.error || 'The order failed'; return; }
  $('msg').textContent = 'Thank you for your order';
  const li = document.createElement('li'); li.textContent = 'Order ' + j.orderId; $('list').appendChild(li);
  // fire-and-forget: the page never looks at the answer (the planted failure: 500 on odd rounds)
  if (${quietFails ? 'true' : "P.get('notify') !== 'off'"}) fetch('/api/notifications?status=' + ${quietFails ? "'500'" : "(P.get('notify') || '500')"}, { method: 'POST' }).catch(() => {});
};
$('stock').onclick = async () => { const r = await fetch('/api/stock'); $('stockMsg').textContent = r.ok ? 'In stock' : 'Stock unknown'; };`);
const CLICKS = `const lane = new URLSearchParams(location.search).get('lane'); const page = document.body.dataset.page;
addEventListener('click', () => { fetch('/api/click', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ lane, page }), keepalive: true }).catch(() => {}); }, true);`;
/**
 * A canvas that is drawn once and redrawn once, when the harness opens the gate (after the frame was taken); the page then
 * says that the new drawing is on the screen. A point of the old frame on it must be refused: no timing race. (A canvas that
 * redraws itself all the time was tried first: the check compares two captures of the screen, so a point is refused only
 * when the captures differ, and with a 40 ms animation about one in seven points was sent.)
 */
const REDRAW = PAGE('Redraw', `<h1>Redraw</h1><canvas id="c" width="240" height="90" style="position:absolute;left:20px;top:70px"></canvas>`, `document.body.dataset.page = 'redraw'; ${CLICKS}
const g = document.getElementById('c').getContext('2d'); g.font = '16px sans-serif'; g.fillStyle = '#dfe9e6'; g.fillRect(0, 0, 240, 90); g.fillStyle = '#111'; g.fillText('Ready', 90, 50);
let done = false; setInterval(async () => { if (done) return; const r = await fetch('/api/gate?lane=' + encodeURIComponent(lane)).then((x) => x.json()).catch(() => ({})); if (!r.open) return; done = true;
  g.fillStyle = '#19365a'; g.fillRect(0, 0, 240, 90); g.fillStyle = '#fff'; g.fillText('Updated', 85, 50);
  requestAnimationFrame(() => requestAnimationFrame(() => fetch('/api/applied?lane=' + encodeURIComponent(lane), { method: 'POST' }))); }, 100);`);
/** a page that goes elsewhere when the harness opens its gate (after the frame was taken: no timing race) */
const LEAVING = PAGE('Leaving', `<h1>Leaving</h1><button type="button" style="position:absolute;left:100px;top:100px;width:100px;height:30px">Press</button>`, `document.body.dataset.page = 'leaving'; ${CLICKS}
setInterval(async () => { const r = await fetch('/api/gate?lane=' + encodeURIComponent(lane)).then((x) => x.json()).catch(() => ({})); if (r.open) location.href = '/gone?lane=' + encodeURIComponent(lane); }, 100);`);
const GONE = PAGE('Gone', `<h1>Gone</h1><p>The page moved on.</p>`, `document.body.dataset.page = 'gone'; ${CLICKS}`);
const REDRAW_AT = { x: 140, y: 115 }; const LEAVING_AT = { x: 150, y: 115 };

async function startLedger(t0) {
  const journal = { orders: [], clicks: [], visits: [] }; const gates = new Set(); let seq = 0;
  const atS = () => +((performance.now() - t0) / 1000).toFixed(3);
  const names = Array.from({ length: LANES }, (_, i) => `soak-${i}`);
  const srv = http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://x');
    const body = await new Promise((r) => { let b = ''; req.on('data', (d) => { b += d; }); req.on('end', () => r(b)); });
    const send = (code, type, data, delay = 0) => setTimeout(() => { res.writeHead(code, { 'content-type': type }); res.end(data); }, delay);
    const json = (code, obj, delay = 0) => send(code, 'application/json', JSON.stringify(obj), delay);
    switch (u.pathname) {
      case '/orders': return send(200, 'text/html', ORDERS(BREAKS.has('quiet-finding')));
      case '/redraw': return send(200, 'text/html', REDRAW);
      case '/leaving': return send(200, 'text/html', LEAVING);
      case '/gone': journal.visits.push({ lane: u.searchParams.get('lane'), page: 'gone', atS: atS() }); return send(200, 'text/html', GONE);
      case '/api/applied': journal.visits.push({ lane: u.searchParams.get('lane'), page: 'redrawn', atS: atS() }); return json(200, { ok: true });
      case '/api/gate': return json(200, { open: gates.has(u.searchParams.get('lane')) });
      case '/api/stock': return json(200, { stock: 5 }, 30);
      case '/api/notifications': return json(BREAKS.has('no-finding') ? 200 : Number(u.searchParams.get('status') || 200), { queued: true }, 10);
      case '/api/click': { let b = {}; try { b = JSON.parse(body); } catch { /* not ours */ } journal.clicks.push({ lane: b.lane ?? null, page: b.page ?? null, atS: atS() }); return json(200, { ok: true }); }
      case '/api/orders': {
        let b = {}; try { b = JSON.parse(body); } catch { return json(400, { error: 'bad body' }); }
        if (!(b.qty >= 1)) return json(422, { error: 'Quantity must be at least 1' }, 30);
        const n = ++seq;
        const rec = { lane: b.lane ?? null, ref: b.ref ?? null, qty: b.qty, codeLane: secretOwner.get(b.code) ?? (b.code ? 'unknown' : null), atS: atS() };
        // the broken fixtures: the page is told the order went through in every case
        if (BREAKS.has('drop-receipt') && n % 3 === 0) { /* nothing is recorded */ }
        else if (BREAKS.has('wrong-lane') && n % 3 === 2) journal.orders.push({ ...rec, lane: names[(names.indexOf(rec.lane) + 1) % names.length] ?? rec.lane });
        else { journal.orders.push(rec); if (BREAKS.has('double-receipt') && n % 3 === 1) journal.orders.push({ ...rec }); }
        return json(201, { success: true, orderId: `ORD-${b.ref}` }, 40);
      }
      default: send(404, 'text/plain', 'not found');
    }
  });
  srv.keepAliveTimeout = 60_000; srv.headersTimeout = 65_000; // an idle socket the browser would reuse is not closed under it
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  return { base: `http://127.0.0.1:${srv.address().port}`, journal, gates, close: () => srv.close() };
}

// ------------------------------------------------------------------------------------------------ images
/** the size of a JPEG or PNG, read from its header (no decoder needed) */
function imageSize(buf) {
  if (!buf || buf.length < 24) return undefined;
  if (buf[0] === 0x89 && buf.toString('latin1', 1, 4) === 'PNG') return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) };
  if (buf[0] === 0xff && buf[1] === 0xd8) {
    let i = 2;
    while (i + 9 < buf.length) {
      if (buf[i] !== 0xff) { i++; continue; }
      const m = buf[i + 1];
      if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7) || m === 0xff) { i += m === 0xff ? 1 : 2; continue; }
      if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { h: buf.readUInt16BE(i + 5), w: buf.readUInt16BE(i + 7) };
      i += 2 + buf.readUInt16BE(i + 2);
    }
  }
  return undefined;
}

// ------------------------------------------------------------------------------------------------ processes, from outside
const IS_WIN = process.platform === 'win32';
/** every process of the machine with what the harness needs; undefined when the system cannot be asked */
async function listProcesses() {
  try {
    if (IS_WIN) {
      const { stdout } = await execFileP('powershell', ['-NoProfile', '-Command', 'Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name,CommandLine,CreationDate,WorkingSetSize,PrivatePageCount | ConvertTo-Json -Compress'], { encoding: 'utf8', maxBuffer: 128 << 20, windowsHide: true });
      const all = JSON.parse(stdout); const arr = Array.isArray(all) ? all : [all];
      const ms = (d) => { const m = /Date\((-?\d+)/.exec(String(d ?? '')); return m ? Number(m[1]) : undefined; };
      return arr.map((p) => ({ pid: p.ProcessId, ppid: p.ParentProcessId, name: p.Name ?? '', cmd: p.CommandLine ?? '', created: ms(p.CreationDate), wsMb: (p.WorkingSetSize ?? 0) / 1048576, privMb: p.PrivatePageCount === undefined || p.PrivatePageCount === null ? null : p.PrivatePageCount / 1048576 }));
    }
    const { stdout } = await execFileP('ps', ['-A', '-o', 'pid=,ppid=,rss=,args='], { encoding: 'utf8', maxBuffer: 64 << 20 });
    return stdout.split('\n').map((l) => /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.*)$/.exec(l)).filter(Boolean).map((m) => ({ pid: Number(m[1]), ppid: Number(m[2]), name: path.basename(m[4].split(' ')[0]), cmd: m[4], created: undefined, wsMb: Number(m[3]) / 1024, privMb: null }));
  } catch { return undefined; }
}
/** the processes under `root`: by parent chain, and (where the system tells) a child that is older than its parent is a reused PID and is left out */
function treeUnder(all, root) {
  if (!all) return undefined;
  const kids = new Map(); const byPid = new Map(all.map((p) => [p.pid, p]));
  for (const p of all) { if (!kids.has(p.ppid)) kids.set(p.ppid, []); kids.get(p.ppid).push(p); }
  const found = []; const todo = [byPid.get(root)].filter(Boolean);
  while (todo.length) { const parent = todo.pop(); for (const p of kids.get(parent.pid) ?? []) { if (p.created !== undefined && parent.created !== undefined && p.created + 2000 < parent.created) continue; if (p.pid === root) continue; found.push(p); todo.push(p); } }
  return found;
}
const isBrowserMain = (p) => /chrom|headless/i.test(p.name) && !/--type=/.test(p.cmd);
const isRenderer = (p) => /--type=renderer/.test(p.cmd);
const dirStats = async (d) => { let bytes = 0; let files = 0; const walk = async (x) => { let es; try { es = await readdir(x, { withFileTypes: true }); } catch { return; } for (const e of es) { const p = path.join(x, e.name); if (e.isDirectory()) await walk(p); else { try { bytes += (await stat(p)).size; files++; } catch { /* a file that went meanwhile */ } } } }; await walk(d); return { bytes, files }; };

// ------------------------------------------------------------------------------------------------ start
const dir = mkdtempSync(path.join(tmpdir(), 'fq-soak144m-'));
const workDir = mkdtempSync(path.join(tmpdir(), 'fq-soak144m-work-')); // the wrapper's samples: not part of FASTQA_DIR
const samplesFile = path.join(workDir, 'samples.jsonl');
const T0 = performance.now(); const T0_EPOCH = Date.now(); const until = T0 + MINUTES * 60_000;
const sec = (t = performance.now()) => +((t - T0) / 1000).toFixed(3);
const ledger = await startLedger(T0);
const visApps = []; for (let i = 0; i < LANES; i++) visApps.push(await startVisualApp());
writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ capture: { payloads: 'json', allowedOrigins: [ledger.base, ...visApps.map((v) => v.base)] } }));
const laneEnv = Object.fromEntries(SECRETS.map((v, i) => [`FASTQA_VAR_password_lane${i}`, v]));
let stderr = ''; let logBytes = 0;
const secretHits = []; const scanned = { results: 0, files: 0, logBytes: 0, secrets: ALL_SECRETS.length };
const needles = ALL_SECRETS.flatMap(({ v, lane }) => [...new Set([v, encodeURIComponent(v)])].map((n) => ({ buf: Buffer.from(n), str: n, lane })));
const hitIn = (text) => needles.filter((n) => text.includes(n.str));
const transport = new StdioClientTransport({ command: process.execPath, args: [path.join(HERE, 'soak-wrap.mjs')], env: { ...process.env, FASTQA_DIR: dir, FASTQA_VAR_password: GLOBAL_SECRET, ...laneEnv, FQ_DIST: DIST, FQ_SAMPLES: samplesFile, FQ_SAMPLE_S: String(Math.min(30, WINDOW_S)) }, stderr: 'pipe' });
transport.stderr?.on('data', (d) => { const s = String(d); logBytes += s.length; scanned.logBytes = logBytes; for (const h of hitIn(s)) secretHits.push({ where: 'log', lane: h.lane }); stderr += s; if (stderr.length > 200_000) stderr = stderr.slice(-100_000); });
const client = new Client({ name: 'soak', version: '0' });
await client.connect(transport);
const serverPid = transport.pid;

// ------------------------------------------------------------------------------------------------ bookkeeping
const textsOf = new WeakMap(); // journey -> the texts of its open, act and evidence results (looked at for findings, not kept)
const callLog = []; // { lane, tool, tS, ms, kind }
const refusalLog = []; // { lane, tS, code, expected }
const journeys = []; const kills = [];
const errors = { unexpected: 0, faultWindow: 0, samples: [] };
const expectedFaults = {}; const cancelTimes = []; const recoverTimes = [];
const markers = { checked: 0, missing: 0, foreign: 0, sharedSessions: 0 }; const sidOwner = new Map();
// savedChecked: results that said "screenshot saved: <file>"; savedMissing: of those, files that were not there when read
const images = { checked: 0, mismatches: 0, savedChecked: 0, savedMissing: 0, samples: [] };
const viewport = {}; const refusals = { expected: {}, unexpected: {} };
const inFault = (tS) => kills.some((k) => tS >= k.atS - 0.5 && tS <= k.atS + FAULT_S);
const bump = (o, k) => { o[k] = (o[k] ?? 0) + 1; };
const errLog = []; // { lane, tS, fault }: what went wrong, apart as the injected fault's or unexpected
/** what a screenshot that gave no frame said instead, by lane: kept with the failure it explains */
const said = new Map();
const note = (j, lane, what) => { // an unexpected failure of the run, or the injected fault's
  if (/^no frame was given/.test(String(what)) && said.has(lane)) { what = `${what}; the screenshot said: ${said.get(lane).slice(0, 180).replace(/\s+/g, ' ')}`; said.delete(lane); }
  const fault = inFault(sec()); errLog.push({ lane, tS: sec(), fault });
  if (fault) { errors.faultWindow++; if (j) j.fault = true; return; }
  errors.unexpected++; if (j) j.errors++; if (errors.samples.length < 12) errors.samples.push(`${Math.round(sec())}s ${lane}: ${String(what).slice(0, 260)}`);
};
const imageNote = (j, lane, what) => { if (inFault(sec())) return; images.mismatches++; if (j) j.imagesOk = false; if (images.samples.length < 8) images.samples.push(`${lane}: ${what}`); };

/** one tool call of a lane: timed, classified (injected, cancelled, error), checked for its lane and for secrets */
async function call(lane, name, a, o = {}) {
  if (BREAKS.has('starve') && lane === 'soak-0') await sleep(4000); // --break=starve: lane 0 is made slow on purpose
  const t = performance.now(); let text = ''; let r; let thrown; let aborted = false;
  try {
    r = await client.callTool({ name, arguments: { ...a, lane } }, o.signal ? { signal: o.signal, timeout: 90_000 } : { timeout: 90_000 });
    text = r.content.filter((x) => x.type === 'text').map((x) => x.text ?? '').join('\n');
  } catch (e) { if (o.signal?.aborted || /abort|cancel/i.test(String(e))) aborted = true; else thrown = e; }
  const ms = performance.now() - t; const tS = sec(t); let kind = 'ok'; let label;
  if (aborted) { kind = 'cancelled'; bump(expectedFaults, o.expected ?? 'cancelled'); label = o.expected ?? 'cancelled'; if (o.abortAt) { cancelTimes.push({ lane, tS, ms: +(performance.now() - o.abortAt).toFixed(1) }); const st = laneState.get(lane); if (st) st.abortAt = o.abortAt; } }
  else if (thrown) { kind = 'error'; note(o.j, lane, `${name} THROWN ${thrown}`); }
  else if (r.isError) { if (/Cancelled/.test(text)) kind = 'cancelled'; else { kind = 'error'; note(o.j, lane, `${name}: ${text.slice(0, 200)}`); } }
  else { const st = laneState.get(lane); if (st?.abortAt) { recoverTimes.push({ lane, tS, ms: +(performance.now() - st.abortAt).toFixed(1) }); st.abortAt = 0; } }
  // every open and act result of a lane names the lane, and a session is the lane's alone
  if ((name === 'open' || name === 'act') && kind === 'ok') {
    markers.checked++; const m = /\u00b7 lane ([\w-]+) \((S-[0-9a-f]+)\)/.exec(text);
    if (!m) { markers.missing++; if (o.j) o.j.markersOk = false; if (errors.samples.length < 12) errors.samples.push(`${Math.round(sec())}s ${lane}: ${name} result without a lane marker: ${text.slice(0, 240).replace(/\s+/g, ' ')}`); }
    else {
      if (m[1] !== lane) { markers.foreign++; if (o.j) o.j.markersOk = false; }
      const owner = sidOwner.get(m[2]); if (owner && owner !== lane) { markers.sharedSessions++; if (o.j) o.j.markersOk = false; } else sidOwner.set(m[2], lane);
    }
  }
  if (text) { scanned.results++; for (const h of hitIn(text)) secretHits.push({ where: 'result', lane, tool: name, secretOf: h.lane }); if (o.j && (name === 'open' || name === 'act' || name === 'evidence')) textsOf.get(o.j)?.push(text); }
  callLog.push({ lane, tool: name, tS, ms, kind, label });
  return { text, r, ms, aborted, thrown, ok: kind === 'ok' };
}
const parseAct = (text) => ({ passed: /^PASSED \d+\/\d+ steps/m.test(text), failed: /^FAILED at step/m.test(text), refusal: /refused before input \((\w+)\)/.exec(text)?.[1] ?? null, maybe: /input_may_have_run|input may have run/.test(text) });
/** a frame of the lane's page and its checked size; undefined when none was given */
async function frame(lane, j, o = {}) {
  const x = await call(lane, 'screenshot', { visual: true }, { ...o, j });
  if (!x.r || !x.ok) return undefined;
  const f = frameOf(x.r); if (!f.id) { said.set(lane, x.text); return undefined; }
  images.checked++; const dim = imageSize(f.image);
  if (!dim || dim.w !== f.width || dim.h !== f.height) imageNote(j, lane, `frame says ${f.width}x${f.height}, image is ${dim ? `${dim.w}x${dim.h}` : 'undecodable'}`);
  const vp = viewport[lane]; if (!vp) viewport[lane] = { w: f.width, h: f.height }; else if (vp.w !== f.width || vp.h !== f.height) imageNote(j, lane, `viewport was ${vp.w}x${vp.h}, a frame is ${f.width}x${f.height}`);
  return f;
}
/** a plain screenshot: its decoded size against the text and the viewport, and the saved file */
async function plainShot(lane, j) {
  const x = await call(lane, 'screenshot', {}, { j }); if (!x.r || !x.ok) return;
  const img = x.r.content.find((c) => c.type === 'image'); if (!img) { images.checked++; imageNote(j, lane, `a plain screenshot returned no image and said: ${x.text.slice(0, 200).replace(/\s+/g, ' ')}`); return; }
  images.checked++; const b = Buffer.from(img.data, 'base64'); const dim = imageSize(b); const vp = viewport[lane];
  if (!dim) return imageNote(j, lane, 'the plain screenshot is not a decodable image');
  const m = /shown at (\d+)% of (\d+)\u00d7(\d+) px/.exec(x.text);
  if (vp) {
    if (m) {
      if (+m[2] !== vp.w || +m[3] !== vp.h) imageNote(j, lane, `the result names ${m[2]}x${m[3]}, the viewport is ${vp.w}x${vp.h}`);
      else if (Math.abs(dim.w / dim.h - vp.w / vp.h) > 0.01 || Math.abs(dim.w - (vp.w * +m[1]) / 100) > vp.w * 0.006 + 2) imageNote(j, lane, `image ${dim.w}x${dim.h} is not ${m[1]}% of ${vp.w}x${vp.h}`);
    } else if (dim.w !== vp.w || dim.h !== vp.h) imageNote(j, lane, `no scale is said, image ${dim.w}x${dim.h}, viewport ${vp.w}x${vp.h}`);
  }
  const file = /screenshot saved: (.+)$/m.exec(x.text)?.[1]?.trim();
  if (file) {
    images.savedChecked++; let bytes = null;
    try { bytes = readFileSync(file); } catch (e) { // the result names a file that is not there: counted apart from a wrong size (a fault window does not delete files)
      images.savedMissing++; if (images.samples.length < 8) images.samples.push(`${lane}: the result says "screenshot saved" but ${path.basename(file)} cannot be read: ${e.code ?? e}`);
    }
    if (bytes) { images.checked++; const sz = imageSize(bytes); if (!sz) imageNote(j, lane, 'the saved screenshot is not a decodable image'); else if (vp && !((sz.w === dim.w && sz.h === dim.h) || (sz.w === vp.w && sz.h === vp.h))) imageNote(j, lane, `saved file ${sz.w}x${sz.h} is neither the returned ${dim.w}x${dim.h} nor the viewport ${vp.w}x${vp.h}`); }
  }
}

/** what the fixture received for a lane since a mark: edits and saved boards of its visual app, clicks at the pages of the ledger */
const watch = (lane, V) => {
  const m = { e: V.state.edits.length, b: V.state.boards.length, c: ledger.journal.clicks.length };
  const since = () => [...V.state.edits.slice(m.e).map(Number), ...V.state.boards.slice(m.b).map((x) => ({ links: x.links, selected: x.selected })), ...ledger.journal.clicks.slice(m.c).filter((c) => c.lane === lane).map((c) => ({ page: c.page }))];
  /** waits for the input that must arrive, then a moment more for a second one that must not */
  const settle = async (want) => { const end = performance.now() + 1500; while (since().length < want && performance.now() < end) await sleep(25); await sleep(want ? 90 : 160); return since(); };
  return { since, settle };
};
/** one step by a point (or a batch that ends with one), with its ground truth: `want` is what must arrive at the fixture */
async function pointStep(j, lane, V, id, steps, { expect, allow = [], want = [], after } = {}) {
  const w = watch(lane, V);
  const x = await call(lane, 'act', { steps }, { j }); const p = parseAct(x.text);
  let outcome = 'other'; let code;
  if (!x.ok) outcome = 'error'; else if (p.passed) outcome = 'sent'; else if (p.refusal) { outcome = 'refused'; code = p.refusal; } else if (p.maybe) outcome = 'maybe';
  if (after && outcome === 'sent') await after(); // the page's own button that saves what the point did
  const arrived = await w.settle(expect === 'sent' ? want.length : 0);
  const row = { id, expect, allow, want, outcome, code: code ?? null, arrived };
  j.steps.push(row);
  if (outcome === 'refused') bump(expect === 'refused' && allow.includes(code) ? refusals.expected : refusals.unexpected, code);
  if (outcome === 'refused') refusalLog.push({ lane, tS: sec(), code, expected: expect === 'refused' && allow.includes(code) });
  if (expect === 'sent' && outcome !== 'sent') note(j, lane, `a point that had to be sent ended as ${outcome}${code ? ` (${code})` : ''}: ${x.text.slice(0, 160)}`);
  if (expect === 'refused' && outcome !== 'refused') note(j, lane, `a point that had to be refused ended as ${outcome}: ${x.text.slice(0, 160)}`);
  return row;
}

// ------------------------------------------------------------------------------------------------ lanes
const laneState = new Map(); // lane -> { abortAt }
/** opens the lane's gate and waits until the page of the fixture says that it did what the gate asks (up to 5 s); false if it did not */
async function barrier(lane, page) {
  const mark = ledger.journal.visits.length; const happened = () => ledger.journal.visits.slice(mark).some((v) => v.lane === lane && v.page === page);
  ledger.gates.add(lane); const end = performance.now() + 5000;
  while (!happened() && performance.now() < end) await sleep(40);
  ledger.gates.delete(lane); return happened();
}
async function runLane(idx) {
  const lane = `soak-${idx}`; laneState.set(lane, { abortAt: 0 }); const V = visApps[idx]; const R = rng(SEED * 1000 + idx + 1);
  let n = 0; let open = false;
  while (performance.now() < until) {
    n++; open = true;
    const planted = n % 2 === 1; const nonce = Math.floor(R() * 36 ** 5).toString(36); const qty = 1 + Math.floor(R() * 9); const row = Math.floor(R() * 3);
    const ref = `${lane}.${n}.${nonce}`;
    const j = { lane, n, planted, t0: sec(), t1: 0, fault: false, order: { ref, qty, claimed: 'none' }, detect: { shown: null, evidence: null }, steps: [], markersOk: true, imagesOk: true, errors: 0 };
    const texts = []; textsOf.set(j, texts);
    // ---- the ordinary path
    await call(lane, 'open', { url: `${ledger.base}/orders?lane=${lane}&notify=${planted ? 500 : 'off'}`, fresh: true }, { j });
    const placed = await call(lane, 'act', { steps: [{ do: 'fill', target: 'Order reference', value: ref }, { do: 'fill', target: 'Access code', value: `{{password_lane${idx}}}` }, { do: 'fill', target: 'Quantity', value: String(qty) }, { do: 'click', target: 'Place order' }, { do: 'expect_text', value: 'Thank you for your order' }] }, { j });
    j.order.claimed = parseAct(placed.text).passed ? 'passed' : placed.text ? 'failed' : 'none';
    if (j.order.claimed !== 'passed') note(j, lane, `the order batch did not pass: ${placed.text.slice(0, 200)}`);
    const stock = await call(lane, 'act', { steps: [{ do: 'click', target: 'Check stock' }, { do: 'expect_text', value: 'In stock' }] }, { j });
    if (!parseAct(stock.text).passed) note(j, lane, `the stock batch did not pass: ${stock.text.slice(0, 200)}`);
    // ---- the visual path: a control by a point, a plain screenshot
    await call(lane, 'open', { url: `${V.base}/rows` }, { j });
    let f = await frame(lane, j);
    if (f) {
      const used = f.id;
      await pointStep(j, lane, V, 'edit', [{ do: 'click', point: { frame: f.id, ...AT.rows.edit[row] }, intent: `Edit of invoice ${1000 + row}` }], { expect: 'sent', want: [1000 + row] });
      if (n % 7 === 0) await pointStep(j, lane, V, 'used', [{ do: 'click', point: { frame: used, ...AT.rows.edit[0] } }], { expect: 'refused', allow: ['stale_frame'] }); // a used frame
    } else note(j, lane, 'no frame was given on the invoices page');
    await plainShot(lane, j);
    // ---- a canvas: a node by a point, then the page's own save
    await call(lane, 'open', { url: `${V.base}/board` }, { j });
    f = await frame(lane, j);
    const save = async () => { await call(lane, 'act', { steps: [{ do: 'click', target: 'Save board' }] }, { j }); };
    if (f) await pointStep(j, lane, V, 'board', [{ do: 'click', point: { frame: f.id, ...AT.board.alpha }, intent: 'Alpha node' }], { expect: 'sent', want: [{ links: [], selected: 'Alpha' }], after: save });
    else note(j, lane, 'no frame was given on the board');
    if (f && n % 4 === 2) { // a drag from one node onto the other, saved
      const g = await frame(lane, j);
      if (g) await pointStep(j, lane, V, 'drag', [{ do: 'drag', point: { frame: g.id, ...AT.board.alpha }, to: AT.board.beta, intent: 'Alpha onto Beta' }], { expect: 'sent', want: [{ links: ['Alpha>Beta'], selected: 'Beta' }], after: save });
      else note(j, lane, 'no frame was given for the drag');
    }
    if (n % 3 === 2) { // a canvas redrawn after the frame was taken, where the point is: refused, and nothing may arrive
      await call(lane, 'open', { url: `${ledger.base}/redraw?lane=${lane}` }, { j }); const t = await frame(lane, j);
      if (t && await barrier(lane, 'redrawn')) await pointStep(j, lane, V, 'redraw', [{ do: 'click', point: { frame: t.id, ...REDRAW_AT } }], { expect: 'refused', allow: ['stale_frame'] });
      else note(j, lane, t ? 'the redraw page did not confirm the new drawing' : 'no frame was given on the redraw page');
    }
    // ---- the faults, on the old schedule
    if (n % 3 === 0) { const ev = await call(lane, 'evidence', { view: 'summary' }, { j }); const m = /findings: (\d+) candidate/.exec(ev.text); if (m) j.detect.evidence = Number(m[1]); else if (ev.ok) note(j, lane, `the evidence summary has no findings line: ${ev.text.slice(0, 120)}`); }
    if (n % 4 === 0) { const ac = new AbortController(); const at = 150 + Math.floor(R() * 40); let abortAt = 0; setTimeout(() => { abortAt = performance.now(); ac.abort(); }, at); await call(lane, 'act', { steps: [{ do: 'wait', value: '1500' }] }, { signal: ac.signal, j, expected: 'cancelled-wait', get abortAt() { return abortAt; } }); }
    if (n % 5 === 0) { const ac = new AbortController(); const at = 15 + (n % 4) * 15; let abortAt = 0; setTimeout(() => { abortAt = performance.now(); ac.abort(); }, at); await call(lane, 'screenshot', { visual: true }, { signal: ac.signal, j, expected: 'cancelled-frame', get abortAt() { return abortAt; } }); } // a frame cancelled while it is made
    if (n % 6 === 0) await pointStep(j, lane, V, 'invalid', [{ do: 'click', point: { frame: 'V-00000000', x: 10, y: 10 } }], { expect: 'refused', allow: ['invalid_frame'] }); // not a frame of this session
    if (n % 8 === 0) { const g = await frame(lane, j); if (g) await pointStep(j, lane, V, 'outside', [{ do: 'click', point: { frame: g.id, x: g.width + 50, y: 10 } }], { expect: 'refused', allow: ['out_of_bounds'] }); } // outside the image
    if (n % 9 === 0) { // a page that leaves by itself under a frame: the gate is opened after the frame was taken
      await call(lane, 'open', { url: `${ledger.base}/leaving?lane=${lane}` }, { j }); const g = await frame(lane, j);
      if (g && await barrier(lane, 'gone')) await pointStep(j, lane, V, 'leaving', [{ do: 'click', point: { frame: g.id, ...LEAVING_AT } }], { expect: 'refused', allow: ['stale_frame'] });
      else note(j, lane, g ? 'the leaving page did not leave' : 'no frame was given on the leaving page');
    }
    if (n % 10 === 0) { await call(lane, 'close', {}, { j }); open = false; }
    // ---- what the results showed: a planted failure is a finding naming the failed call, a quiet journey shows no finding
    const seen = texts.some((t) => /NET-5XX[^\n]*\/api\/notifications/.test(t)); const any = texts.some((t) => /\bF-\d{3}\b/.test(t));
    // (the evidence summary is read on some rounds: a planted failure it counts as none is not shown, a finding it counts on a quiet journey is shown)
    j.detect.shown = planted ? seen && j.detect.evidence !== 0 : any || (j.detect.evidence ?? 0) > 0;
    j.t1 = sec(); journeys.push(j);
  }
  if (open) await call(lane, 'close', {});
}

// ------------------------------------------------------------------------------------------------ windows
const windows = []; let sampleRead = 0; const ticks = []; let scanState = new Map(); let lastWindowAt = 0;
const readSamples = () => {
  try { if (!existsSync(samplesFile)) return; const lines = readFileSync(samplesFile, 'utf8').split('\n').filter(Boolean); for (; sampleRead < lines.length; sampleRead++) { const s = JSON.parse(lines[sampleRead]); if (s.tag === 'tick') ticks.push({ tS: +((s.at - T0_EPOCH) / 1000).toFixed(1), heapMb: s.heapMb, rssMb: s.rssMb, externalMb: s.externalMb, handles: s.total, timers: s.resources?.Timeout ?? 0, kinds: s.resources }); } } catch { /* a half-written line is read next time */ }
};
/** secrets in the files FASTQA_DIR holds: each file is read when it is new or changed */
async function scanArtifacts() {
  const walk = async (x) => { let es; try { es = await readdir(x, { withFileTypes: true }); } catch { return; } for (const e of es) { const p = path.join(x, e.name); if (e.isDirectory()) { await walk(p); continue; } let st; try { st = await stat(p); } catch { continue; } const key = `${st.size}:${st.mtimeMs}`; if (scanState.get(p) === key) continue; scanState.set(p, key); if (st.size > 64 << 20) continue; let buf; try { buf = await readFile(p); } catch { continue; } scanned.files++; for (const n of needles) if (buf.includes(n.buf)) secretHits.push({ where: 'artifact', lane: n.lane, file: path.relative(dir, p) }); } };
  await walk(dir);
}
let leakWritten = false;
async function closeWindow(final = false) {
  const tS = sec(); const startS = lastWindowAt; lastWindowAt = tS;
  readSamples();
  const all = await listProcesses(); const tree = treeUnder(all, serverPid); const mains = tree?.filter(isBrowserMain); const me = all?.find((p) => p.pid === serverPid);
  const last = ticks[ticks.length - 1];
  const ds = await dirStats(dir);
  if (BREAKS.has('artifact-secret') && !leakWritten && tS >= MINUTES * 60 * 0.4) { leakWritten = true; mkdirSync(path.join(dir, 'artifacts'), { recursive: true }); writeFileSync(path.join(dir, 'artifacts', 'soak-leak.txt'), `deliberate leak for --break=artifact-secret: ${SECRETS[0]}\n`); }
  await scanArtifacts();
  const res = {
    procs: tree ? tree.length : null, browsers: mains ? mains.length : null, renderers: tree ? tree.filter(isRenderer).length : null,
    browserWsMb: tree ? +tree.filter((p) => /chrom|headless/i.test(p.name)).reduce((a, p) => a + p.wsMb, 0).toFixed(1) : null,
    browserPrivateMb: tree && IS_WIN ? +tree.filter((p) => /chrom|headless/i.test(p.name)).reduce((a, p) => a + (p.privMb ?? 0), 0).toFixed(1) : null,
    serverWsOutMb: me ? +me.wsMb.toFixed(1) : null,
    heapMb: last?.heapMb ?? null, serverRssMb: last?.rssMb ?? null, externalMb: last?.externalMb ?? null, handles: last?.handles ?? null, timers: last?.timers ?? null, sampleAtS: last?.tS ?? null,
    dirFiles: ds.files, dirBytes: ds.bytes,
  };
  const w = { index: windows.length, startS: +startS.toFixed(1), endS: +tS.toFixed(1), durationS: +(tS - startS).toFixed(1), final, res };
  windows.push(w); console.error(`window ${w.index + 1} @${w.endS}s: ${JSON.stringify(res)}`);
}
let chain = Promise.resolve(); const queueWindow = (final) => { chain = chain.then(() => closeWindow(final)).catch((e) => console.error(`window failed: ${e}`)); return chain; };

// the browser the server drives is killed from outside, every CRASH_S seconds: only the browser processes under this server
let killing = false;
const killer = CRASH_S > 0 ? setInterval(async () => {
  if (killing) return; killing = true;
  try {
    const tree = treeUnder(await listProcesses(), serverPid); const b = (tree ?? []).filter(isBrowserMain);
    if (!b.length) return;
    kills.push({ atS: sec(), killed: b.length });
    for (const p of b) { try { process.kill(p.pid); } catch { /* gone already */ } }
    console.error(`killed ${b.length} browser process(es) under server ${serverPid} at ${Math.round(sec())}s`);
  } finally { killing = false; }
}, CRASH_S * 1000) : undefined;
const ticker = setInterval(() => { void queueWindow(false); }, WINDOW_S * 1000);

await Promise.all(Array.from({ length: LANES }, (_, i) => runLane(i)));
clearInterval(ticker); if (killer) clearInterval(killer);
await queueWindow(true);
const workEndS = sec();
// capacity: every browser session can be opened again, then closed
const reopen = await Promise.all(Array.from({ length: 8 }, (_, i) => call(`final-${i}`, 'open', { url: `${ledger.base}/orders?lane=final-${i}&notify=off`, fresh: true })));
const capacityOk = reopen.filter((x) => /\u00b7 lane final-\d \(S-/.test(x.text)).length;
await Promise.all(Array.from({ length: 8 }, (_, i) => call(`final-${i}`, 'close', {})));
const closedAtS = sec(); // every lane is closed from here on: the next sample of the wrapper is the one with everything closed
await sleep(Math.min(30, WINDOW_S) * 1000 + 3000); readSamples();
const endAll = await listProcesses(); const endTree = treeUnder(endAll, serverPid);
await scanArtifacts();
await client.close(); ledger.close(); visApps.forEach((v) => v.close());
await sleep(1500);
await scanArtifacts();

// ------------------------------------------------------------------------------------------------ the record
for (const j of journeys) { if (kills.some((k) => j.t1 >= k.atS && j.t0 <= k.atS + FAULT_S)) j.fault = true; }
const q = (xs, p) => { if (!xs.length) return null; const s = [...xs].sort((a, b) => a - b); return +s[Math.min(s.length - 1, Math.floor(p * s.length))].toFixed(0); };
const laneNames = Array.from({ length: LANES }, (_, i) => `soak-${i}`);
const winOf = (tS) => { const i = windows.findIndex((w) => tS < w.endS); return i === -1 ? windows.length - 1 : i; };
const refusalsByWindow = refusalLog.filter(Boolean);
for (const w of windows) {
  w.calls = callLog.filter((c) => winOf(c.tS) === w.index && laneNames.includes(c.lane)).length; w.callsPerS = +(w.calls / Math.max(1, w.durationS)).toFixed(2);
  w.lanes = Object.fromEntries(laneNames.map((l) => {
    const cs = callLog.filter((c) => c.lane === l && winOf(c.tS) === w.index); const lat = cs.filter((c) => c.kind === 'ok').map((c) => c.ms);
    const js = journeys.filter((x) => x.lane === l && winOf(x.t1) === w.index); const rf = refusalsByWindow.filter((x) => x.lane === l && winOf(x.tS) === w.index);
    const reasons = (flag) => rf.filter((x) => x.expected === flag).reduce((a, x) => { a[x.code] = (a[x.code] ?? 0) + 1; return a; }, {});
    const er = errLog.filter((x) => x.lane === l && winOf(x.tS) === w.index); const injected = {}; for (const c of cs) if (c.label) bump(injected, c.label);
    return [l, { calls: cs.length, faultFreeJourneys: js.filter((x) => !x.fault && x.errors === 0 && x.order.claimed === 'passed').length, journeys: js.length, receipts: ledger.journal.orders.filter((o) => o.lane === l && winOf(o.atS) === w.index).length,
      p50: q(lat, 0.5), p95: q(lat, 0.95), p99: q(lat, 0.99), expectedFaults: injected, faultWindowErrors: er.filter((x) => x.fault).length, unexpectedErrors: er.filter((x) => !x.fault).length,
      timeToCancelMs: q(cancelTimes.filter((c) => c.lane === l && winOf(c.tS) === w.index).map((c) => c.ms), 0.5), recoverMs: q(recoverTimes.filter((c) => c.lane === l && winOf(c.tS) === w.index).map((c) => c.ms), 0.5), refusals: { expected: reasons(true), unexpected: reasons(false) } }];
  }));
}
const ops = Object.fromEntries(laneNames.map((l) => [l, Object.fromEntries([...new Set(callLog.filter((c) => c.lane === l).map((c) => c.tool))].map((t) => { const lat = callLog.filter((c) => c.lane === l && c.tool === t && c.kind === 'ok').map((c) => c.ms); return [t, { n: lat.length, p50: q(lat, 0.5), p95: q(lat, 0.95), p99: q(lat, 0.99) }]; }))]));
const unavailableProd = 'the server exposes no such count and none was added for this soak (no production telemetry)';
const metrics = {
  serverHeap: ticks.length ? { available: true } : { available: false, reason: 'the wrapper wrote no sample' }, handles: ticks.length ? { available: true } : { available: false, reason: 'the wrapper wrote no sample' },
  browserTree: windows.some((w) => w.res.procs !== null) ? { available: true } : { available: false, reason: IS_WIN ? 'the CIM process query failed' : 'ps failed' },
  browserPrivateMemory: IS_WIN && windows.some((w) => w.res.browserPrivateMb !== null) ? { available: true } : { available: false, reason: IS_WIN ? 'the CIM process query failed' : 'ps reports the resident size only; private memory needs a platform tool (the browser working set sum counts shared pages once per process)' },
  processCreationTime: IS_WIN ? { available: true } : { available: false, reason: 'ps gives no start time in a form read here: a reused PID cannot be excluded by age (the parent chain still bounds the tree)' },
  openContexts: { available: false, reason: unavailableProd }, openPages: { available: false, reason: unavailableProd }, imageGenerations: { available: false, reason: unavailableProd }, imageJobs: { available: false, reason: unavailableProd }, cdpLinks: { available: false, reason: unavailableProd }, pendingPromises: { available: false, reason: unavailableProd },
};
const record = {
  schema: 'fastqa-soak-run/1', when: new Date().toISOString(), node: process.version, platform: `${process.platform} ${process.arch}`, dist: path.relative(ROOT, DIST),
  config: { minutes: MINUTES, lanes: LANES, windowS: WINDOW_S, crashEveryS: CRASH_S, seed: SEED, breaks: [...BREAKS], warmS: +(MINUTES * 10).toFixed(1), targetMinutes: TARGET_MINUTES, workEndS, closedAtS },
  laneNames, viewport, metrics,
  faults: { windowS: FAULT_S, kills, expected: expectedFaults, cancelTimesMs: cancelTimes, recoverMs: recoverTimes },
  journeys, journal: { orders: ledger.journal.orders, clicks: ledger.journal.clicks, visits: ledger.journal.visits, visualTotals: Object.fromEntries(laneNames.map((l, i) => [l, visApps[i].state.edits.length + visApps[i].state.boards.length])) },
  calls: { total: callLog.length, byTool: Object.fromEntries([...new Set(callLog.map((c) => c.tool))].map((t) => [t, callLog.filter((c) => c.tool === t).length])), ops },
  errors, unhandled: (stderr.match(/unhandled|uncaught/gi) ?? []).length, refusals, markers, images, secrets: { hits: secretHits, scanned },
  capacity: { wanted: 8, ok: capacityOk },
  windows, samples: ticks,
  end: { closedAtS, procs: endTree ? endTree.length : null, browsers: endTree ? endTree.filter(isBrowserMain).length : null, renderers: endTree ? endTree.filter(isRenderer).length : null },
};
// the secret hits carry the lane and where; never the secret itself
if (args.out) writeFileSync(path.resolve(args.out), JSON.stringify(record, null, 1) + '\n');
const targetMinutes = args['target-minutes'] ? Number(args['target-minutes']) : TARGET_MINUTES;
const verdict = evaluate(record, { targetMinutes });
const perLane = laneNames.map((l) => `${l}: ${journeys.filter((x) => x.lane === l).length} journeys`).join(', ');
console.log(`soak-mixed: ${MINUTES} min, ${LANES} lane(s), seed ${SEED}${BREAKS.size ? `, BROKEN ON PURPOSE (${[...BREAKS].join(', ')})` : ''}: ${callLog.length} calls, ${journeys.length} journeys (${perLane}), ${ledger.journal.orders.length} receipts, ${kills.length} browser kill(s), ${secretHits.length} secret hit(s)`);
console.log(report(verdict));
// the working folders are removed, except after a FAIL or with --keep (then the artifacts of the run can be looked at)
if (args.keep || verdict.overall === 'FAIL') console.log(`kept: FASTQA_DIR ${dir}`); else { for (const d of [dir, workDir]) { try { rmSync(d, { recursive: true, force: true }); } catch { /* a file still held: the system cleans its temp folder */ } } }
process.exit(verdict.overall === 'PASS' ? 0 : verdict.overall === 'FAIL' ? 1 : 2);
