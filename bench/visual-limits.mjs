// What a visual frame covers, at its limits. A frame is an image a model looks at and aims by, so what must stay
// covered is covered in all of it or no frame is given: every embedded document on the screen, every selector of
// privacy.maskSelectors, every place they match. Nothing is cut off at a count without saying so. And a drag is kept
// off a covered place along its whole path, however thin the place is.
// The image itself is decoded and looked at: a result that says "covered" proves nothing.
import http from 'node:http';
import { chromium } from 'playwright';
import { connect, suite } from './lib.mjs';
import { frameOf } from './visual-pages.mjs';

const { has, lacks, check, done } = suite('visual-limits');

const head = (title) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="icon" href="data:,"><title>${title}</title><style>body{margin:0;font:14px system-ui;background:#fff}</style></head><body>`;
/** n embedded documents in rows of ten, each 100×40 and holding a filled password field */
const cell = (i) => ({ x: 20 + (i % 10) * 110, y: 60 + Math.floor(i / 10) * 50 });
const FRAMES = (n, src) => `${head('Embedded')}<h1 style="position:absolute;left:20px;top:10px;margin:0">Embedded</h1>${Array.from({ length: n }, (_, i) => `<iframe src="${src}" title="part ${i}" style="position:absolute;left:${cell(i).x}px;top:${cell(i).y}px;width:100px;height:40px;border:0"></iframe>`).join('')}</body></html>`;
const INNER_PW = `${head('Inner')}<input type="password" aria-label="Code" value="s3cret-code" style="position:absolute;left:0;top:0;width:100px;height:40px;margin:0;box-sizing:border-box;border:0;background:#fff"></body></html>`;
const INNER_SEL = `${head('Inner')}<div class="m55" style="position:absolute;left:0;top:0;width:100px;height:40px;background:#fff;color:#000">4111 1111</div></body></html>`;
const INNER_SLOW = (ms) => `${head('Slow')}<p>late</p><script>const t = Date.now(); while (Date.now() - t < ${ms}) {}</script></body></html>`;
/** n small covered chips in rows of forty */
const chip = (i) => ({ x: 20 + (i % 40) * 14, y: 60 + Math.floor(i / 40) * 14 });
const CHIPS = (n) => `${head('Chips')}<h1 style="position:absolute;left:20px;top:10px;margin:0">Chips</h1>${Array.from({ length: n }, (_, i) => `<i class="m0" style="position:absolute;left:${chip(i).x}px;top:${chip(i).y}px;width:10px;height:10px;background:#fff"></i>`).join('')}
<button type="button" style="position:absolute;left:800px;top:500px;width:100px;height:30px" onclick="fetch('/api/press', {method: 'POST'})">Press</button></body></html>`;
// a covered strip one pixel wide, standing between the two ends of a drag; and a component whose host is covered
const THIN = `${head('Thin')}<h1 style="position:absolute;left:20px;top:10px;margin:0">Thin</h1><div class="m1" style="position:absolute;left:501px;top:60px;width:1px;height:500px;background:#fff"></div>
<div id="pad" style="position:absolute;left:0;top:60px;width:1280px;height:500px"></div>
<x-secret style="position:absolute;left:100px;top:600px;width:200px;height:40px"></x-secret>
<input type="password" aria-label="Empty code" style="position:absolute;left:400px;top:600px;width:200px;height:40px;margin:0;box-sizing:border-box">
<script>customElements.define('x-secret', class extends HTMLElement { connectedCallback() { this.attachShadow({ mode: 'open' }).innerHTML = '<span style="display:block;width:200px;height:40px;background:#fff">9999 0000</span>'; } });
for (const t of ['mousedown', 'mouseup', 'mousemove', 'click']) addEventListener(t, (e) => fetch('/api/' + t + '?x=' + Math.round(e.clientX), { method: 'POST' }), true);</script></body></html>`;

const state = { got: [] };
const srv = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  const page = (t) => { res.writeHead(200, { 'content-type': 'text/html' }); res.end(t); };
  const n = Number(u.searchParams.get('n'));
  if (u.pathname === '/frames') return page(FRAMES(n, '/inner-pw'));
  if (u.pathname === '/frames-sel') return page(FRAMES(n, '/inner-sel'));
  if (u.pathname === '/frames-slow') return page(`${head('Slow')}<h1>Slow</h1><iframe src="/inner-slow?ms=${n}" title="slow" style="position:absolute;left:20px;top:60px;width:300px;height:100px;border:0"></iframe><iframe src="/inner-pw" title="below" style="position:absolute;left:20px;top:3000px;width:100px;height:40px;border:0"></iframe></body></html>`);
  if (u.pathname === '/inner-pw') return page(INNER_PW);
  if (u.pathname === '/inner-sel') return page(INNER_SEL);
  if (u.pathname === '/inner-slow') return page(INNER_SLOW(Number(u.searchParams.get('ms'))));
  if (u.pathname === '/chips') return page(CHIPS(n));
  if (u.pathname === '/thin') return page(THIN);
  if (u.pathname.startsWith('/api/')) { state.got.push(u.pathname.slice(5) + u.search); res.writeHead(200); return res.end('ok'); }
  res.writeHead(404); res.end('no');
});
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
srv.keepAliveTimeout = 60_000;
const base = `http://127.0.0.1:${srv.address().port}`;
const settle = (ms = 250) => new Promise((r) => setTimeout(r, ms));
const arrived = async () => { await settle(); return state.got.splice(0); };

// the colours of a place in a JPEG, decoded in a browser of the test's own
const browser = await chromium.launch();
const tab = await browser.newPage();
/** the share of a box of the image that has the cover's grey (#6b7280, as a JPEG keeps it) */
const grey = (img, box) => tab.evaluate(async ([src, b]) => {
  const im = new Image(); im.src = src; await im.decode();
  const c = document.createElement('canvas'); c.width = im.width; c.height = im.height;
  const g = c.getContext('2d'); g.drawImage(im, 0, 0);
  const d = g.getImageData(b.x, b.y, b.w, b.h).data; let n = 0;
  for (let i = 0; i < d.length; i += 4) if (Math.abs(d[i] - 0x6b) < 14 && Math.abs(d[i + 1] - 0x72) < 14 && Math.abs(d[i + 2] - 0x80) < 14) n++;
  return n / (b.w * b.h);
}, [`data:image/jpeg;base64,${img.toString('base64')}`, box]);

const selectors = Array.from({ length: 60 }, (_, i) => `.m${i}`).concat(['x-secret']);
// (pages of hundreds of embedded documents: an ordinary screenshot of one can take longer than the usual five seconds
// on a small CI machine, which is not what is tested here)
const s = await connect({ prefix: 'fq-limits-', env: { FASTQA_TIMEOUT_MS: '30000' }, config: { privacy: { maskSelectors: selectors } } });
const shot = async () => frameOf(await s.raw('screenshot', { visual: true }));
const act = (steps) => s.call('act', { steps });

// ---------------------------------------------------------------- S01: every embedded document on the screen
{
  await s.call('open', { url: `${base}/frames?n=40` });
  const f = await shot();
  check('forty embedded documents with a password field each: a frame is given', !!f.id && !!f.image, f.text);
  const shares = [];
  for (let i = 0; i < 40; i++) shares.push(await grey(f.image, { x: cell(i).x + 10, y: cell(i).y + 8, w: 80, h: 24 }));
  const open = shares.map((v, i) => (v < 0.9 ? i : -1)).filter((i) => i >= 0);
  check('…and the field of every one is covered in the image, the fortieth as the first', open.length === 0, `not covered: ${open.join()} (shares ${open.map((i) => shares[i].toFixed(2)).join()})`);
  has('…the frame says whose the boxes are', f.text, 'in the 40 embedded documents on the screen, password fields and what privacy.maskSelectors names are covered by grey boxes', "FastQA's, not part of the page");
}
{
  // more than are looked through: no frame, and it says why
  await s.call('open', { url: `${base}/frames?n=201` });
  const r = await s.raw('screenshot', { visual: true });
  const f = frameOf(r);
  check('more embedded documents than are checked: no frame and no image', !f.id && !f.image, f.text);
  has('…it says why, and what still works', f.text, 'no frame', 'the page embeds 201 documents', 'act by name');
  const plain = await s.raw('screenshot', {});
  check('…the plain screenshot is still given', plain.content.some((c) => c.type === 'image'), plain.content.filter((c) => c.type === 'text').map((c) => c.text).join('\n'));
}
{
  // an embedded document that does not answer cannot be covered: no frame until it does
  await s.call('open', { url: `${base}/frames-slow?n=0` });
  const f = await shot();
  check('an embedded document that is far down the page is not asked about: a frame is given', !!f.id, f.text);
}

// ---------------------------------------------------------------- S03: every selector, in embedded documents as well
{
  await s.call('open', { url: `${base}/frames-sel?n=3` });
  const f = await shot();
  check('sixty-one selectors: a frame is given', !!f.id && !!f.image, f.text);
  const shares = [];
  for (let i = 0; i < 3; i++) shares.push(await grey(f.image, { x: cell(i).x + 10, y: cell(i).y + 8, w: 80, h: 24 }));
  check('…what the fifty-sixth selector names inside an embedded document is covered', shares.every((v) => v > 0.9), shares.map((v) => v.toFixed(2)).join());
}

// ---------------------------------------------------------------- S04: every covered place counts for a point
{
  await s.call('open', { url: `${base}/chips?n=260` });
  const f = await shot();
  check('260 covered places: a frame is given', !!f.id, f.text);
  check('…the last of them is covered in the image', (await grey(f.image, { x: chip(259).x + 1, y: chip(259).y + 1, w: 8, h: 8 })) > 0.9);
  const r = await act([{ do: 'click', point: { frame: f.id, x: chip(259).x + 5, y: chip(259).y + 5 } }]);
  has('…and a point on it is refused before any input', r, 'refused before input (masked_target)', 'nothing was sent');
  const g = await shot();
  const ok = await act([{ do: 'click', point: { frame: g.id, x: 850, y: 515 } }]);
  has('a point beside them is acted on', ok, /^PASSED 1\/1/);
  check('…and arrives', (await arrived()).join() === 'press');
  // more places than are worked out: no frame
  await s.call('open', { url: `${base}/chips?n=2040` });
  const none = frameOf(await s.raw('screenshot', { visual: true }));
  check('more covered places than are worked out: no frame and no image', !none.id && !none.image, none.text);
  has('…it says why', none.text, 'no frame', 'more places than are worked out');
}

// ---------------------------------------------------------------- S05: a drag across a cover one pixel wide
{
  await s.call('open', { url: `${base}/thin` });
  await arrived();
  const f = await shot();
  const r = await act([{ do: 'drag', point: { frame: f.id, x: 20, y: 300 }, to: { x: 1220, y: 300 } }]);
  has('a drag whose path crosses a covered strip one pixel wide is refused before any input', r, 'refused before input (masked_target)', 'the drag touches', 'nothing was sent');
  const got = await arrived();
  check('…no pointer event reached the page', got.length === 0, got.join());
  const g = await shot();
  const ok = await act([{ do: 'drag', point: { frame: g.id, x: 520, y: 300 }, to: { x: 1220, y: 300 } }]);
  has('a drag that stays beside the strip is sent', ok, /^PASSED 1\/1/);
  const ev = await arrived();
  check('…button down at its start, up at its end, and moves between', ev.includes('mousedown?x=520') && ev.includes('mouseup?x=1220') && ev.filter((e) => e.startsWith('mousemove')).length >= 8, ev.join());
  // a component whose host is covered: a point on what its shadow root draws is refused
  const h = await shot();
  check('the content of a covered component is covered in the image', (await grey(h.image, { x: 110, y: 606, w: 180, h: 28 })) > 0.9);
  check('…and an empty password field as well: a frame covers every one', (await grey(h.image, { x: 410, y: 606, w: 180, h: 28 })) > 0.9);
  const no = await act([{ do: 'click', point: { frame: h.id, x: 200, y: 620 } }]);
  has('a point on the content of a covered component is refused', no, 'refused before input (masked_target)');
  check('…nothing reached the page', (await arrived()).length === 0);
}

await browser.close();
await s.close();
srv.close();
process.exit(done() ? 1 : 0);
