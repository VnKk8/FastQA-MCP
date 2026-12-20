// A frame on a page that never stops changing (R62): the watch that follows the document for a frame must not grow
// with the page's changes, must be one at a time, and must be gone when its frame is: also in a browser FastQA is
// attached to, where the page stays open after the session ends. Looked at from outside, over a connection of the
// test's own to the same browser: what the watch's world holds, and how much memory the page uses after a collection.
import http from 'node:http';
import { chromium } from 'playwright';
import { connect, suite } from './lib.mjs';

const { has, check, done } = suite('visual-churn');
let saved = 0;
const PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Churn</title><link rel="icon" href="data:,"><style>body{margin:0;font:14px system-ui}</style></head><body>
<h1 style="position:absolute;left:20px;top:10px;margin:0">Churn</h1>
<button type="button" style="position:absolute;left:300px;top:80px;width:200px;height:60px" onclick="fetch('/api/save', { method: 'POST' })">Save</button>
<div id="grid" style="position:absolute;left:20px;top:300px;width:1200px">${Array.from({ length: 600 }, (_, i) => `<span id="c${i}" style="display:inline-block;width:38px;height:14px;font-size:9px">${i}</span>`).join('')}</div>
<ul id="list" style="position:absolute;left:520px;top:60px;width:260px;height:200px;overflow:hidden;margin:0"></ul>
<script>
// every frame: six hundred cells get a new text node and an attribute, and a list takes a new row and drops its oldest
let n = 0; const list = document.getElementById('list');
const tick = () => { n++;
  for (let i = 0; i < 600; i++) { const c = document.getElementById('c' + i); c.replaceChildren(document.createTextNode(String((n + i) % 1000))); c.setAttribute('data-n', String(n)); }
  const li = document.createElement('li'); li.textContent = 'row ' + n; list.append(li); if (list.children.length > 12) list.firstElementChild.remove();
  window.ticks = n; requestAnimationFrame(tick); };
requestAnimationFrame(tick);
</script></body></html>`;
const srv = http.createServer((q, r) => { if (q.url.startsWith('/api/save')) { saved++; r.writeHead(200); return r.end('ok'); } r.writeHead(200, { 'content-type': 'text/html' }); r.end(PAGE); }).listen(0);
await new Promise((r) => srv.once('listening', r)); srv.keepAliveTimeout = 60000;
const base = `http://127.0.0.1:${srv.address().port}`;
const port = 9300 + Math.floor(Math.random() * 500);
const app = await chromium.launch({ args: [`--remote-debugging-port=${port}`, '--js-flags=--expose-gc'] });
const s = await connect({ prefix: 'fq-churn-', env: { FASTQA_CDP_URL: `http://127.0.0.1:${port}` } });
const outside = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
const settle = (ms) => new Promise((r) => setTimeout(r, ms));
const frameOf = (r) => ({ id: /frame (V-[0-9a-f]{8})/.exec(r.content.map((c) => c.text ?? '').join('\n'))?.[1], text: r.content.map((c) => c.text ?? '').join('\n') });

await s.call('open', { url: `${base}/`, fresh: true });
const page = outside.contexts().flatMap((c) => c.pages()).find((p) => p.url().startsWith(base));
const cdp = await page.context().newCDPSession(page);
const worlds = new Map();
cdp.on('Runtime.executionContextCreated', (e) => worlds.set(e.context.name, e.context.id));
await cdp.send('Runtime.enable'); await cdp.send('HeapProfiler.enable');
/** an expression in the watch's own world (undefined when there is no such world) */
const inWatch = async (expression) => { const contextId = worlds.get('fastqa-watch'); if (contextId === undefined) return undefined; const r = await cdp.send('Runtime.evaluate', { expression, contextId, returnByValue: true }).catch(() => undefined); return r?.result?.value; };
const heap = async () => { for (let i = 0; i < 3; i++) await cdp.send('HeapProfiler.collectGarbage'); return (await cdp.send('Runtime.getHeapUsage')).usedSize; };
const ticks = () => page.evaluate(() => window.ticks);

const h0 = await heap();
const f1 = frameOf(await s.raw('screenshot', { visual: true }));
check('a frame is given on a page that never stops changing', !!f1.id, f1.text);
await settle(200);
check('its watch is in the page, one of it', (await inWatch('typeof __fqw')) === 'object' && (await inWatch('__fqw.id === __fqn')) === true, String(await inWatch('typeof __fqw')));
const t0 = await ticks();
await settle(4000);
const turned = (await ticks()) - t0;
const h1 = await heap();
console.log(`# the page changed ${turned} times (${turned * 600} cells written anew, ${turned} rows put in and taken out) while the frame was kept; memory after a collection ${(h0 / 1e6).toFixed(1)} → ${(h1 / 1e6).toFixed(1)} MB`);
check('the page went on changing all the while', turned > 30, String(turned));
check('what the watch keeps does not grow with the changes (under 6 MB more after a collection)', h1 - h0 < 6e6, `${((h1 - h0) / 1e6).toFixed(1)} MB`);
let out = await s.call('act', { steps: [{ do: 'click', point: { frame: f1.id, x: 400, y: 110 } }] });
has('a point far from what changes is acted on', out, 'PASSED 1/1', 'click [visual]');
await settle(300);
check('…and arrived once', saved === 1, String(saved));
check('a frame that was used ends its watch', (await inWatch('typeof __fqw')) === 'undefined', String(await inWatch('typeof __fqw')));
// a frame that replaces another: one watch, the newer
const f2 = frameOf(await s.raw('screenshot', { visual: true }));
const id2 = await inWatch('__fqw && __fqw.id');
const f3 = frameOf(await s.raw('screenshot', { visual: true }));
const id3 = await inWatch('__fqw && __fqw.id');
check('a new frame replaces the watch of the one before it', !!f2.id && !!f3.id && typeof id2 === 'number' && id3 === id2 + 1 && (await inWatch('__fqw.id === __fqn')) === true, `${id2} → ${id3}`);
out = await s.call('act', { steps: [{ do: 'click', point: { frame: f2.id, x: 400, y: 110 } }] });
has('…and the frame it replaced is no frame any more', out, 'refused before input', 'nothing was sent');
// the list that takes rows in and drops them: a point on it is refused (its rows are not the ones of the image)
out = await s.call('act', { steps: [{ do: 'click', point: { frame: f3.id, x: 620, y: 100 } }] });
has('a point on the part that changes is refused before input', out, 'refused before input (stale_frame)', 'nothing was sent');
check('…nothing more arrived', saved === 1, String(saved));
// the session ends and the page stays (the browser is the person's): nothing of the watch stays in it
await s.raw('screenshot', { visual: true });
check('a frame is kept before the session ends', (await inWatch('typeof __fqw')) === 'object');
await s.call('close', {});
await settle(400);
check('the page is still open after the session ended (an attached browser)', !page.isClosed() && (await ticks()) > 0);
check('…and the watch is gone from it', (await inWatch('typeof __fqw')) === 'undefined', String(await inWatch('typeof __fqw')));
const h2 = await heap();
check('…with what it kept (memory after a collection within 6 MB of the start)', h2 - h0 < 6e6, `${((h2 - h0) / 1e6).toFixed(1)} MB`);
console.log(`# memory after the session ended: ${(h2 / 1e6).toFixed(1)} MB`);

await s.close(); await outside.close().catch(() => {}); await app.close(); srv.close();
process.exit(done() ? 1 : 0);
