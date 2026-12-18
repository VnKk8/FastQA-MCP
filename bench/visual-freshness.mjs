// Visual targeting on a page that goes on by itself after the frame was captured. No action and no navigation of the
// session happened, so nothing ended the frame: yet a point of it would land on what its image never showed there.
// Rows that change places under two controls that look the same, the same rows given other records in place, a dialog
// that comes over the place, a layout that shifts, a canvas that is redrawn. Each must be refused before any input,
// and the server's own ledger must show that nothing arrived. And what changes elsewhere (a clock, an animation, a
// list that grows further down, another row) must refuse nothing: the click arrives where the image showed it.
//
// Every change is made by the page when the test says so (a message from the server it listens to), and the test goes
// on only when the page has told the server that the change is drawn: no timing decides an outcome.
import http from 'node:http';
import { connect, suite } from './lib.mjs';
import { frameOf } from './visual-pages.mjs';

const { has, lacks, check, done } = suite('visual-freshness');

// ---------------------------------------------------------------- the pages
const head = (title, style = '') => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="icon" href="data:,"><title>${title}</title><style>body{margin:0;font:14px system-ui}@keyframes turn{to{transform:rotate(360deg)}}${style}</style></head><body>`;
// what every page has: a part that never stands still and has nothing to do with any target (a clock that ticks, a
// mark that turns by a style rule, a box a timer moves), and the listener the test changes the page through
const BUSY = `<div id="clock" style="position:absolute;left:700px;top:10px">00:00</div><div id="turn" style="position:absolute;left:800px;top:10px;width:20px;height:20px;background:#19A88F;animation:turn 1s linear infinite"></div><div id="slide" style="position:absolute;left:700px;top:500px;width:20px;height:20px;background:#888"></div>`;
const LISTEN = `let ticks = 0; setInterval(() => { ticks++; document.getElementById('clock').textContent = '00:' + String(ticks % 60).padStart(2, '0'); document.getElementById('slide').style.left = (700 + (ticks % 40) * 5) + 'px'; }, 100);
const drawn = (what) => requestAnimationFrame(() => requestAnimationFrame(() => fetch('/api/applied?what=' + what, { method: 'POST' })));
new EventSource('/events').onmessage = (e) => { change[e.data](); drawn(e.data); };`;

const ROWS = `${head('Invoices', '#hid{visibility:hidden}body.open #hid{visibility:visible}')}<h1 style="position:absolute;left:20px;top:10px;margin:0">Invoices</h1>${BUSY}
<div id="list" style="position:absolute;left:0;top:0">${[1000, 1001, 1002].map((n, i) => `<div role="row" data-id="${n}" style="position:absolute;left:20px;top:${80 + i * 50}px;width:500px;height:40px"><span class="name" style="position:absolute;left:0;top:10px">Invoice ${n}</span><span class="st" style="position:absolute;left:200px;top:10px">open</span><button type="button" style="position:absolute;left:300px;top:5px;width:80px;height:30px">Edit</button></div>`).join('')}</div>
<button type="button" id="hid" style="position:fixed;left:300px;top:70px;width:200px;height:60px" onclick="fetch('/api/wipe', {method: 'POST'})">Delete all</button>
<ul id="log" style="position:absolute;left:20px;top:400px"><li>started</li></ul><p id="said" role="status" style="position:absolute;left:20px;top:300px"></p>
<script>
document.getElementById('list').addEventListener('click', (e) => { const b = e.target.closest('button'); if (!b) return; const row = b.closest('[role=row]'); fetch('/api/edit?id=' + row.dataset.id, { method: 'POST' }); document.getElementById('said').textContent = 'Editing: ' + row.querySelector('.name').textContent; });
addEventListener('click', (e) => { if (e.target === document.body || e.target === document.documentElement) fetch('/api/ground', { method: 'POST' }); });
const rows = () => [...document.querySelectorAll('[role=row]')];
const change = {
  // the first two rows change places (the same elements, moved)
  swap() { const [a, b] = rows(); a.style.top = '130px'; b.style.top = '80px'; a.parentNode.insertBefore(b, a); },
  // the same rows are given each other's records, where they stand (a list drawn again without keys)
  retext() { const [a, b] = rows(); a.dataset.id = '1001'; a.querySelector('.name').textContent = 'Invoice 1001'; b.dataset.id = '1000'; b.querySelector('.name').textContent = 'Invoice 1000'; },
  sameRow() { rows()[0].querySelector('.st').textContent = 'paid'; },
  otherRow() { rows()[2].querySelector('.st').textContent = 'paid'; },
  // a new control comes over the place
  overlay() { const b = document.createElement('button'); b.textContent = 'Delete all'; b.style.cssText = 'position:fixed;left:300px;top:70px;width:200px;height:60px'; b.onclick = () => fetch('/api/wipe', { method: 'POST' }); document.body.append(b); },
  // a password field comes over the place, with something in it
  secret() { const i = document.createElement('input'); i.type = 'password'; i.value = 'not-for-an-image'; i.setAttribute('aria-label', 'Code'); i.style.cssText = 'position:fixed;left:300px;top:70px;width:200px;height:60px'; i.onclick = () => fetch('/api/secret-clicked', { method: 'POST' }); document.body.append(i); },
  // one that was in the document all along is shown, by a class of <body>
  reveal() { document.body.classList.add('open'); },
  // everything moves down by one row
  shift() { document.getElementById('list').style.top = '50px'; },
  grow() { const li = document.createElement('li'); li.textContent = 'saved'; document.getElementById('log').append(li); },
  bodyKid() { const i = document.createElement('img'); i.width = 1; i.height = 1; i.alt = ''; i.src = 'data:image/gif;base64,R0lGODlhAQABAAAAACw='; i.style.cssText = 'position:absolute;left:0;top:590px'; document.body.append(i); },
};
${LISTEN}</script></body></html>`;

// a node on a canvas, a dot of the same canvas that blinks far from it, and a second node a drag can end on
const DRAW = `${head('Drawing')}<h1 style="position:absolute;left:20px;top:10px;margin:0">Drawing</h1>${BUSY}
<canvas id="c" width="600" height="300" style="position:absolute;left:20px;top:80px;background:#fafafa"></canvas>
<script>
const c = document.getElementById('c'); const g = c.getContext('2d');
const node = { x: 90, y: 130 }; const target = { x: 400, y: 30, on: true }; let blink = 0;
const draw = () => { g.clearRect(0, 0, 600, 300); g.fillStyle = '#19A88F'; g.fillRect(node.x, node.y, 60, 40); g.fillStyle = '#111'; g.font = '14px sans-serif'; g.fillText('Node', node.x + 12, node.y + 25);
  if (target.on) { g.fillStyle = '#d0d0f0'; g.fillRect(target.x, target.y, 80, 50); g.fillStyle = '#111'; g.fillText('Bin', target.x + 28, target.y + 30); }
  g.fillStyle = blink % 2 ? '#c00' : '#fafafa'; g.fillRect(570, 270, 16, 16); };
const on = (r, e, w, h) => { const b = c.getBoundingClientRect(); const x = e.clientX - b.left, y = e.clientY - b.top; return x >= r.x && x <= r.x + w && y >= r.y && y <= r.y + h; };
let held = false;
c.addEventListener('mousedown', (e) => { held = on(node, e, 60, 40); });
c.addEventListener('mouseup', (e) => { if (held && target.on && on(target, e, 80, 50)) fetch('/api/drop?on=bin', { method: 'POST' }); else if (held && !on(node, e, 60, 40)) fetch('/api/drop?on=nothing', { method: 'POST' }); held = false; });
c.addEventListener('click', (e) => fetch('/api/pick?what=' + (on(node, e, 60, 40) ? 'node' : 'empty'), { method: 'POST' }));
setInterval(() => { blink++; draw(); }, 120);
const change = {
  // the node is drawn elsewhere: nothing of the document changes
  move() { node.x = 300; draw(); },
  // what the drag would end on is no longer drawn
  clear() { target.on = false; draw(); },
};
draw();
${LISTEN}</script></body></html>`;

// controls inside the shadow roots of two components
const PARTS = `${head('Parts')}<h1 style="position:absolute;left:20px;top:10px;margin:0">Parts</h1>${BUSY}
<x-part class="card" data-item="bolt" style="position:absolute;left:20px;top:80px;width:300px;height:60px"></x-part>
<x-part class="card" data-item="nut" style="position:absolute;left:20px;top:160px;width:300px;height:60px"></x-part>
<script>
customElements.define('x-part', class extends HTMLElement { connectedCallback() { const r = this.attachShadow({ mode: 'open' }); r.innerHTML = '<span class="price" style="position:absolute;left:0;top:20px">' + this.dataset.item + ' 5.00</span><button type="button" style="position:absolute;left:200px;top:15px;width:80px;height:30px">Buy</button>'; r.querySelector('button').onclick = () => fetch('/api/buy?item=' + this.dataset.item + '&price=' + r.querySelector('.price').textContent.split(' ')[1], { method: 'POST' }); } });
const parts = () => [...document.querySelectorAll('x-part')];
const change = {
  price() { parts()[0].shadowRoot.querySelector('.price').textContent = 'bolt 9.00'; },
  otherPrice() { parts()[1].shadowRoot.querySelector('.price').textContent = 'nut 9.00'; },
};
${LISTEN}</script></body></html>`;

/** where the targets lie, in CSS pixels of the viewport (fixed by the pages' styles) */
const AT = {
  edit: [{ x: 360, y: 100 }, { x: 360, y: 150 }, { x: 360, y: 200 }],
  ground: { x: 1000, y: 300 },
  node: { x: 140, y: 230 }, moved: { x: 350, y: 230 }, bin: { x: 460, y: 135 }, emptyCanvas: { x: 200, y: 330 },
  buy: [{ x: 260, y: 110 }, { x: 260, y: 190 }],
};

// ---------------------------------------------------------------- the server: what arrived, and the barrier
const state = { got: [] };
const streams = new Set(); const waiting = new Map();
const srv = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  const page = (t) => { res.writeHead(200, { 'content-type': 'text/html' }); res.end(t); };
  if (u.pathname === '/rows') return page(ROWS);
  if (u.pathname === '/draw') return page(DRAW);
  if (u.pathname === '/parts') return page(PARTS);
  if (u.pathname === '/events') { res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' }); res.write(':\n\n'); streams.add(res); req.on('close', () => streams.delete(res)); return; }
  if (u.pathname === '/api/applied') { const what = u.searchParams.get('what'); waiting.get(what)?.(); waiting.delete(what); res.writeHead(200); return res.end('ok'); }
  if (u.pathname.startsWith('/api/')) { state.got.push(u.pathname.slice(5) + (u.search ? u.search : '')); res.writeHead(200, { 'content-type': 'application/json' }); return res.end('{"ok":true}'); }
  res.writeHead(404); res.end('no');
});
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
srv.keepAliveTimeout = 60_000;
const base = `http://127.0.0.1:${srv.address().port}`;
/** The page makes a change now; resolved when it has told the server that the change is drawn. */
const change = (what) => new Promise((ok, no) => {
  const t = setTimeout(() => no(new Error(`the page did not apply ${what}`)), 10_000);
  waiting.set(what, () => { clearTimeout(t); ok(); });
  for (const s of streams) s.write(`data: ${what}\n\n`);
});
const settle = (ms = 250) => new Promise((r) => setTimeout(r, ms));
/** what the server received since the last look */
const arrived = async () => { await settle(); return state.got.splice(0); };

const s = await connect({ prefix: 'fq-fresh-' });
let n = 0;
const open = async (path) => { for (const x of streams) x.end(); streams.clear(); await s.call('open', { url: `${base}${path}?case=${++n}` }); for (let i = 0; i < 100 && !streams.size; i++) await settle(50); await arrived(); };
const frame = async () => frameOf(await s.raw('screenshot', { visual: true }));
const click = (f, at, more = {}) => s.call('act', { steps: [{ do: 'click', point: { frame: f.id, ...at }, ...more }] });
const REFUSED = /refused before input \(stale_frame\)/;

/** A page changes after its frame was captured, and the point must not be acted on. */
async function refusedAfter(name, path, what, at, says) {
  await open(path);
  const f = await frame();
  await change(what);
  const r = await click(f, at);
  has(`${name}: the point is refused before any input`, r, REFUSED, says, 'nothing was sent');
  const got = await arrived();
  check(`…${name}: nothing arrived at the server`, got.length === 0, got.join());
  // the frame is over: the same point is not acted on at a second try either, and a new frame works
  const again = await click(f, at);
  has(`…${name}: the frame has ended, and says why`, again, 'stale_frame', f.id);
  check('…and still nothing arrived', (await arrived()).length === 0);
}
/** A page changes somewhere that has nothing to do with the point, and the click arrives where the image showed it. */
async function passesAfter(name, path, what, at, arrives) {
  await open(path);
  const f = await frame();
  if (what) await change(what);
  const r = await click(f, at);
  has(`${name}: the point is acted on`, r, /^PASSED 1\/1/);
  const got = await arrived();
  check(`…${name}: it arrived where the image showed it (${arrives})`, got.length === 1 && got[0] === arrives, got.join());
}

// ---------------------------------------------------------------- the baseline: an unchanged page
await passesAfter('a page whose clock, animation and timer never stand still', '/rows', '', AT.edit[0], 'edit?id=1000');

// ---------------------------------------------------------------- V: the target is no longer what the image showed
await refusedAfter('two rows changed places under the point', '/rows', 'swap', AT.edit[0], 'moved or changed its size since the frame was captured');
await refusedAfter('the row at the point was given another record, where it stands', '/rows', 'retext', AT.edit[0], 'the <div> the point lies in changed since the frame was captured');
await refusedAfter('a text of the same row changed', '/rows', 'sameRow', AT.edit[0], 'the <div> the point lies in changed');
await refusedAfter('a control appeared over the place', '/rows', 'overlay', AT.edit[0], 'was not on the screen when the frame was captured');
await refusedAfter('a control that was hidden is shown over the place', '/rows', 'reveal', AT.edit[0], 'was hidden when the frame was captured and is shown now');
await refusedAfter('the layout shifted by a row', '/rows', 'shift', AT.edit[1], /moved or changed its size|changed since the frame was captured/);

{
  // S06: a field that must stay covered came under the point after the frame was captured
  await open('/rows');
  const f = await frame();
  await change('secret');
  const r = await click(f, AT.edit[0]);
  has('a password field came over the place: the point is refused before any input', r, 'refused before input (masked_target)', 'it came there after the frame was captured', 'nothing was sent');
  lacks('…and nothing it holds is said', r, 'not-for-an-image');
  const got = await arrived();
  check('…nothing arrived at the server', got.length === 0, got.join());
}

// ---------------------------------------------------------------- what changes elsewhere refuses nothing
await passesAfter('another row changed', '/rows', 'otherRow', AT.edit[0], 'edit?id=1000');
await passesAfter('a list further down grew', '/rows', 'grow', AT.edit[1], 'edit?id=1001');
await passesAfter('the page was given a new child (a counting pixel)', '/rows', 'bodyKid', AT.edit[2], 'edit?id=1002');
await passesAfter('the empty ground of a page that got a new child', '/rows', 'bodyKid', AT.ground, 'ground');

// ---------------------------------------------------------------- reads of the session between the frame and the point
{
  await open('/rows');
  const f = await frame();
  const listing = await s.call('snapshot', { mode: 'full' });
  has('a listing between the frame and its point', listing, 'Edit');
  await s.call('screenshot', {});
  const r = await click(f, AT.edit[1]);
  has('…and a plain screenshot: the point is still acted on (reading is no change of the page)', r, /^PASSED 1\/1/);
  const got = await arrived();
  check('…it arrived at the second row', got.join() === 'edit?id=1001', got.join());
}

// ---------------------------------------------------------------- a canvas: nothing of the document changes
await passesAfter('a canvas that blinks elsewhere', '/draw', '', AT.node, 'pick?what=node');
await refusedAfter('the node on the canvas was drawn elsewhere', '/draw', 'move', AT.node, 'what is drawn at the point changed since it was captured');
{
  // a drag whose end is no longer drawn
  await open('/draw');
  const f = await frame();
  await change('clear');
  const r = await s.call('act', { steps: [{ do: 'drag', point: { frame: f.id, ...AT.node }, to: AT.bin }] });
  has('a drag onto a place of the canvas that was redrawn is refused before any input', r, REFUSED, 'what is drawn at the point changed', 'nothing was sent');
  const got = await arrived();
  check('…nothing arrived at the server', got.length === 0, got.join());
  // unchanged, the same drag arrives
  await open('/draw');
  const g = await frame();
  const ok = await s.call('act', { steps: [{ do: 'drag', point: { frame: g.id, ...AT.node }, to: AT.bin }] });
  has('the same drag on a canvas that only blinks elsewhere is sent', ok, /^PASSED 1\/1/);
  const dropped = await arrived();
  check('…and is dropped on the bin', dropped.includes('drop?on=bin'), dropped.join());
}
{
  // a place of the canvas where nothing is and nothing changed, while the node moved elsewhere on it
  await open('/draw');
  const f = await frame();
  await change('move');
  const r = await click(f, AT.emptyCanvas);
  has('a point on a part of the canvas that did not change is acted on', r, /^PASSED 1\/1/);
  const got = await arrived();
  check('…and arrives as a click on the empty part', got.join() === 'pick?what=empty', got.join());
}

// ---------------------------------------------------------------- inside shadow roots
await passesAfter('a control inside a shadow root', '/parts', '', AT.buy[0], 'buy?item=bolt&price=5.00');
await passesAfter('the other component changed', '/parts', 'otherPrice', AT.buy[0], 'buy?item=bolt&price=5.00');
await refusedAfter('a text inside the same component changed', '/parts', 'price', AT.buy[0], 'changed since the frame was captured');

// ---------------------------------------------------------------- after a refusal the work goes on
{
  await open('/rows');
  const f = await frame();
  await change('swap');
  await click(f, AT.edit[0]);
  await arrived();
  // what is kept of it: the refusal, by its code, and that no input left
  let lines = []; let cursor;
  for (let i = 0; i < 40; i++) { const page = await s.call('evidence', { view: 'timeline', ...(cursor ? { cursor } : {}) }); lines.push(...page.split('\n')); cursor = /next: cursor=(\S+)/.exec(page)?.[1]; if (!cursor) break; }
  const last = lines.filter((l) => l.includes('click [visual]')).pop() ?? '';
  has('the timeline keeps the refused point as refused before input', last, 'refused before input (stale_frame)');
  lacks('…and does not call it sent', last, 'input sent');
  const g = await frame();
  check('a new frame is given after the refusal', !!g.id && g.id !== f.id, g.text);
  const r = await click(g, AT.edit[0], { intent: 'Edit of the first row as it is now' });
  has('…and its point is acted on', r, /^PASSED 1\/1/);
  const got = await arrived();
  check('…on the row that stands there now (1001)', got.join() === 'edit?id=1001', got.join());
}

for (const x of streams) x.end();
await s.close();
srv.close();
process.exit(done() ? 1 : 0);
