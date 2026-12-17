// The pages the visual suites act on: a board drawn on a canvas (nodes to select, to drag onto each other and to save
// with an ordinary button), canvases that only redraw, look-alike controls of the document, a page that fails behind a
// success message, covered fields, an embedded document, and a grid that says where it was clicked. Synthetic data only.
// What each page received is kept by the server (`state`), so a suite proves an input by what arrived, not by what the
// result says. Every target has a fixed place (AT, in CSS pixels of the viewport), so a suite aims as a model would
// from the image, without reading the document for it.
import http from 'node:http';

const html = (title, body, script = '', style = '') => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="icon" href="data:,"><title>${title}</title><style>body{margin:0;padding:16px;font:14px system-ui}h1{margin:0;height:40px;line-height:40px;font-size:20px}canvas{display:block;border:1px solid #888}${style}</style></head><body>${body}<p role="status" id="st"></p><button type="button" id="flush" style="position:fixed;right:4px;bottom:4px" onclick="flush()">Flush log</button><script>const st = document.getElementById('st'); const say = (t) => { st.textContent = t; };
// every pointer event the page gets, for the server: where, which, and whether the browser made it (isTrusted)
const sent = []; const note = (e) => sent.push({ t: e.type, x: Math.round(e.clientX * 10) / 10, y: Math.round(e.clientY * 10) / 10, b: e.button, trusted: e.isTrusted, on: e.target.id || e.target.tagName.toLowerCase() });
for (const t of ['mousedown', 'mouseup', 'click', 'dblclick', 'contextmenu', 'wheel', 'mouseover']) addEventListener(t, (e) => { if (e.target.id !== 'flush') note(e); }, true);
window.flush = () => navigator.sendBeacon('/api/events', JSON.stringify(sent.splice(0)));
// every change of the document, counted: what reads the page for a frame makes none
// and every new global, told to the server as it happens
// an element fastqa's headed indicator puts under <html>, in the order of the pointer events: when it was there
new MutationObserver((m) => { for (const r of m) { for (const n of r.addedNodes) if (n.localName === 'fastqa-visual') sent.push({ t: 'layer+', at: Math.round(performance.now()) }); for (const n of r.removedNodes) if (n.localName === 'fastqa-visual') sent.push({ t: 'layer-', at: Math.round(performance.now()) }); } }).observe(document.documentElement, { childList: true });
// (?quiet: a page that does not answer a change of its document with a request of its own)
if (!new URLSearchParams(location.search).has('quiet')) new MutationObserver((m) => navigator.sendBeacon('/api/seen', 'mutation ' + m.length)).observe(document.documentElement, { subtree: true, childList: true, attributes: true, characterData: true });
let globals = Object.getOwnPropertyNames(window).length; setInterval(() => { const n = Object.getOwnPropertyNames(window).length; if (n !== globals) { globals = n; navigator.sendBeacon('/api/seen', 'global'); } }, 50);
{ const q = new URLSearchParams(location.search); if (q.get('scroll')) setTimeout(() => scrollTo(0, 200), Number(q.get('scroll'))); }
${script}</script></body></html>`;

// two nodes on a canvas: a click selects one, a drag from one onto the other links them, Save posts the links
const BOARD = `const c = document.getElementById('board'); const g = c.getContext('2d');
const nodes = [{ n: 'Alpha', x: 60, y: 60 }, { n: 'Beta', x: 360, y: 160 }]; const W = 120, H = 50;
let sel = null; const links = []; let from = null;
const at = (e) => { const r = c.getBoundingClientRect(); const x = e.clientX - r.left, y = e.clientY - r.top; return nodes.find((n) => x >= n.x && x <= n.x + W && y >= n.y && y <= n.y + H) || null; };
const draw = () => { g.clearRect(0, 0, c.width, c.height); g.font = '16px sans-serif';
  for (const [a, b] of links) { g.beginPath(); g.moveTo(a.x + W / 2, a.y + H / 2); g.lineTo(b.x + W / 2, b.y + H / 2); g.strokeStyle = '#333'; g.stroke(); }
  for (const n of nodes) { g.fillStyle = n === sel ? '#19A88F' : '#e8e8e8'; g.fillRect(n.x, n.y, W, H); g.fillStyle = '#111'; g.fillText(n.n, n.x + 34, n.y + 30); } };
c.addEventListener('mousedown', (e) => { from = at(e); });
c.addEventListener('mouseup', (e) => { const to = at(e); if (from && to && from !== to) { links.push([from, to]); document.getElementById('links').textContent = 'Links: ' + links.map(([a, b]) => a.n + '→' + b.n).join(', '); } from = null; draw(); });
c.addEventListener('click', (e) => { const n = at(e); if (n) { sel = n; document.getElementById('sel').textContent = 'Selected: ' + n.n; draw(); } });
document.getElementById('save').addEventListener('click', async () => { const r = await fetch('/api/board', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ links: links.map(([a, b]) => a.n + '>' + b.n), selected: sel && sel.n }) }); say(r.ok ? 'Saved ' + links.length + ' link' + (links.length === 1 ? '' : 's') : 'Could not save'); });
draw();`;

// a canvas that only draws: nothing of the document or the network changes
const QUIET = `for (const id of ['plain', 'pressable']) { const c = document.getElementById(id); const g = c.getContext('2d'); let n = 0;
  const draw = () => { g.fillStyle = n % 2 ? '#19A88F' : '#ddd'; g.fillRect(0, 0, c.width, c.height); g.fillStyle = '#111'; g.font = '16px sans-serif'; g.fillText(id + ' ' + n, 20, 40); };
  c.addEventListener('click', () => { n++; draw(); }); draw(); }`;

// a canvas whose click saves, with a backend that fails behind a message that says it worked
const FAIL = `const c = document.getElementById('pad'); const g = c.getContext('2d'); g.fillStyle = '#e8e8e8'; g.fillRect(40, 40, 160, 60); g.fillStyle = '#111'; g.font = '16px sans-serif'; g.fillText('Apply discount', 52, 76);
c.addEventListener('click', async (e) => { const r = c.getBoundingClientRect(); const x = e.clientX - r.left, y = e.clientY - r.top; if (x < 40 || x > 200 || y < 40 || y > 100) return;
  fetch('/api/discount', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"percent":10}' }); document.getElementById('toast').textContent = 'Discount saved'; });`;

// a canvas that says where it was clicked, in its own pixels and in the viewport's
const GRID = `const c = document.getElementById('grid'); const g = c.getContext('2d'); g.strokeStyle = '#bbb';
for (let x = 0; x <= c.width; x += 50) { g.beginPath(); g.moveTo(x, 0); g.lineTo(x, c.height); g.stroke(); } for (let y = 0; y <= c.height; y += 50) { g.beginPath(); g.moveTo(0, y); g.lineTo(c.width, y); g.stroke(); }
c.addEventListener('click', (e) => { document.getElementById('at').textContent = 'clicked ' + (Math.round(e.clientX * 10) / 10) + ',' + (Math.round(e.clientY * 10) / 10) + ' dpr ' + devicePixelRatio; });
addEventListener('wheel', (e) => { document.getElementById('at').textContent = 'wheel ' + e.deltaX + ',' + e.deltaY + ' at ' + Math.round(e.clientX) + ',' + Math.round(e.clientY); }, { passive: true });`;

export async function startVisualApp() {
  /** what the server received: pointer events the pages flushed, board saves, discount calls */
  const state = { events: [], boards: [], discounts: 0, edits: [], logins: 0, seen: [] };
  const body = (req) => new Promise((r) => { let b = ''; req.on('data', (d) => { b += d; }); req.on('end', () => r(b)); });
  const srv = http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://x');
    const send = (type, text, status = 200) => { res.writeHead(status, { 'content-type': type }); res.end(text); };
    switch (u.pathname) {
      case '/board': return send('text/html', html('Board', `<h1>Board</h1><canvas id="board" width="600" height="260"></canvas>
<p id="sel">Selected: none</p><p id="links">Links: none</p><button type="button" id="save">Save board</button>`, BOARD));
      case '/quiet': return send('text/html', html('Quiet', `<h1>Quiet</h1><canvas id="plain" width="200" height="70"></canvas>
<canvas id="pressable" role="button" aria-label="Toggle layer" tabindex="0" width="200" height="70" style="margin-top:10px"></canvas>
<button type="button" id="dead" style="position:absolute;left:20px;top:240px;width:160px;height:30px">Refresh layers</button><button type="button" id="off" disabled style="position:absolute;left:220px;top:240px;width:120px;height:30px">Publish</button><div contenteditable="true" aria-label="Message" style="position:absolute;left:20px;top:300px;width:200px;height:30px;border:1px solid #888">private draft</div><div contenteditable="true" style="position:absolute;left:240px;top:300px;width:200px;height:30px;border:1px solid #888">second draft</div>`, QUIET));
      case '/fail': return send('text/html', html('Discounts', `<h1>Discounts</h1><canvas id="pad" width="300" height="140"></canvas><p role="status" id="toast"></p>`, FAIL));
      case '/grid': return send('text/html', html('Grid', `<canvas id="grid" width="700" height="400"></canvas><p id="at">not clicked</p><div style="height:1600px"></div><p>End of page</p>`, GRID));
      // three rows whose controls look and are named the same
      case '/rows': return send('text/html', html('Invoices', `<h1>Invoices</h1>${[1000, 1001, 1002].map((n, i) => `<div style="position:absolute;left:20px;top:${80 + i * 50}px;height:30px;line-height:30px">Invoice ${n}</div><button type="button" style="position:absolute;left:300px;top:${80 + i * 50}px;width:80px;height:30px" onclick="fetch('/api/edit?id=${n}', {method: 'POST'}); say('Editing: Invoice ${n}')">Edit</button>`).join('')}
<form onsubmit="event.preventDefault(); fetch('/api/note', {method: 'POST', body: new FormData(this)}).then(() => say('Note saved'))"><label style="position:absolute;left:20px;top:260px">Note <input name="note"></label><button id="send" style="position:absolute;left:300px;top:260px;width:100px;height:30px">Add note</button></form><div style="position:absolute;left:20px;top:320px" id="stbox"></div>`));
      case '/secret': return send('text/html', html('Sign in', `<h1>Sign in</h1><form onsubmit="event.preventDefault(); fetch('/api/login', {method: 'POST'}); say('Signed in')"><label>User <input name="user" value="ann"></label><input type="password" aria-label="Password" name="pw" value="hunter2-not-shown" style="position:absolute;left:100px;top:100px;width:240px;height:30px;box-sizing:border-box"><div class="card-number" style="position:absolute;left:100px;top:150px;width:240px;height:30px;background:#ffd">4111 1111 1111 1111</div><button id="go" style="position:absolute;left:100px;top:200px;width:100px;height:30px">Sign in</button></form>
<iframe src="/inner" title="Inner" style="position:absolute;left:100px;top:260px;width:300px;height:120px;border:0"></iframe>`));
      case '/inner': return send('text/html', html('Inner', `<label>Inner password <input type="password" value="inner-secret"></label><button type="button" onclick="say('inner pressed')">Inner button</button>`));
      case '/moving': return send('text/html', html('Moving', `<h1>Moving</h1><button type="button" id="mv" style="position:absolute;left:100px;top:100px;width:100px;height:30px" onclick="say('pressed')">Press</button><button type="button" id="ask" style="position:absolute;left:100px;top:150px;width:100px;height:30px" onclick="say(confirm('Remove it?') ? 'removed' : 'kept')">Remove</button><button type="button" id="pop" style="position:absolute;left:100px;top:200px;width:100px;height:30px" onclick="window.open('/rows')">Open rows</button><a href="/rows">Go to rows</a><div style="height:1600px"></div>`));
      // a page that goes elsewhere by itself, some seconds after it loaded
      case '/self': return send('text/html', html('Leaving', `<h1>Leaving</h1><button type="button" style="position:absolute;left:100px;top:100px;width:100px;height:30px" onclick="say('pressed')">Press</button>`, `setTimeout(() => { location.href = '/rows'; }, ${Number(u.searchParams.get('ms')) || 3500});`));
      // a page with no viewport of its own: a phone shows it zoomed out
      case '/legacy': return send('text/html', '<!doctype html><html><head><title>Legacy</title></head><body><h1>Legacy</h1><button type="button" onclick="document.title = \'pressed\'">Press</button></body></html>');
      case '/api/seen': state.seen.push(await body(req)); return send('text/plain', 'ok');
      case '/api/events': state.events.push(...JSON.parse((await body(req)) || '[]')); return send('text/plain', 'ok');
      // (an address someone opens to look, GET, answers what was saved)
      case '/api/board': { if (req.method !== 'POST') return send('application/json', JSON.stringify(state.boards)); let saved; try { saved = JSON.parse(await body(req)); } catch { return send('application/json', '{"ok":false}'); } state.boards.push(saved); return send('application/json', '{"ok":true}'); }
      case '/api/discount': state.discounts++; return send('application/json', '{"error":"rule engine down"}', 500);
      case '/api/edit': state.edits.push(u.searchParams.get('id')); return send('application/json', '{"ok":true}');
      case '/api/note': await body(req); return send('application/json', '{"ok":true}');
      case '/api/login': state.logins++; return send('application/json', '{"ok":true}');
      default: res.writeHead(404); res.end('no');
    }
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  srv.keepAliveTimeout = 60_000;
  return { base: `http://127.0.0.1:${srv.address().port}`, state, close: () => srv.close() };
}

/** Where the targets of the pages are, in CSS pixels of the viewport (the page's own layout, fixed in its styles). */
export const AT = {
  board: { alpha: { x: 137, y: 142 }, beta: { x: 437, y: 242 }, empty: { x: 300, y: 80 } },
  quiet: { plain: { x: 117, y: 92 }, pressable: { x: 117, y: 174 }, dead: { x: 100, y: 255 }, off: { x: 280, y: 255 }, editor: { x: 150, y: 315 }, bare: { x: 400, y: 315 } },
  fail: { apply: { x: 137, y: 127 } },
  rows: { edit: [{ x: 340, y: 95 }, { x: 340, y: 145 }, { x: 340, y: 195 }], send: { x: 350, y: 275 } },
  secret: { password: { x: 220, y: 115 }, card: { x: 220, y: 165 }, go: { x: 150, y: 215 }, inner: { x: 250, y: 320 } },
  moving: { press: { x: 150, y: 115 }, ask: { x: 150, y: 165 }, pop: { x: 150, y: 215 } },
  grid: { origin: { x: 17, y: 17 } },
};

/** The frame id and the size a screenshot {visual: true} result names, and its image. */
export function frameOf(result) {
  const text = result.content.filter((c) => c.type === 'text').map((c) => c.text).join('\n');
  const m = /Visual frame (V-[0-9a-f]{8}) · (\d+)×(\d+) px/.exec(text);
  const image = result.content.find((c) => c.type === 'image');
  return { id: m?.[1], width: Number(m?.[2]), height: Number(m?.[3]), text, image: image ? Buffer.from(image.data, 'base64') : undefined };
}
