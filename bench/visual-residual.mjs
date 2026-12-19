// Visual targeting where the first freshness guards (visual-freshness.mjs) could not tell that the page went on:
// nothing of the element under the point changed in the document, and yet the point means something else now.
//   · two things lie at the point and a rule of the page's styling changes which is on top (a class of <body>, a
//     style sheet added to <head>, a class of the other thing);
//   · a part the document does not show the inside of (a closed shadow root) draws its controls anew;
//   · a field's state is changed by a script (ticked, another option chosen): no attribute, no text, no node changes;
//   · a page so busy elsewhere that more changed than could once be kept apart: a point far from it is still good;
//   · an embedded document with a password field arrives while the image is being taken: no image may show the field.
// Each "must refuse" case checks the server's own ledger: nothing arrived. Each has a counterpart that must pass.
//
// Every change is made by the page when the test says so and the test goes on only when the page has told the server
// that the change is drawn (as in visual-freshness.mjs): no timing decides an outcome, except in the last part, where
// the page itself races the capture and the test counts what the images show.
import http from 'node:http';
import { chromium } from 'playwright';
import { connect, suite } from './lib.mjs';
import { frameOf } from './visual-pages.mjs';

const { has, lacks, check, done } = suite('visual-residual');

// ---------------------------------------------------------------- the pages
const head = (title, style = '') => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="icon" href="data:,"><title>${title}</title><style>body{margin:0;font:14px system-ui}${style}</style></head><body>`;
const LISTEN = `const drawn = (what) => requestAnimationFrame(() => requestAnimationFrame(() => fetch('/api/applied?what=' + what, { method: 'POST' })));
new EventSource('/events').onmessage = (e) => { change[e.data](); drawn(e.data); };`;
const post = (what) => `fetch('/api/${what}', { method: 'POST' })`;

// Two controls at one place, told apart only by which is on top; one that stands alone; a tick box and a choice.
const STACK = (twins) => `${head('Stack', `#a,#b{position:absolute;left:300px;top:100px;width:200px;height:60px;border:0;font-size:16px}
#a{z-index:2;background:${twins ? '#d8e8f8' : '#19A88F'}}#b{z-index:1;background:${twins ? '#d8e8f8' : '#c0392b'}}
body.flip #a{z-index:1}body.flip #b{z-index:2}#b.up{z-index:3}body.dark{background:#223}`)}
<h1 style="position:absolute;left:20px;top:10px;margin:0">Stack</h1>
<button type="button" id="a" onclick="${post('keep')}">${twins ? 'Open' : 'Keep'}</button>
<button type="button" id="b" onclick="${post('wipe')}">${twins ? 'Open' : 'Delete all'}</button>
<button type="button" id="solo" style="position:absolute;left:300px;top:300px;width:200px;height:60px" onclick="${post('solo')}">Save</button>
<label style="position:absolute;left:20px;top:420px;width:260px;height:30px"><input type="checkbox" id="agree" onchange="fetch('/api/agree?now=' + this.checked, { method: 'POST' })"> I agree to the terms</label>
<label style="position:absolute;left:320px;top:420px;width:260px;height:30px"><input type="checkbox" id="news" onchange="fetch('/api/news?now=' + this.checked, { method: 'POST' })"> Send me the news</label>
<script>
const change = {
  // a class of <body> turns the order of the two around: nothing of either control changes
  flip() { document.body.classList.add('flip'); },
  // the same by a style sheet that is added to <head>
  sheet() { const s = document.createElement('style'); s.textContent = '#a{z-index:1}#b{z-index:2}'; document.head.append(s); },
  // the same by a class of the one that lay beneath
  raise() { document.getElementById('b').classList.add('up'); },
  // a class of <body> that restyles the page and moves nothing
  theme() { document.body.classList.add('dark'); },
  // a script ticks the box: no attribute and no node of the document changes
  tick() { document.getElementById('agree').checked = true; },
};
${LISTEN}</script></body></html>`;

// A part with a closed shadow root: two rows drawn inside it, which the page can draw again in the other order.
const PART = `${head('Part')}<h1 style="position:absolute;left:20px;top:10px;margin:0">Part</h1>
<order-list style="position:absolute;left:20px;top:80px;width:500px;height:120px;display:block"></order-list>
<button type="button" id="far" style="position:absolute;left:300px;top:300px;width:200px;height:60px" onclick="${post('far')}">Save</button>
<div id="plain" style="position:absolute;left:20px;top:420px;width:500px;height:120px"></div>
<div id="menu" style="position:absolute;left:640px;top:420px;width:500px;height:0"></div>
<script>
let order = [1000, 1001];
class OrderList extends HTMLElement {
  constructor() { super(); this.root = this.attachShadow({ mode: 'closed' }); this.draw(); }
  draw() { this.root.innerHTML = '<style>div{position:relative;height:50px}button{position:absolute;left:300px;top:10px;width:120px;height:30px}span{position:absolute;left:0;top:15px}</style>' + order.map((n) => '<div><span>Order ' + n + '</span><button type="button" data-id="' + n + '">Cancel</button></div>').join('');
    for (const b of this.root.querySelectorAll('button')) b.onclick = () => fetch('/api/cancel?id=' + b.dataset.id, { method: 'POST' }); }
}
customElements.define('order-list', OrderList);
// the same rows in a closed root of a plain <div>, and a part of no height that draws its rows outside its own box
const plain = document.getElementById('plain'); const proot = plain.attachShadow({ mode: 'closed' });
const menu = document.getElementById('menu'); const mroot = menu.attachShadow({ mode: 'closed' });
const rows = (root, top, what) => { root.innerHTML = '<style>div{position:absolute;left:0;height:50px;width:500px}button{position:absolute;left:300px;top:10px;width:120px;height:30px}span{position:absolute;left:0;top:15px}</style>' + order.map((n, i) => '<div style="top:' + (top + i * 50) + 'px"><span>Order ' + n + '</span><button type="button" data-id="' + n + '">Cancel</button></div>').join('');
  for (const b of root.querySelectorAll('button')) b.onclick = () => fetch('/api/' + what + '?id=' + b.dataset.id, { method: 'POST' }); };
rows(proot, 0, 'plain'); rows(mroot, 0, 'menu');
const change = { redraw() { order = [1001, 1000]; document.querySelector('order-list').draw(); rows(proot, 0, 'plain'); rows(mroot, 0, 'menu'); }, none() {} };
${LISTEN}</script></body></html>`;

// A panel with a Close button that lies over a Delete button; the page can take the panel away or move it, with no
// attribute and no styling changed.
const OVER = `${head('Over')}<h1 style="position:absolute;left:20px;top:10px;margin:0">Over</h1>
<button type="button" id="del" style="position:absolute;left:300px;top:200px;width:200px;height:60px" onclick="${post('wipe')}">Delete all</button>
<div id="flow" style="position:absolute;left:280px;top:180px;width:240px"><div id="grow"></div>
<div id="panel" style="position:relative;width:240px;height:100px;background:#eef"><button type="button" style="position:absolute;left:20px;top:20px;width:200px;height:60px" onclick="${post('close')}">Close</button></div></div>
<script>
const change = {
  // the panel is taken out of the document: nothing of what lies beneath changes
  gone() { document.getElementById('panel').remove(); },
  // something is put in before it, and it moves down and away from the place
  away() { const d = document.createElement('div'); d.style.height = '300px'; document.getElementById('grow').append(d); },
  none() {},
};
${LISTEN}</script></body></html>`;

// Parts of the page's own making that show their inside (open shadow roots): one whose label is a text right under its
// root, and one that shows what the page puts into it (a slot).
const OPEN = `${head('Open', 'body.dark{background:#223}')}<h1 style="position:absolute;left:20px;top:10px;margin:0">Open</h1>
<x-btn style="position:absolute;left:300px;top:100px;width:200px;height:60px;display:block;background:#dde" onclick="${post('xbtn')}"></x-btn>
<x-card style="position:absolute;left:300px;top:300px;width:200px;height:60px;display:block"><span onclick="${post('slotted')}">Open the order</span></x-card>
<script>
customElements.define('x-btn', class extends HTMLElement { constructor() { super(); this.attachShadow({ mode: 'open' }).append('Keep'); } });
customElements.define('x-card', class extends HTMLElement { constructor() { super(); this.attachShadow({ mode: 'open' }).innerHTML = '<div part="box" style="width:200px;height:60px;background:#eee"><slot></slot></div>'; } });
const change = {
  // the text right under the root is written anew, same length: no element changes
  relabel() { document.querySelector('x-btn').shadowRoot.firstChild.data = 'Wipe'; },
  theme() { document.body.classList.add('dark'); },
};
${LISTEN}</script></body></html>`;

// A page that is busy elsewhere: a grid of six hundred cells that are all written anew, and a control far from it.
const BUSY = `${head('Busy')}<h1 style="position:absolute;left:20px;top:10px;margin:0">Busy</h1>
<div id="grid" style="position:absolute;left:20px;top:300px;width:1200px">${Array.from({ length: 600 }, (_, i) => `<span id="c${i}" style="display:inline-block;width:38px;height:14px;font-size:9px">${i}</span>`).join('')}</div>
<div role="row" style="position:absolute;left:20px;top:80px;width:500px;height:40px"><span id="st" style="position:absolute;left:0;top:10px">Order 1000 · open</span><button type="button" style="position:absolute;left:300px;top:5px;width:120px;height:30px" onclick="${post('edit')}">Edit</button></div>
<script>
const all = (text) => { for (let i = 0; i < 600; i++) { const c = document.getElementById('c' + i); c.textContent = text + i; c.setAttribute('data-n', text + i); } };
const change = {
  // six hundred cells far from the row are written anew, each its text and an attribute
  flood() { all('x'); },
  // the same, and the row of the control as well
  floodRow() { all('y'); document.getElementById('st').textContent = 'Order 1000 · paid'; },
};
${LISTEN}</script></body></html>`;

// A page that watches for the moment a capture covers its own password field, and puts an embedded document with a
// second password field onto the screen at that moment. The field of the embedded document is a block of one colour
// that nothing else on the page has: an image that shows that colour shows the field.
const INNER = `<!doctype html><html><body style="margin:0"><input type="password" value="not-for-an-image" aria-label="Code" style="position:absolute;left:0;top:0;width:200px;height:60px;border:0;background:#ff00ff;color:#ff00ff"></body></html>`;
const RACE = (stable, nav, resize) => `${head('Race')}<h1 style="position:absolute;left:20px;top:10px;margin:0">Race</h1><p id="where" style="position:absolute;left:20px;top:200px">inner1</p>
<input type="password" value="x" aria-label="Own" style="position:absolute;left:20px;top:80px;width:120px;height:30px">
${stable ? `<iframe src="/inner" title="part" style="position:absolute;left:300px;top:100px;width:200px;height:60px;border:0"></iframe>` : ''}
${nav ? `<iframe src="/inner1" title="part" style="position:absolute;left:300px;top:100px;width:200px;height:60px;border:0"></iframe>` : ''}
<script>
${resize ? `let hh = 60; setInterval(() => { hh = hh === 60 ? 61 : 60; document.querySelector('iframe').style.height = hh + 'px'; }, 4);` : ''}
${nav ? `// the embedded document is sent to another address at the moment a capture covers the page's fields: nothing of this document changes
new MutationObserver((list) => { for (const m of list) for (const n of m.addedNodes) if (n.nodeName === 'X-PW-GLASS' && document.getElementById('where').textContent === 'inner1') {
  document.getElementById('where').textContent = 'inner2'; document.querySelector('iframe').contentWindow.location.replace('/inner2'); } }).observe(document.documentElement, { childList: true });` : ''}
${stable || nav ? '' : `// the cover of a capture is an element the browser driver puts under <html> for the moment of the capture
new MutationObserver((list) => { for (const m of list) for (const n of m.addedNodes) if (n.nodeName === 'X-PW-GLASS' && !document.querySelector('iframe')) {
  const f = document.createElement('iframe'); f.title = 'part'; f.style.cssText = 'position:absolute;left:300px;top:100px;width:200px;height:60px;border:0';
  document.body.append(f); f.contentDocument.open(); f.contentDocument.write(${JSON.stringify(INNER)}); f.contentDocument.close(); } }).observe(document.documentElement, { childList: true });`}
const change = { reset() { document.querySelector('iframe')?.remove(); } };
${LISTEN}</script></body></html>`;

/** where the targets lie, in CSS pixels of the viewport (fixed by the pages' styles) */
const AT = { close: { x: 400, y: 230 }, xbtn: { x: 400, y: 130 }, slotted: { x: 330, y: 310 }, plain: [{ x: 380, y: 445 }, { x: 380, y: 495 }], menu: { x: 1000, y: 445 }, pair: { x: 400, y: 130 }, solo: { x: 400, y: 330 }, agree: { x: 28, y: 432 }, news: { x: 328, y: 432 }, cancel: [{ x: 380, y: 105 }, { x: 380, y: 155 }], far: { x: 400, y: 330 }, edit: { x: 380, y: 100 } };

// ---------------------------------------------------------------- the server: what arrived, and the barrier
const state = { got: [] };
const streams = new Set(); const waiting = new Map();
const srv = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  const page = (t) => { res.writeHead(200, { 'content-type': 'text/html' }); res.end(t); };
  if (u.pathname === '/stack') return page(STACK(u.searchParams.has('twins')));
  if (u.pathname === '/part') return page(PART);
  if (u.pathname === '/busy') return page(BUSY);
  if (u.pathname === '/over') return page(OVER);
  if (u.pathname === '/open') return page(OPEN);
  if (u.pathname === '/inner2') return page(INNER);
  if (u.pathname === '/inner1') return page('<!doctype html><html><body style="margin:0;background:#eee"><input type="password" value="x" aria-label="First" style="width:100px"></body></html>');
  if (u.pathname === '/race') return page(RACE(u.searchParams.has('stable'), u.searchParams.has('nav'), u.searchParams.has('resize')));
  if (u.pathname === '/inner') return page(INNER);
  if (u.pathname === '/events') { res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' }); res.write(':\n\n'); streams.add(res); req.on('close', () => streams.delete(res)); return; }
  if (u.pathname === '/api/applied') { const what = u.searchParams.get('what'); waiting.get(what)?.(); waiting.delete(what); res.writeHead(200); return res.end('ok'); }
  if (u.pathname.startsWith('/api/')) { state.got.push(u.pathname.slice(5) + (u.search ? u.search : '')); res.writeHead(200, { 'content-type': 'application/json' }); return res.end('{"ok":true}'); }
  res.writeHead(404); res.end('no');
});
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
srv.keepAliveTimeout = 60_000;
const base = `http://127.0.0.1:${srv.address().port}`;
const change = (what) => new Promise((ok, no) => {
  const t = setTimeout(() => no(new Error(`the page did not apply ${what}`)), 10_000);
  waiting.set(what, () => { clearTimeout(t); ok(); });
  for (const s of streams) s.write(`data: ${what}\n\n`);
});
const settle = (ms = 250) => new Promise((r) => setTimeout(r, ms));
const arrived = async () => { await settle(); return state.got.splice(0); };

const s = await connect({ prefix: 'fq-residual-' });
let n = 0;
const open = async (path) => { for (const x of streams) x.end(); streams.clear(); await s.call('open', { url: `${base}${path}${path.includes('?') ? '&' : '?'}case=${++n}` }); for (let i = 0; i < 100 && !streams.size; i++) await settle(50); await arrived(); };
const frame = async () => frameOf(await s.raw('screenshot', { visual: true }));
const click = (f, at) => s.call('act', { steps: [{ do: 'click', point: { frame: f.id, ...at } }] });
const REFUSED = /refused before input \(stale_frame\)/;

async function refusedAfter(name, path, what, at) {
  await open(path);
  const f = await frame();
  check(`${name}: a frame is given`, !!f.id, f.text);
  await change(what);
  const r = await click(f, at);
  has(`${name}: the point is refused before any input`, r, REFUSED, 'nothing was sent');
  const got = await arrived();
  check(`…${name}: nothing arrived at the server`, got.length === 0, got.join());
}
async function passesAfter(name, path, what, at, arrives) {
  await open(path);
  const f = await frame();
  if (what) await change(what);
  const r = await click(f, at);
  has(`${name}: the click is sent`, r, 'PASSED 1/1', 'click [visual]');
  const got = await arrived();
  check(`…${name}: it arrived where the image showed it (${arrives})`, got.length === 1 && got[0] === arrives, got.join() || 'nothing arrived');
}

// ---------------------------------------------------------------- V14: which of two things is on top
await passesAfter('two things at the point, nothing changed', '/stack', '', AT.pair, 'keep');
await refusedAfter('a class of <body> changes which is on top', '/stack', 'flip', AT.pair);
await refusedAfter('…the same where both look alike', '/stack?twins', 'flip', AT.pair);
await refusedAfter('a style sheet added to <head> changes which is on top', '/stack', 'sheet', AT.pair);
await refusedAfter('a class of the one beneath brings it on top', '/stack', 'raise', AT.pair);
// what such a change does not touch: a control nothing else lies at
await passesAfter('a class of <body> restyles the page: a control that stands alone', '/stack', 'theme', AT.solo, 'solo');
await passesAfter('…and a style sheet is added: the same control', '/stack', 'sheet', AT.solo, 'solo');

// ---------------------------------------------------------------- V16: state and parts the document does not show
await refusedAfter('a script ticks the box at the point', '/stack', 'tick', AT.agree);
await passesAfter('a script ticks another box', '/stack', 'tick', AT.news, 'news?now=true');
await passesAfter('a part with a closed shadow root, nothing changed', '/part', 'none', AT.cancel[0], 'cancel?id=1000');
await refusedAfter('a part with a closed shadow root draws its rows in another order', '/part', 'redraw', AT.cancel[0]);
await passesAfter('…a control outside that part is still acted on', '/part', 'redraw', AT.far, 'far');

// ---------------------------------------------------------------- what lay on top is no longer there
await passesAfter('a panel over a button, nothing changed', '/over', 'none', AT.close, 'close');
await refusedAfter('the panel that lay over the button is taken out of the document', '/over', 'gone', AT.close);
await refusedAfter('the panel moves away from the place', '/over', 'away', AT.close);

// ---------------------------------------------------------------- shadow roots: the cases a tag name does not tell
await passesAfter('a closed shadow root of a plain <div>, nothing changed', '/part', 'none', AT.plain[0], 'plain?id=1000');
await refusedAfter('a closed shadow root of a plain <div> draws its rows in another order', '/part', 'redraw', AT.plain[0]);
{
  // a part of no height that draws outside its own box: there is no box of it to compare, so a point on what it draws is not acted on
  await open('/part');
  const f = await frame();
  const r = await click(f, AT.menu);
  has('a closed part that draws outside its own box: a point there is refused before input', r, 'refused before input (target_uncertain)', 'nothing was sent');
  check('…nothing arrived', (await arrived()).length === 0);
}
await passesAfter('an open shadow root with its label as a text right under the root, nothing changed', '/open', '', AT.xbtn, 'xbtn');
await refusedAfter('the text right under an open shadow root is written anew', '/open', 'relabel', AT.xbtn);
await passesAfter('what the page puts into a part (a slot), after the styling of the page changed', '/open', 'theme', AT.slotted, 'slotted');

// ---------------------------------------------------------------- V15: a page that is busy elsewhere
await passesAfter('six hundred places changed elsewhere: a point far from them', '/busy', 'flood', AT.edit, 'edit');
await refusedAfter('six hundred places changed, and the row of the point too', '/busy', 'floodRow', AT.edit);

// ---------------------------------------------------------------- I06: a frame that was replaced
{
  await open('/stack');
  const first = await frame(); const second = await frame();
  const old = await click(first, AT.solo);
  has('a frame that a newer one replaced is not acted on', old, 'stale_frame', 'a newer frame was asked for');
  check('…nothing arrived', (await arrived()).length === 0);
  const r = await click(second, AT.solo);
  has('the newer frame is acted on', r, 'PASSED 1/1');
  const got = await arrived();
  check('…and the click arrived', got.join() === 'solo', got.join());
}

// ---------------------------------------------------------------- S07: an embedded document arrives during the capture
{
  const app = await chromium.launch();
  const tab = await app.newPage();
  /** how many pixels of the image are the colour of the embedded field */
  const secret = (img) => tab.evaluate(async (src) => {
    const im = new Image(); im.src = src; await im.decode();
    const c = document.createElement('canvas'); c.width = im.width; c.height = im.height;
    const g = c.getContext('2d'); g.drawImage(im, 0, 0);
    const d = g.getImageData(0, 0, im.width, im.height).data; let k = 0;
    for (let i = 0; i < d.length; i += 4) if (d[i] > 200 && d[i + 1] < 90 && d[i + 2] > 200) k++;
    return k;
  }, `data:image/jpeg;base64,${img.toString('base64')}`);
  // the counterpart first: a field of an embedded document that is there all along is covered
  await open('/race?stable');
  const calm = frameOf(await s.raw('screenshot', { visual: true }));
  check('an embedded document that was there all along: a frame is given', !!calm.id && !!calm.image, calm.text);
  check('…and its password field is covered in the image', calm.image ? (await secret(calm.image)) === 0 : false);
  has('…which the frame says', calm.text, 'embedded document');
  // the race: the page puts the embedded document on the screen at the moment its own field is covered
  let shown = 0; let given = 0; let refused = 0; let came = 0;
  for (let i = 0; i < 12; i++) {
    await open('/race');
    const r = await s.raw('screenshot', { visual: true });
    const f = frameOf(r);
    const there = /embedded|iframe/.test(await s.call('snapshot', {})) ? 1 : 0;
    came += there;
    if (f.image) { given++; if ((await secret(f.image)) > 0) shown++; } else refused++;
  }
  check(`an embedded document that arrives while the image is taken: no image shows its password field (${given} images, ${refused} refused, the page raced ${came} of 12 captures)`, shown === 0, `${shown} of ${given} images show the field`);
  check('…and the page did race the capture (the test is not empty)', came > 0, `${came}`);
  // an embedded document that goes to another address while the image is taken: its covers were of the document before
  let shown2 = 0; let given2 = 0; let came2 = 0;
  for (let i = 0; i < 12; i++) {
    await open('/race?nav');
    const f = frameOf(await s.raw('screenshot', { visual: true }));
    if (/inner2/.test(await s.call('act', { steps: [{ do: 'read', target: 'css=#where' }] }))) came2++;
    if (f.image) { given2++; if ((await secret(f.image)) > 0) shown2++; }
  }
  check(`an embedded document that goes to another address while the image is taken: no image shows its password field (${given2} images of 12, the page raced ${came2} captures)`, shown2 === 0, `${shown2} of ${given2} images show the field`);
  check('…and the page did race the capture (the test is not empty)', came2 > 0, `${came2}`);
  // an embedded document whose size is written anew all the time is still given a frame
  await open('/race?stable&resize');
  let got = 0; for (let i = 0; i < 5; i++) if (frameOf(await s.raw('screenshot', { visual: true })).image) got++;
  check('an embedded document whose height is written anew all the time: frames are still given', got >= 4, `${got} of 5`);

  // I06, asked of the watch itself: the end of an older watch that arrives late does not end a newer one
  if (!process.env.FASTQA_TEST_DIST) {
    const { startWatch, askWatch, endWatch } = await import('../dist/visual-watch.js');
    const p = await app.newPage(); await p.goto(`${base}/stack`);
    const older = await startWatch(p); const newer = await startWatch(p);
    endWatch(older); await settle(100);
    check('a late end of an older watch leaves the newer one', (await askWatch(newer, [{ x: 400, y: 330 }])) === '', await askWatch(newer, [{ x: 400, y: 330 }]));
    endWatch(newer); await settle(100);
    check('…and its own end ends it', (await askWatch(newer, [{ x: 400, y: 330 }])) === 'gone');
    await p.close();
  }
  await app.close();
}

await s.close();
srv.close();
process.exit(done() ? 1 : 0);
