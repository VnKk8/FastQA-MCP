// A step by a point on a page that changes its address without loading another document (history.pushState,
// replaceState, a fragment): single-page apps do so on a click. The document, and with it everything the point was
// checked on, is still there, so the rest of the step is sent: the second click of a double click, the moves of a drag.
// Another document in its place still stops the step. Found by the independent review of 1.4.4 (a double click whose
// first click pushed state sent one click only).
// Usage: node bench/visual-samedoc.mjs      (after npm run build)
import http from 'node:http';
import { connect, suite } from './lib.mjs';

const { check, done } = suite('visual-samedoc');
const got = [];
const page = (onClick, onDown = '') => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>List</title><link rel="icon" href="data:,">
<style>body{margin:0;font:16px system-ui} #item{position:absolute;left:100px;top:100px;width:300px;height:60px;background:#cde} #to{position:absolute;left:600px;top:100px;width:200px;height:60px;background:#dec}</style></head><body>
<div id="item" role="button" aria-label="Item">Item</div><div id="to">To</div>
<script>const it = document.getElementById('item'); const r = (w) => fetch('/r?w=' + w, { method: 'POST', keepalive: true });
it.addEventListener('click', () => { r('click'); ${onClick} });
it.addEventListener('dblclick', () => r('dblclick'));
it.addEventListener('mousedown', () => { r('down'); ${onDown} });
let moves = 0; document.addEventListener('mousemove', (e) => { if (e.buttons === 1) moves++; });
document.addEventListener('mouseup', (e) => r('up-' + (moves > 2 ? 'dragged' : 'still') + '-' + e.target.id));</script></body></html>`;
const PAGES = {
  '/push': page("history.pushState({}, '', '?sel=1');"),
  '/replace': page("history.replaceState({}, '', '?sel=2');"),
  '/hash': page("location.hash = 'sel';"),
  '/plain': page(''),
  '/leave': page("location.href = '/other';"),
  '/drag': page('', "history.pushState({}, '', '?drag=1');"),
  '/other': '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Other</title><link rel="icon" href="data:,"></head><body><h1>Other</h1><script>document.addEventListener("click", () => fetch("/r?w=click-other", { method: "POST", keepalive: true }));</script></body></html>',
};
const srv = http.createServer((q, res) => {
  const u = new URL(q.url, 'http://x');
  if (u.pathname === '/r') { got.push(u.searchParams.get('w')); res.writeHead(204); return res.end(); }
  res.writeHead(200, { 'content-type': 'text/html' }); res.end(PAGES[u.pathname] ?? PAGES['/plain']);
});
await new Promise((r) => srv.listen(0, '127.0.0.1', r)); srv.keepAliveTimeout = 120_000;
const base = `http://127.0.0.1:${srv.address().port}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const s = await connect({ prefix: 'fq-samedoc-' });
const frame = async (path) => {
  await s.call('open', { url: base + path, fresh: true });
  const shot = await s.call('screenshot', { visual: true });
  const id = /Visual frame (V-[0-9a-f]{8})/.exec(shot)?.[1];
  const k = /shown smaller/.test(shot) ? Number(/· (\d+)×/.exec(shot)[1]) / Number(/window is (\d+)×/.exec(shot)[1]) : 1;
  got.length = 0;
  return { id, pt: (x, y) => ({ frame: id, x: Math.round(x * k), y: Math.round(y * k) }), to: (x, y) => ({ x: Math.round(x * k), y: Math.round(y * k) }) };
};
try {
  for (const [path, what] of [['/plain', 'no change of the address (control)'], ['/push', 'history.pushState on the first click'], ['/replace', 'history.replaceState on the first click'], ['/hash', 'a fragment set on the first click']]) {
    const f = await frame(path);
    const out = await s.call('act', { steps: [{ do: 'dblclick', point: f.pt(250, 130), intent: 'the item' }] });
    await sleep(400);
    check(`a double click by a point, ${what}: both clicks are sent`, /^PASSED 1\/1/.test(out) && got.join(',') === 'down,click,down,click,dblclick'.replace(/down,/g, 'down,up-still-item,'), `${out.split('\n')[0]} | ${got.join(',')}`);
  }
  {
    const f = await frame('/leave');
    const out = await s.call('act', { steps: [{ do: 'dblclick', point: f.pt(250, 130), intent: 'the item' }] });
    await sleep(600);
    check('the first click loads another document: the second click is not sent, and the result says one reached the page', !/^PASSED/.test(out) && /one click/.test(out) && !got.includes('click-other') && got.filter((x) => x === 'click').length === 1, `${out.split('\n').slice(0, 2).join(' / ')} | ${got.join(',')}`);
  }
  {
    const f = await frame('/drag');
    const out = await s.call('act', { steps: [{ do: 'drag', point: f.pt(250, 130), to: f.to(700, 130), intent: 'the item to the other box' }] });
    await sleep(400);
    check('a drag whose press pushes state: it is sent whole and released at its end', /^PASSED 1\/1/.test(out) && got.join(',') === 'down,up-dragged-to', `${out.split('\n')[0]} | ${got.join(',')}`);
  }
} finally { await s.close().catch(() => {}); srv.close(); }
done();
