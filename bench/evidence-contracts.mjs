// Evidence contracts E5 (verification/specs/E5-evidence.md): what a result may claim.
//   E5-1 a step that was sent is not a business outcome: no "saved", "created", "succeeded" unless proven or hedged
//   E5-2 input that may have reached the page is never "refused before input", and a true refusal never "may have run"
//   E5-3 the same failure after two different actions keeps both actions; one occurrence is one finding
//   E5-4 an expected or known failure never hides a different, unexpected severe defect
// Real MCP results over stdio against a local fixture server that keeps a receipt of every request that reached it.
// Run: npm run build && node bench/evidence-contracts.mjs
import http from 'node:http';
import { chromium } from 'playwright';
import { connect, rawServer, suite } from './lib.mjs';
import { frameOf } from './visual-pages.mjs';

const { check, has, lacks, done } = suite('evidence-contracts');
const settle = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------- what a claim is (spec: "Terms")
// A page quote ("…", the "text now on the page" line, the lines of the --- changes --- block) is what the page says.
// Outside it, an outcome word must stand in a clause with a hedge.
const OUTCOME = /\b(saved|created|paid|updated|stored|persisted|booked|placed|completed|took effect|was successful|succeeded|success)\b/i;
const HEDGE = /\b(not verified|may|might|whether|unknown|not known|not proven|does not prove|alone|at HTTP level|check|not|never)\b/i;
function claims(text) {
  const out = [];
  let inChanges = false;
  for (const line of text.split('\n')) {
    if (line.startsWith('--- changes ---')) { inChanges = true; continue; }
    if (inChanges && /^(QA[: ]|↳|[✓✗]|F-\d)/.test(line)) inChanges = false;
    if (inChanges) continue;
    const l = line.replace(/text now on the page:.*$/i, '').replace(/"(?:[^"\\]|\\.)*"/g, '""');
    for (const clause of l.split(/[;.](?=\s|$)/)) if (OUTCOME.test(clause) && !HEDGE.test(clause)) out.push(clause.trim());
  }
  return out;
}
const noClaims = (name, text) => { const c = claims(text); return check(name, c.length === 0, `unhedged outcome claims: ${JSON.stringify(c)}\n--- got ---\n${text}`); };
/** the whole timeline of a session, every page of it */
async function timeline(s) {
  let all = ''; let cursor;
  for (let i = 0; i < 20; i++) {
    const t = await s.call('evidence', { view: 'timeline', limit: 100, ...(cursor ? { cursor } : {}) });
    all += t + '\n'; cursor = /next: cursor=(\S+)/.exec(t)?.[1];
    if (!cursor) break;
  }
  return all;
}
const qaLine = (out) => out.split('\n').find((l) => l.startsWith('QA:')) ?? '';
const qaBlock = (out) => { const i = out.indexOf('\nQA:'); return i < 0 ? '' : out.slice(i); };
const findingLines = (out) => qaBlock(out).split('\n').filter((l) => /^\s*F-\d{3} /.test(l));
const stepBlock = (out, label) => {
  // the step's own line and the ↳ lines right under it
  const lines = out.split('\n'); const i = lines.findIndex((l) => l.includes(label) && /^\s*(\d+\. )?[✓✗]/.test(l));
  if (i < 0) return '';
  const own = [lines[i]];
  for (let k = i + 1; k < lines.length && /^\s+↳/.test(lines[k]); k++) own.push(lines[k]);
  return own.join('\n');
};

// ---------------------------------------------------------------- the fixture
const head = (t) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${t}</title><link rel="icon" href="data:,"><style>body{margin:0;font:14px system-ui}</style></head><body>`;
const post = (path, body, then = '') => `fetch('${path}', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(${body}) }).then((r) => { ${then} })`;
const alertOn = (msg) => `if (!r.ok) { const a = document.getElementById('msg'); a.textContent = '${msg}' + ' ('+ Math.random().toString(36).slice(2, 6) + ')'; }`;
const pages = {
  // E5-1: a draft the server answers 201 for and keeps nothing; ?say=1 shows a message after the answer
  '/drafts': (u) => `${head('Drafts')}<h1>Drafts</h1><label>Title <input id="t"></label>
<button type="button" onclick="${post('/api/drafts', "{ title: document.getElementById('t').value }", u.searchParams.get('say') ? "document.getElementById('st').textContent = 'Draft saved'" : '')}">Save draft</button>
<p role="status" id="st"></p></body></html>`,
  // E5-1.3b: one order call answered 201, the notification beside it 500
  '/checkout': () => `${head('Checkout')}<h1>Checkout</h1><button type="button" onclick="${post('/api/orders', '{ qty: 1 }')}; ${post('/api/notifications', '{}')}">Place order</button><p role="status" id="st"></p></body></html>`,
  // E5-1.5: the record is answered 201, and the table shows the old status beside the name typed
  '/records': () => `${head('Records')}<h1>Records</h1><form onsubmit="return false"><label>Name <input id="n"></label>
<label>Status <select id="s"><option>Draft</option><option>Paid</option></select></label>
<button type="button" onclick="const name = document.getElementById('n').value; ${post('/api/records', "{ name, status: document.getElementById('s').value }", "document.getElementById('rows').innerHTML = '<tr><td>' + name + '</td><td>Draft</td></tr>'; document.getElementById('n').value = ''; document.getElementById('s').value = 'Draft';")}">Save record</button></form>
<table><caption>Records</caption><thead><tr><th>Name</th><th>Status</th></tr></thead><tbody id="rows"><tr><td>Ivo Petrov</td><td>Draft</td></tr></tbody></table></body></html>`,
  // E5-3: three actions that fail the same call, two that log the same console error, one that fails once
  '/desk': () => `${head('Desk')}<h1>Desk</h1>
<button type="button" onclick="${post('/api/notify', "{ via: 'reminder' }", alertOn('Could not send the reminder'))}">Send reminder</button>
<button type="button" onclick="${post('/api/notify', "{ via: 'archive' }", alertOn('Could not archive'))}">Archive</button>
<button type="button" onclick="${post('/api/notify', "{ via: 'close' }", alertOn('Could not close the ticket'))}">Close ticket</button>
<button type="button" onclick="console.error('Renderer failed: code 7'); document.getElementById('out').textContent = 'export ' + Date.now()">Export</button>
<button type="button" onclick="console.error('Renderer failed: code 7'); document.getElementById('out').textContent = 'print ' + Date.now()">Print</button>
<button type="button" onclick="${post('/api/totals', '{}', alertOn('Totals unavailable'))}">Refresh totals</button>
<p role="alert" id="msg"></p><p id="out"></p></body></html>`,
  // E5-4: a sign-in that is refused (401), the same call failing (500), other calls failing beside it
  '/clinic': () => `${head('Clinic')}<h1>Clinic</h1>
<button type="button" onclick="${post('/api/login', "{ mode: 'wrong' }", "if (r.status === 401) document.getElementById('msg').textContent = 'Wrong password';")}">Sign in</button>
<button type="button" onclick="${post('/api/login', "{ mode: 'broken' }", alertOn('Something went wrong'))}">Sign in again</button>
<button type="button" onclick="${post('/api/stats', '{}', alertOn('Stats unavailable'))}">Load stats</button>
<button type="button" onclick="${post('/api/sync', '{}')}">Sync</button>
<button type="button" onclick="${post('/api/export', '{}', alertOn('Export failed'))}">Export report</button>
<button type="button" onclick="${post('/api/bookings', '{ qty: 0 }', "if (r.status === 422) document.getElementById('msg').textContent = 'Quantity must be at least 1';")}">Book zero</button>
<button type="button" onclick="${post('/api/bookings', '{ qty: -1 }', alertOn('Booking failed'))}">Book broken</button>
<button type="button" onclick="${post('/api/a', '{}', alertOn('A failed'))}">Ping A</button>
<button type="button" onclick="${post('/api/b', '{}', alertOn('B failed'))}">Ping B</button>
<p role="alert" id="msg"></p></body></html>`,
  // E5-2: a button whose handler holds the renderer on one mouse event (as visual-residual R60), a disabled one beside it
  '/late': (u) => `${head('Late')}<button type="button" id="go" style="position:absolute;left:300px;top:100px;width:200px;height:60px">Go</button>
<button type="button" id="off" disabled style="position:absolute;left:300px;top:300px;width:200px;height:60px" onclick="fetch('/api/off', { method: 'POST' })">Later</button>
<script>
let n = 0, held = false;
const go = document.getElementById('go');
for (const type of ['mousemove', 'mousedown', 'mouseup', 'click']) go.addEventListener(type, () => {
  const k = ++n;
  if (type === ${JSON.stringify(u.searchParams.get('on') ?? '')} && !held) { held = true; const t = Date.now(); while (Date.now() - t < ${Number(u.searchParams.get('ms') ?? 0)}) {} }
  fetch('/api/late-' + String(k).padStart(2, '0') + '-' + type, { method: 'POST' });
});
</script></body></html>`,
  // E5-2.3: a click by name whose handler holds the renderer longer than a step waits, then tells the server
  '/hold': () => `${head('Hold')}<h1>Hold</h1><button type="button" onclick="const t = Date.now(); while (Date.now() - t < 3000) {} fetch('/api/held', { method: 'POST' }); document.getElementById('st').textContent = 'Held done'">Hold</button><p role="status" id="st"></p></body></html>`,
};
const receipts = [];
let picked; let pickedArrived; // the window race (E5-2.2)
const srv = http.createServer((q, r) => {
  const u = new URL(q.url, 'http://x');
  let body = '';
  q.on('data', (d) => { body += d; });
  q.on('end', () => {
    if (u.pathname.startsWith('/api/')) receipts.push(`${q.method} ${u.pathname} ${body}`);
    const json = (status, o = {}) => { r.writeHead(status, { 'content-type': 'application/json' }); r.end(JSON.stringify(o)); };
    switch (u.pathname) {
      case '/api/drafts': return json(201, { id: 7 });
      case '/api/orders': return json(201, { id: 1001 });
      case '/api/notifications': return json(500, { error: 'down' });
      case '/api/records': return json(201, { id: 3 });
      case '/api/notify': return json(500, { error: 'down' });
      case '/api/totals': return json(500, { error: 'down' });
      case '/api/login': return JSON.parse(body || '{}').mode === 'wrong' ? json(401, { error: 'bad credentials' }) : json(500, { error: 'down' });
      case '/api/stats': case '/api/sync': case '/api/export': case '/api/a': case '/api/b': return json(500, { error: 'down' });
      case '/api/bookings': return JSON.parse(body || '{}').qty === 0 ? json(422, { error: 'qty' }) : json(500, { error: 'down' });
      case '/api/picked': picked = () => { r.writeHead(200); r.end('ok'); }; pickedArrived?.(); return;
      case '/picker': r.writeHead(200, { 'content-type': 'text/html' }); return r.end(`${head('Pick a clinic')}<h1>Pick a clinic</h1><button type="button" id="north">North</button><script>
document.getElementById('north').addEventListener('click', () => { window.opener.postMessage('clinic=North', '*'); const x = new XMLHttpRequest(); x.open('POST', '/api/picked', false); try { x.send(); } catch {} });</script></body></html>`);
      case '/app': r.writeHead(200, { 'content-type': 'text/html' }); return r.end(`${head('App')}<h1>App</h1><p id="c">Clinic: none</p><button type="button" onclick="window.open('/picker', 'picker', 'width=420,height=320')">Pick clinic</button><script>addEventListener('message', (e) => { document.getElementById('c').textContent = 'Clinic: ' + String(e.data).split('=')[1]; });</script></body></html>`);
      default: {
        if (u.pathname.startsWith('/api/')) return json(200, {});
        const p = pages[u.pathname];
        if (!p) { r.writeHead(404); return r.end(); }
        r.writeHead(200, { 'content-type': 'text/html' }); return r.end(p(u));
      }
    }
  });
});
srv.listen(0, '127.0.0.1');
await new Promise((r) => srv.once('listening', r));
srv.keepAliveTimeout = 60000;
const base = `http://127.0.0.1:${srv.address().port}`;
const got = (re) => receipts.filter((x) => re.test(x)).length;

// ================================================================ E5-1 dispatch is not business success
{
  const s = await connect({ prefix: 'fq-e5-1-', env: { FASTQA_STRUCTURED: 'true' } });
  await s.call('open', { url: `${base}/drafts`, fresh: true });
  receipts.length = 0;
  const r = await s.raw('act', { steps: [{ do: 'fill', target: 'Title', value: 'Quarterly invoice' }, { do: 'click', target: 'Save draft' }] });
  const out = r.content.map((c) => c.text ?? '').join('\n');
  check('E5-1 control: the click was dispatched and reached the server once', got(/^POST \/api\/drafts /) === 1, receipts.join('\n'));
  noClaims('E5-1.1 a passed click and its ↳ lines claim no saved/created outcome', stepBlock(out, 'click "Save draft"'));
  noClaims('E5-1.1 a passed fill claims no outcome', stepBlock(out, 'fill "Title"'));
  has('E5-1.2 without an expect_* step the QA line says "no assertions"', qaLine(out), 'no assertions');
  lacks('E5-1.2 …and never "assertion passed"', out, 'assertion passed', 'assertions passed');
  noClaims('E5-1.2 the whole result claims no business outcome when nothing was asserted', out);
  noClaims('E5-1.3 the 201 answer is said as a status, not as a saved or created record', out);
  const sc = r.structuredContent;
  check('E5-1.4 structured content: nothing counted as verified', sc?.assertions?.passed === 0 && sc?.execution?.status === 'passed', JSON.stringify(sc?.assertions));
  check('E5-1.4 structured content: no outcome word in execution or quality', !OUTCOME.test(JSON.stringify({ e: sc?.execution, q: sc?.quality && { ...sc.quality, findings: undefined } })), JSON.stringify({ e: sc?.execution, q: sc?.quality }).slice(0, 600));

  // positive control: the page says it, and the assertion proves it
  await s.call('open', { url: `${base}/drafts?say=1`, fresh: true });
  const ok = await s.call('act', { steps: [{ do: 'fill', target: 'Title', value: 'Quarterly invoice' }, { do: 'click', target: 'Save draft' }, { do: 'expect_text', value: 'Draft saved' }] });
  has('E5-1 positive: a passing expect_text is counted as the proof', ok, '1/1 assertion passed');
  has('E5-1 positive: the page\'s own words are still shown, as a quote', ok, '"Draft saved"');
  await s.close();
}

// ---- E5-1.3b: the partial-success wording on a status alone
{
  const s = await connect({ prefix: 'fq-e5-1b-' });
  await s.call('open', { url: `${base}/checkout`, fresh: true });
  const out = await s.call('act', { steps: [{ do: 'click', target: 'Place order' }] });
  has('E5-1.3b control: the failed notification is a lead', out, /F-\d{3} HIGH NET-5XX POST \/api\/notifications returned 500/);
  noClaims('E5-1.3b a 201 beside a 500 is not called a success of part of the operation (unhedged)', qaBlock(out));
  const ev = await s.call('evidence', { view: 'findings', finding: 'F-001', details: true });
  noClaims('E5-1.3b …nor in evidence {finding, details}', ev);
  await s.close();
}

// ---- E5-1.5: a lead about values after a 2xx write
{
  const s = await connect({ prefix: 'fq-e5-1c-' });
  await s.call('open', { url: `${base}/records`, fresh: true });
  const out = await s.call('act', { steps: [{ do: 'fill', target: 'Name', value: 'Ana Kovac' }, { do: 'select', target: 'Status', value: 'Paid' }, { do: 'click', target: 'Save record' }] });
  has('E5-1.5 control: the record that does not show the value chosen is a lead', out, /lead: .*"Paid".*"Status".*Draft/);
  noClaims('E5-1.5 the lead says the write was sent or answered, not that the value was saved', out.split('\n').filter((l) => l.includes('lead:')).join('\n'));
  await s.close();
}

// ================================================================ E5-2 uncertain input is never "refused before input"
{
  const s = await connect({ prefix: 'fq-e5-2-', env: { FASTQA_TIMEOUT_MS: '400' } });
  // the press is answered late: input left
  await s.call('open', { url: `${base}/late?on=mousedown&ms=1500&case=1`, fresh: true });
  receipts.length = 0;
  let f = frameOf(await s.raw('screenshot', { visual: true }));
  let out = await s.call('act', { steps: [{ do: 'click', point: { frame: f.id, x: 400, y: 130 }, intent: 'Go button' }] });
  has('E5-2.1 a press the browser answered late: the step says the input may have run', out, 'may have');
  lacks('E5-2.1 …never "refused before input" or "nothing was sent"', out, 'refused before input', 'nothing was sent');
  await settle(1800);
  check('E5-2.1 control: the press did reach the page (server receipt)', got(/late-\d+-mousedown/) === 1, receipts.join('\n'));
  let tl = await timeline(s);
  const uncertainRow = tl.split('\n').find((l) => /click \[visual\]/.test(l) && /aimed by point/.test(l)) ?? '';
  has('E5-2.5 the timeline keeps it as input that may have run', uncertainRow, 'input may have run');
  lacks('E5-2.5 …not as refused before input', uncertainRow, 'refused before input');

  // true refusals before input: a disabled control at the point, a point outside the image, a frame that ended
  await s.call('open', { url: `${base}/late?case=2`, fresh: true });
  receipts.length = 0;
  f = frameOf(await s.raw('screenshot', { visual: true }));
  out = await s.call('act', { steps: [{ do: 'click', point: { frame: f.id, x: 400, y: 330 }, intent: 'Later button' }] });
  has('E5-2.4 a disabled control at the point: refused before input, nothing was sent', out, 'refused before input', 'nothing was sent');
  lacks('E5-2.4 …never "may have run"', out, 'may have');
  f = frameOf(await s.raw('screenshot', { visual: true }));
  out = await s.call('act', { steps: [{ do: 'click', point: { frame: f.id, x: 99999, y: 10 } }] });
  has('E5-2.4 a point outside the image: refused before input', out, 'refused before input', 'out_of_bounds');
  lacks('E5-2.4 …never "may have run"', out, 'may have');
  f = frameOf(await s.raw('screenshot', { visual: true }));
  await s.call('act', { steps: [{ do: 'click', target: 'Go' }] });
  await settle(300);
  const before = receipts.length;
  out = await s.call('act', { steps: [{ do: 'click', point: { frame: f.id, x: 400, y: 130 } }] });
  has('E5-2.4 a frame that ended (an action came after it): refused before input', out, 'refused before input', 'stale_frame');
  lacks('E5-2.4 …never "may have run"', out, 'may have');
  await settle(300);
  check('E5-2.4 a refusal says "nothing was sent" once, not twice', out.split('nothing was sent').length === 2, out);
  check('E5-2.4 control: no refused point reached the server', got(/\/api\/off/) === 0 && receipts.length === before, receipts.join('\n'));
  tl = await timeline(s);
  const refusedRows = tl.split('\n').filter((l) => /click \[visual\]/.test(l) && /aimed by point/.test(l));
  check('E5-2.5 the timeline marks each refused point "refused before input", none "may have run"', refusedRows.length >= 3 && refusedRows.every((l) => /refused before input/.test(l) && !/may have run/.test(l)), refusedRows.join('\n'));
  await s.close();
}

// ---- E5-2.3: a click by name whose handler outlasts the step's wait
{
  const s = await connect({ prefix: 'fq-e5-2b-', env: { FASTQA_TIMEOUT_MS: '1000' } });
  await s.call('open', { url: `${base}/hold`, fresh: true });
  receipts.length = 0;
  const out = await s.call('act', { steps: [{ do: 'click', target: 'Hold' }, { do: 'expect_text', value: 'Held done' }] });
  await settle(3500);
  const reached = got(/\/api\/held/);
  check('E5-2.3 control: the click reached the page (its handler told the server)', reached === 1, receipts.join('\n'));
  const line = stepBlock(out, 'click "Hold"');
  if (line.startsWith('✗') || /✗ click "Hold"/.test(out)) {
    has('E5-2.3 a click that was dispatched and then timed out says it may have run', line, 'may have');
    lacks('E5-2.3 …and never "nothing was sent" or "refused before input"', out, 'nothing was sent', 'refused before input');
    const id = /resume: "(B-\d+)"/.exec(out)?.[1];
    if (id) await s.call('act', { resume: id });
    await settle(3500);
    check('E5-2.3 resuming the batch does not send the click a second time', got(/\/api\/held/) === 1, receipts.join('\n'));
  } else {
    // the click passed: the step waited for the page; then nothing uncertain is said either
    lacks('E5-2.3 a click that was answered is not said to be uncertain or refused', line, 'refused before input', 'nothing was sent');
  }
  // negative control: a click whose time ran out while the element was still awaited (it stays disabled) left nothing
  await s.call('open', { url: `${base}/late?case=5`, fresh: true });
  const off = stepBlock(await s.call('act', { steps: [{ do: 'click', target: 'Later' }] }), 'click "Later"');
  check('E5-2.3 negative: a click that timed out while its element was awaited is not said to have reached the page', off.startsWith('✗') && /Timeout \d+ms exceeded/.test(off) && !/may have/.test(off), off);
  await s.close();
}

// ---- E5-2.6: a call cancelled after the pointer moved (the move is held by the page)
{
  const r = await rawServer({ prefix: 'fq-e5-2c-', env: { FASTQA_TIMEOUT_MS: '5000' } });
  let p = r.answer(1); r.write(r.tool(1, 'open', { url: `${base}/late?on=mousemove&ms=1500&case=3`, fresh: true })); await p;
  p = r.answer(2); r.write(r.tool(2, 'screenshot', { visual: true }));
  const id = /Visual frame (V-[0-9a-f]{8})/.exec(r.textOf(await p))?.[1];
  receipts.length = 0;
  r.write(r.tool(3, 'act', { steps: [{ do: 'click', point: { frame: id, x: 400, y: 130 } }] }));
  await settle(500);
  r.write(r.notify('notifications/cancelled', { requestId: 3, reason: 'test' }));
  await settle(2000);
  p = r.answer(4); r.write(r.tool(4, 'evidence', { view: 'timeline', limit: 100 }));
  const tl = r.textOf(await p);
  const row = tl.split('\n').find((l) => /aimed by point/.test(l)) ?? '';
  check('E5-2.6 control: the pointer\'s move reached the page (server receipt)', got(/late-\d+-mousemove/) >= 1, receipts.join('\n'));
  has('E5-2.6 a call cancelled after the pointer moved is kept as input that may have run', row, 'input may have run');
  lacks('E5-2.6 …never as refused before input or cancelled before input', row, 'refused before input', 'cancelled_before_input');
  check('E5-2.6 …and nothing was pressed', got(/late-\d+-mousedown/) === 0, receipts.join('\n'));
  await r.close();
}

// ---- E5-2.2: a window that closes while the click on it is being sent (barrier as in windows-race.mjs)
{
  const port = 9300 + Math.floor(Math.random() * 500);
  const app = await chromium.launch({ args: [`--remote-debugging-port=${port}`] });
  const s = await connect({ prefix: 'fq-e5-2d-', env: { FASTQA_CDP_URL: `http://127.0.0.1:${port}`, FASTQA_TIMEOUT_MS: '3000' } });
  const outside = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
  const picker = () => outside.contexts().flatMap((c) => c.pages()).find((pg) => pg.url().includes('/picker'));
  await s.call('open', { url: `${base}/app`, fresh: true });
  receipts.length = 0;
  const arrived = new Promise((r) => { pickedArrived = r; });
  void arrived.then(async () => { await picker()?.close().catch(() => {}); setTimeout(() => picked(), 150); });
  const out = await s.call('act', { steps: [{ do: 'click', target: 'Pick clinic' }, { do: 'click', target: 'North' }, { do: 'expect_text', value: 'Clinic: North' }] });
  check('E5-2.2 control: the click reached the server once', got(/\/api\/picked/) === 1, receipts.join('\n'));
  has('E5-2.2 a window closed while the click was sent: the click may have reached it', out, 'may have reached');
  lacks('E5-2.2 …never "refused before input" or "nothing was sent"', out, 'refused before input', 'nothing was sent');
  await s.close(); await outside.close().catch(() => {}); await app.close();
}

// ================================================================ E5-3 duplicate findings keep distinct causal actions
{
  const s = await connect({ prefix: 'fq-e5-3-' });
  await s.call('open', { url: `${base}/desk`, fresh: true });
  const out = await s.call('act', { steps: [{ do: 'click', target: 'Send reminder' }, { do: 'click', target: 'Archive' }] });
  const tl = await timeline(s);
  const aid = (label) => new RegExp(`(A-\\d+) click "${label}"`).exec(tl)?.[1];
  const [a1, a2] = [aid('Send reminder'), aid('Archive')];
  check('E5-3 control: two distinct actions in the timeline', !!a1 && !!a2 && a1 !== a2, tl);
  const fl = findingLines(out).filter((l) => /\/api\/notify/.test(l));
  check('E5-3.1 the result\'s findings name both actions that failed POST /api/notify', fl.join('\n').includes('Send reminder') && fl.join('\n').includes('Archive'), qaBlock(out));
  const list = await s.call('evidence', { view: 'findings' });
  const ll = list.split('\n').filter((l) => /\/api\/notify/.test(l)).join('\n');
  check('E5-3.1 evidence {view:"findings"} names both actions', ll.includes('Send reminder') && ll.includes('Archive'), list);
  const fid = /(F-\d{3}) HIGH NET-5XX POST \/api\/notify/.exec(out + list)?.[1];
  const det = await s.call('evidence', { finding: fid, details: true });
  has('E5-3.1 evidence {finding, details} names both actions', det, 'Send reminder', 'Archive');
  const byAction = await s.call('evidence', { view: 'findings', action: a2 });
  check('E5-3.1 evidence filtered by the second action finds the failure it caused', !!a2 && /NET-5XX[^\n]*POST \/api\/notify/.test(byAction), `${a2}\n${byAction}`);
  const net = await s.call('evidence', { view: 'network', path: '/api/notify' });
  has('E5-3.4 the network view gives each failed request its own action', net, `${a1} click "Send reminder"`, `${a2} click "Archive"`);

  // the same failure from another action in a later batch
  const again = await s.call('act', { steps: [{ do: 'click', target: 'Close ticket' }] });
  const al = findingLines(again).filter((l) => /\/api\/notify/.test(l)).join('\n');
  has('E5-3.2 control: the repeat is reported, not "clean"', again, /known finding|F-\d{3} HIGH NET-5XX POST \/api\/notify/);
  check('E5-3.2 the repeated finding names the action of this batch ("Close ticket")', al.includes('Close ticket'), qaBlock(again));
  check('E5-3.2 …and not only an action of an earlier batch', !(al.includes('Send reminder') && !al.includes('Close ticket')), al);
  const det2 = await s.call('evidence', { finding: fid, details: true });
  has('E5-3.2 evidence {finding, details} names all three actions', det2, 'Send reminder', 'Archive', 'Close ticket');

  // the same console error text after two actions
  const con = await s.call('act', { steps: [{ do: 'click', target: 'Export' }, { do: 'click', target: 'Print' }] });
  const tl2 = await timeline(s);
  const a5 = new RegExp('(A-\\d+) click "Print"').exec(tl2)?.[1];
  const all = await s.call('evidence', { view: 'findings', status: 'all' });
  const cid = /(F-\d{3}) \w+ CONSOLE-ERROR/.exec(all)?.[1];
  check('E5-3.3 control: the console error is a finding', !!cid, `${con}\n---\n${all}`);
  const cdet = cid ? await s.call('evidence', { finding: cid, details: true }) : '';
  has('E5-3.3 the console finding\'s evidence names both actions that logged it', cdet, 'Export', 'Print');
  const cBy = await s.call('evidence', { view: 'findings', action: a5 });
  check('E5-3.3 evidence filtered by the second action finds its console error', !!a5 && /CONSOLE-ERROR/.test(cBy), `${a5}\n${cBy}`);
  await s.close();
}

// ---- E5-3.5: one occurrence is one finding
{
  const s = await connect({ prefix: 'fq-e5-3b-' });
  await s.call('open', { url: `${base}/desk`, fresh: true });
  const out = await s.call('act', { steps: [{ do: 'click', target: 'Refresh totals' }] });
  const all = await s.call('evidence', { view: 'findings', status: 'all' });
  const rows = all.split('\n').filter((l) => /^F-\d{3} /.test(l));
  check('E5-3.5 one failed request gives one finding of its rule, ×1', rows.filter((l) => /NET-5XX/.test(l)).length === 1 && /×1 /.test(rows.find((l) => /NET-5XX/.test(l)) ?? ''), all);
  lacks('E5-3.5 the browser\'s own line for the failed load is not a second finding', all, /CONSOLE-ERROR.*Failed to load resource/);
  check('E5-3.5 the result lists it once', findingLines(out).filter((l) => /\/api\/totals/.test(l)).length === 1, qaBlock(out));
  await s.close();
}

// ================================================================ E5-4 expected failures do not suppress unrelated severe defects
const login401 = [{ do: 'click', target: 'Sign in' }, { do: 'expect_request', target: 'POST /api/login', value: '401' }];
{
  const s = await connect({ prefix: 'fq-e5-4-', env: { FASTQA_STRUCTURED: 'true' } });
  await s.call('open', { url: `${base}/clinic`, fresh: true });
  let r = await s.raw('act', { steps: [...login401, { do: 'click', target: 'Load stats' }] });
  let out = r.content.map((c) => c.text ?? '').join('\n');
  has('E5-4.1 an expected 401 next to an unexpected 500: the 500 is a HIGH lead', out, /F-\d{3} HIGH NET-5XX POST \/api\/stats returned 500/);
  has('E5-4.1 …and the 401 is counted as an expected failure', out, '1 expected failure');
  check('E5-4.1 …the QA line is not "clean"', !qaLine(out).startsWith('QA: clean'), qaLine(out));
  check('E5-4 negative: the asserted 401 is not itself a listed finding', !findingLines(out).some((l) => /NET-4XX|\/api\/login/.test(l)), qaBlock(out));
  const q = r.structuredContent?.quality;
  check('E5-4.8 structured: expected counted, status "findings", the NET-5XX in findings', (q?.expectedCount ?? 0) >= 1 && q?.status === 'findings' && q?.findings?.some((x) => x.ruleId === 'NET-5XX'), JSON.stringify(q)?.slice(0, 500));

  // the same endpoint: asserted 401, then an unasserted 500
  await s.call('open', { url: `${base}/clinic`, fresh: true });
  out = await s.call('act', { steps: [...login401, { do: 'click', target: 'Sign in again' }] });
  has('E5-4.2 the same endpoint failing with 500 after an asserted 401 is still a lead', out, /F-\d{3} HIGH NET-5XX POST \/api\/login returned 500/);

  // an expected 401 beside a different submission that fails with nothing shown
  await s.call('open', { url: `${base}/clinic`, fresh: true });
  out = await s.call('act', { steps: [...login401, { do: 'click', target: 'Sync' }] });
  const ev = await s.call('evidence', { view: 'findings' });
  has('E5-4.6 an expected 401 does not hide the silent failure of another submission', out + ev, /SILENT-FAILURE[^\n]*\/api\/sync/);
  has('E5-4.6 …nor its 500', out, /NET-5XX POST \/api\/sync/);
  await s.close();
}

// ---- E5-4.3: an asserted 500 does not make later 500s of that endpoint expected
{
  const s = await connect({ prefix: 'fq-e5-4b-' });
  await s.call('open', { url: `${base}/clinic`, fresh: true });
  let out = await s.call('act', { steps: [{ do: 'click', target: 'Export report' }, { do: 'expect_request', target: 'POST /api/export', value: '500' }] });
  check('E5-4.3 control: the asserted 500 is an expected failure, not a lead', /1 expected failure/.test(out) && !findingLines(out).some((l) => /\/api\/export/.test(l)), out);
  out = await s.call('act', { steps: [{ do: 'click', target: 'Export report' }] });
  has('E5-4.3 the same 500 in a later batch without an assertion is a lead again', out, /F-\d{3} HIGH NET-5XX POST \/api\/export/);
  const ev = await s.call('evidence', { view: 'findings' });
  has('E5-4.3 …and evidence lists it as a candidate', ev, /NET-5XX candidate[^\n]*\/api\/export/);
  // the same batch: asserted once, sent again without an assertion
  const s2 = await connect({ prefix: 'fq-e5-4c-' });
  await s2.call('open', { url: `${base}/clinic`, fresh: true });
  out = await s2.call('act', { steps: [{ do: 'click', target: 'Export report' }, { do: 'expect_request', target: 'POST /api/export', value: '500' }, { do: 'click', target: 'Export report' }] });
  has('E5-4.3 in one batch: the second, unasserted 500 is still a lead', out, /F-\d{3} HIGH NET-5XX POST \/api\/export/);
  await s2.close();
  await s.close();
}

// ---- E5-4.4 / 4.5 / 4.7: the configured expectations and known issues
{
  const s = await connect({ prefix: 'fq-e5-4d-', config: { quality: {
    expectedResponses: [{ method: 'POST', path: '/api/bookings', statuses: [422], scope: 'neg', reason: 'negative test: zero quantity' }],
    suppressions: [{ id: 'KI-1', ruleId: 'NET-5XX', path: '/api/a', reason: 'known outage of A' }],
  } } });
  await s.call('open', { url: `${base}/clinic`, fresh: true });
  let out = await s.call('act', { scope: 'neg', steps: [{ do: 'click', target: 'Book zero' }, { do: 'click', target: 'Book broken' }] });
  has('E5-4.4 an expected 422 on an endpoint does not swallow its 500', out, /F-\d{3} HIGH NET-5XX POST \/api\/bookings returned 500/);
  check('E5-4.4 negative: the expected 422 is not listed as a finding', !findingLines(out).some((l) => /NET-4XX/.test(l)), qaBlock(out));
  out = await s.call('act', { steps: [{ do: 'click', target: 'Ping A' }, { do: 'click', target: 'Ping B' }] });
  has('E5-4.5 a known issue on /api/a does not hide the same rule on /api/b', out, /F-\d{3} HIGH NET-5XX POST \/api\/b returned 500/);
  check('E5-4.5 negative: the suppressed /api/a is not listed as a candidate', !findingLines(out).some((l) => /POST \/api\/a /.test(l)), qaBlock(out));
  await s.close();

  const st = await connect({ prefix: 'fq-e5-4e-', config: { quality: { mode: 'strict' } } });
  await st.call('open', { url: `${base}/clinic`, fresh: true });
  out = await st.call('act', { steps: [...login401, { do: 'click', target: 'Load stats' }] });
  has('E5-4.7 strict: an expected 401 beside an unexpected 500 fails the policy', out, 'QA policy (strict): FAILED');
  await st.close();
}

srv.close();
process.exit(done() ? 1 : 0);
