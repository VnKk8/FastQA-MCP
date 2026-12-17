// The headed indicator (indicator.ts): what a person who watches the browser window is shown of visual targeting. A
// soft teal glow around the page and a small label while the agent holds a visual frame; a cursor with a halo where an
// action aimed by a point landed. It is one element under <html>, built in a world of its own, and it is kept away
// from everything fastqa does: drawn only when a call has ended, taken away (confirmed) before the next one reads,
// acts or captures. So no result, listing, finding or image may differ with it, a click goes through it, and the only
// thing a page can see of it is that element coming and going between calls. A headless browser gets none of it.
// The last part opens a browser window for a few seconds; FASTQA_TEST_HEADED=0 skips it (and a Linux without a display).
import http from 'node:http';
import { readFileSync } from 'node:fs';
import { connect, suite } from './lib.mjs';
import { startVisualApp, frameOf, AT } from './visual-pages.mjs';
import { Indicator, LANDED_MS, OFF_MAX_MS } from '../dist/indicator.js';

const { has, check, done } = suite('visual-indicator');
const app = await startVisualApp();
const { chromium } = await import('playwright');
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

// a page under a strict policy (no inline style or script, Trusted Types), whose script breaks what a layer could be
// built with in the page's own world and watches the children of <html>; a control lies in its top right corner
const strict = http.createServer((q, r) => {
  if (q.url === '/s.css') { r.writeHead(200, { 'content-type': 'text/css' }); return r.end('body{margin:0;background:#101418;color:#dde;font:14px system-ui}h1,p{margin:24px}button{position:fixed;right:20px;top:14px}'); }
  if (q.url === '/s.js') { r.writeHead(200, { 'content-type': 'text/javascript' }); return r.end("Element.prototype.attachShadow = () => { throw new Error('patched') }; document.createElement = () => { throw new Error('patched') }; window.CSSStyleSheet = function () { throw new Error('patched') }; window.seen = []; new MutationObserver((l) => { for (const m of l) { for (const n of m.addedNodes) if (n.nodeName !== 'BODY') seen.push('+' + n.nodeName); for (const n of m.removedNodes) seen.push('-' + n.nodeName); } }).observe(document.documentElement, { childList: true });"); }
  r.writeHead(200, { 'content-type': 'text/html', 'content-security-policy': "default-src 'self'; style-src 'self'; script-src 'self'; require-trusted-types-for 'script'" });
  r.end('<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width"><title>Orders</title><link rel="stylesheet" href="/s.css"><script src="/s.js"></script></head><body><h1>Orders</h1><button>Account</button><p>A dark page under a strict policy.</p></body></html>');
});
strict.keepAliveTimeout = 60_000;
await new Promise((ok) => strict.listen(0, '127.0.0.1', ok));
const strictUrl = `http://127.0.0.1:${strict.address().port}/`;

// pixels in an image, counted in a browser of the test's own: the indicator's green, and dark ones, in a part of it
const counter = await chromium.launch();
const tab = await counter.newPage();
const count = (buf, type, clip) => tab.evaluate(async ([src, clip]) => {
  const im = new Image(); im.src = src; await im.decode();
  const c = document.createElement('canvas'); c.width = im.width; c.height = im.height;
  const g = c.getContext('2d'); g.drawImage(im, 0, 0);
  // 'edges': the outer strips of the image, where the glow is strongest and these pages draw nothing
  const n = Math.max(3, Math.round(c.width / 200));
  const parts = clip === 'edges' ? [[0, 0, c.width, n], [0, c.height - n, c.width, n], [0, n, n, c.height - 2 * n], [c.width - n, n, n, c.height - 2 * n]] : [clip ?? [0, 0, c.width, c.height]];
  let teal = 0, dark = 0;
  for (const [x, y, w, h] of parts) { const d = g.getImageData(x, y, w, h).data; for (let i = 0; i < d.length; i += 4) {
    // the indicator's green, solid or as a light glow over the page: more green than red by far, blue between them
    if (d[i + 1] - d[i] > 12 && d[i + 2] > d[i] + 6 && d[i + 1] >= d[i + 2]) teal++;
    if (d[i] + d[i + 1] + d[i + 2] < 240) dark++;
  } }
  return { teal, dark };
}, [`data:image/${type};base64,${buf.toString('base64')}`, clip]);
const teal = async (buf, type = 'jpeg', clip) => (await count(buf, type, clip)).teal;
// an image without the indicator: its outer strips hold next to none of its green (the glow has twenty thousand
// pixels there; the text of a button in a corner has a few of any colour at its edges)
const clear = async (buf) => (await teal(buf, 'jpeg', 'edges')) < 300;

// ---------------------------------------------------------------- the layer itself, in a real page
{
  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: 800, height: 500 } });
  const p = await ctx.newPage();
  await p.goto(`${app.base}/rows`);
  await pause(300); app.state.seen.length = 0; app.state.events.length = 0;
  const shot = () => p.screenshot({ type: 'png', caret: 'initial' }); // (a capture that touches no style of the page)
  const about = () => p.evaluate(([x, y]) => JSON.stringify({ at: document.elementFromPoint(x, y)?.tagName, text: document.body.innerText, w: document.documentElement.scrollWidth, h: document.documentElement.scrollHeight, sx: scrollX, sy: scrollY,
    focus: document.activeElement?.tagName, kids: document.body.children.length, corner: document.elementFromPoint(innerWidth - 60, 26)?.tagName }), [AT.rows.edit[0].x, AT.rows.edit[0].y]);
  const layers = () => p.evaluate(() => document.getElementsByTagName('fastqa-visual').length);
  const cleanShot = await shot(); const clean = await teal(cleanShot, 'png'); const cleanAbout = await about();
  const cleanAria = await p.locator('body').ariaSnapshot();
  const ind = new Indicator();
  await ind.off();
  check('nothing was drawn: taking it away asks the page for nothing', ind.on === false && (await layers()) === 0);
  const t0 = performance.now(); ind.show(p); const asked = performance.now() - t0;
  check('drawing does not wait for the browser', ind.on === true && asked < 5, `${asked.toFixed(2)}ms`);
  await pause(450);
  const glowShot = await shot(); const glow = await teal(glowShot, 'png');
  check('the glow lies around the whole page', glow > clean + 8000, `${clean} → ${glow}`);
  for (const [side, clip] of [['top', [200, 0, 400, 6]], ['bottom', [200, 494, 400, 6]], ['left', [0, 150, 6, 200]], ['right', [794, 150, 6, 200]]]) {
    const n = await teal(glowShot, 'png', clip);
    check(`…on its ${side} edge`, n > 600, String(n));
  }
  check('…and tapers off: the middle of the page is as it was', (await teal(glowShot, 'png', [100, 80, 600, 340])) === (await teal(cleanShot, 'png', [100, 80, 600, 340])));
  const label = [800 - 14 - 124, 14, 124, 26];
  check('the label stands in the top right corner, where the page has no control', (await count(glowShot, 'png', label)).dark > 40 && (await count(cleanShot, 'png', label)).dark === 0, JSON.stringify(await count(glowShot, 'png', label)));
  check('one element under <html>, hidden from assistive technology, with no place in the layout and nothing to read', (await p.evaluate(() => { const e = document.querySelector('html > fastqa-visual'); const r = e.getBoundingClientRect(); return `${e.getAttribute('aria-hidden')} ${r.width}x${r.height} ${e.shadowRoot} ${e.children.length} ${e.textContent.length}`; })) === 'true 0x0 null 0 0');
  check('the page reads as before: its text, its size, its scroll, its focus, what lies where', (await about()) === cleanAbout, await about());
  check('…and so does its accessibility tree', (await p.locator('body').ariaSnapshot()) === cleanAria);
  // the cursor where an action landed
  ind.show(p, AT.rows.edit[0]); await pause(400);
  const curShot = await shot();
  const near = [AT.rows.edit[0].x - 30, AT.rows.edit[0].y - 30, 60, 60];
  check('the cursor and its halo are drawn at the point', (await teal(curShot, 'png', near)) > (await teal(glowShot, 'png', near)) + 300, `${await teal(glowShot, 'png', near)} → ${await teal(curShot, 'png', near)}`);
  check('…with one layer in the page, not two', (await layers()) === 1);
  check('what lies at the point is still the button', JSON.parse(await about()).at === 'BUTTON');
  await p.mouse.click(AT.rows.edit[0].x, AT.rows.edit[0].y);
  await p.evaluate(() => window.flush()); await pause(300);
  check('a click goes through the cursor to the page', app.state.events.some((e) => e.t === 'click' && e.trusted && e.x === AT.rows.edit[0].x) && app.state.edits.includes('1000'), JSON.stringify(app.state.events));
  check('the page got no global of it', !app.state.seen.includes('global'), app.state.seen.join());
  const t1 = performance.now(); await ind.off(); const ms = performance.now() - t1;
  check('taken away, it is gone when the call returns', (await layers()) === 0 && ind.on === false && ind.broken === false);
  check('…within a few milliseconds', ms < 100, `${ms.toFixed(1)}ms`);
  // taken away before the browser was asked: it is not drawn afterwards
  await p.goto(`${app.base}/rows`); await pause(200);
  const again = await shot();
  ind.show(p); await ind.off(); await pause(200);
  check('taken away before it was drawn: nothing is drawn afterwards', (await layers()) === 0 && Buffer.compare(await shot(), again) === 0);
  // the document is replaced while it is shown
  ind.show(p); await pause(200); await p.goto(`${app.base}/board`); await ind.off();
  check('a page that navigated took it along: taking it away is still confirmed', ind.broken === false && (await layers()) === 0);
  ind.show(p); await pause(200);
  check('…and it is drawn in the new document when asked again', (await layers()) === 1);
  await ind.off();
  // it goes by itself when no call comes
  ind.show(p, { x: 100, y: 100 }); await pause(LANDED_MS + 1100);
  check('without another call it fades and is removed by itself', (await layers()) === 0 && ind.on === false);
  // many episodes
  const t2 = performance.now();
  for (let i = 0; i < 100; i++) { ind.show(p, i % 2 ? { x: 50 + i, y: 60 } : undefined); if (i % 3 === 0) await pause(1); await ind.off(); }
  const hundred = Math.round(performance.now() - t2);
  check('a hundred episodes leave nothing behind', (await layers()) === 0 && ind.broken === false, `${hundred}ms`);
  console.log(`     (a hundred episodes: ${hundred}ms)`);

  // a strict page
  const q = await ctx.newPage();
  await q.goto(strictUrl); await pause(200);
  const before = await q.screenshot({ type: 'png', caret: 'initial' });
  const ind2 = new Indicator(); ind2.show(q, { x: 400, y: 250 }); await pause(450);
  const during = await q.screenshot({ type: 'png', caret: 'initial' });
  check('a strict policy, Trusted Types and a page that broke attachShadow, createElement and CSSStyleSheet: drawn all the same', (await teal(during, 'png')) > (await teal(before, 'png')) + 8000 && (await teal(during, 'png', [370, 220, 60, 60])) > 300, `${await teal(before, 'png')} → ${await teal(during, 'png')}`);
  const tr = [800 - 14 - 124, 14, 124, 26], br = [800 - 14 - 124, 500 - 14 - 26, 124, 26];
  check('…the label avoids the corner that holds a control and takes the next', (await count(during, 'png', tr)).dark === (await count(before, 'png', tr)).dark && (await count(during, 'png', br)).dark < (await count(before, 'png', br)).dark - 1000, `${JSON.stringify(await count(before, 'png', br))} → ${JSON.stringify(await count(during, 'png', br))}`);
  await ind2.off();
  check('what such a page can see of it: one element that came and went, nothing else', (await q.evaluate(() => window.seen.join())) === '+FASTQA-VISUAL,-FASTQA-VISUAL', await q.evaluate(() => window.seen.join()));
  check('…and it looks as before', Buffer.compare(await q.screenshot({ type: 'png', caret: 'initial' }), before) === 0);
  await b.close();
}
{
  // a browser that gives no connection: no indicator and no error
  const nolink = { isClosed: () => false, context: () => ({ newCDPSession: async () => { throw new Error('not chromium'); } }) };
  const ind = new Indicator(); ind.show(nolink);
  check('a browser without such a connection: no indicator and no error', (await ind.off()) === undefined && ind.broken === false);
  // taking it away cannot be confirmed: nothing more is drawn
  const calls = [];
  const stuck = { isClosed: () => false, evaluate: async () => { throw new Error('no answer'); }, context: () => ({ newCDPSession: async () => ({
    send: async (m, a) => {
      calls.push(m === 'Runtime.evaluate' ? (a.expression.includes('attachShadow') ? 'draw' : 'clear') : m);
      if (m === 'Page.getFrameTree') return { frameTree: { frame: { id: 'F' } } };
      if (m === 'Page.createIsolatedWorld') return { executionContextId: 7 };
      if (calls.at(-1) === 'clear') throw new Error('gone');
      return { result: { value: 'label' } };
    },
    detach: async () => { calls.push('detach'); } }) }) };
  const ind2 = new Indicator(); ind2.show(stuck); await pause(30); await ind2.off();
  check('a layer that cannot be confirmed gone: the connection is dropped and the session draws no more', ind2.broken === true && calls.join() === 'Page.getFrameTree,Page.createIsolatedWorld,draw,clear,detach', calls.join());
  calls.length = 0; ind2.show(stuck); await pause(30);
  check('…asked again, it does nothing', ind2.on === false && calls.length === 0, calls.join());
  // a page that does not answer: the call is not held for good
  const silent = { isClosed: () => false, evaluate: () => new Promise(() => {}), context: () => ({ newCDPSession: async () => ({
    send: (m, a) => (m === 'Page.getFrameTree' ? Promise.resolve({ frameTree: { frame: { id: 'F' } } }) : m === 'Page.createIsolatedWorld' ? Promise.resolve({ executionContextId: 7 }) : a.expression.includes('attachShadow') ? Promise.resolve({ result: { value: 'label' } }) : new Promise(() => {})),
    detach: async () => {} }) }) };
  const ind3 = new Indicator(); ind3.show(silent); await pause(30);
  const t0 = performance.now(); await ind3.off(); const waited = performance.now() - t0;
  check('a page that does not answer: the call waits a bounded time, goes on, and the session draws no more', waited >= OFF_MAX_MS - 50 && waited < OFF_MAX_MS + 1500 && ind3.broken === true, `${Math.round(waited)}ms`);
}

// what a session says of one short test, without what differs from run to run
const story = async (s) => {
  const out = [];
  // (?quiet: the page of this story does not report changes of its document to its server, which would be a request
  // of the page's own, made because it saw the element: what a page can see of it is the part above)
  out.push(await s.call('open', { url: `${app.base}/rows?quiet` }));
  const f = frameOf(await s.raw('screenshot', { visual: true }));
  out.push(f.text.split('\n')[0]);
  await pause(500);
  out.push(await s.call('act', { steps: [{ do: 'click', point: { frame: f.id, ...AT.rows.edit[0] }, intent: 'Edit of the first invoice' }, { do: 'expect_text', value: 'Editing: Invoice 1000' }] }));
  await pause(500);
  out.push(await s.call('snapshot', { mode: 'full' }));
  out.push(await s.call('act', { steps: [{ do: 'click', target: 'Flush log' }] }));
  await pause(300);
  out.push((await s.call('evidence', { view: 'timeline' })).split('\n').filter((l) => /A-\d+ /.test(l)).join('\n'));
  return out.join('\n=====\n').replace(/V-[0-9a-f]{8}/g, 'V-x').replace(/\d+(\.\d+)?\s?ms\b/g, 'Nms').replace(/session time [^\n·]+/g, 'session time T').replace(/:\d{4,5}\//g, ':PORT/').replace(/\b\d{2}:\d{2}:\d{2}(\.\d+)?\b/g, 'HH:MM:SS').replace(/\+\d+(\.\d+)?s\b/g, '+Ns').replace(/ {2,}/g, ' ');
};
const layerLog = () => app.state.events.filter((e) => /^layer|^mousedown$|^click$/.test(e.t)).map((e) => e.t).join(' ');
let headlessStory = '';
{
  // a headless session over MCP: frames and points work, and the page never gets the element
  app.state.events.length = 0; app.state.edits.length = 0;
  const s = await connect({ prefix: 'fq-ind-headless-', env: { FASTQA_HEADED: '' } });
  headlessStory = await story(s);
  has('headless: frames and points work, with nothing to show', headlessStory, 'PASSED 2/2', 'input sent to button "Edit"');
  check('…and the page never held the element', layerLog() === 'mousedown click', layerLog());
  await s.close();
}

const headed = process.env.FASTQA_TEST_HEADED !== '0' && (process.platform !== 'linux' || !!process.env.DISPLAY || !!process.env.WAYLAND_DISPLAY);
if (!headed) console.log('skip the headed part: no display, or FASTQA_TEST_HEADED=0');
else {
  // ---------------------------------------------------------------- over MCP, in a window a person can watch
  {
    app.state.events.length = 0; app.state.edits.length = 0;
    const s = await connect({ prefix: 'fq-ind-headed-', env: { FASTQA_HEADED: '1' } });
    const headedStory = await story(s);
    check('headed: every result reads as in a headless browser (listing, steps, QA line, timeline)', headedStory === headlessStory, `--- headless\n${headlessStory}\n--- headed\n${headedStory}`);
    // the glow after the frame, away before the click; the cursor after the action, away before the next call
    check('the element is in the page only between calls: never while a click is sent', layerLog() === 'layer+ layer- mousedown click layer+ layer-', layerLog());
    check('…and the click was sent once', app.state.edits.join() === '1000', app.state.edits.join());
    await s.close();
  }
  {
    app.state.edits.length = 0; app.state.events.length = 0;
    const s = await connect({ prefix: 'fq-ind-shots-', env: { FASTQA_HEADED: '1' } });
    const image = async (args) => { const r = await s.raw('screenshot', args); return { r, img: Buffer.from(r.content.find((c) => c.type === 'image').data, 'base64') }; };
    await s.call('open', { url: `${app.base}/rows` });
    check('before any frame: a screenshot has no green of the indicator (the page has none of its own)', await clear((await image({})).img));
    const first = await image({ visual: true });
    check('the frame itself is captured before anything is drawn', await clear(first.img));
    await pause(600); // the glow is on the window now
    const plain = await image({});
    check('a screenshot taken while the glow is shown does not hold it', await clear(plain.img));
    await image({ visual: true }); await pause(600);
    const second = await image({ visual: true });
    check('nor does a new frame taken while the glow of the one before is shown', (await clear(second.img)) && (await teal(second.img)) === (await teal(first.img)), `${await teal(first.img)} → ${await teal(second.img)}`);
    const f = frameOf(second.r);
    await pause(400);
    // an action by the point whose check fails: the failure screenshot is taken in the same call
    const out = await s.call('act', { steps: [{ do: 'click', point: { frame: f.id, ...AT.rows.edit[1] }, intent: 'Edit of invoice 1001' }, { do: 'expect_text', value: 'never shown', timeout: 600 }] });
    has('headed: the action by the point is sent and observed as in a headless browser', out, '✓ click [visual] "Edit of invoice 1001" — input sent to button "Edit"', '✗ expect_text "never shown"');
    check('…once', app.state.edits.join() === '1001', app.state.edits.join());
    const shot = /screenshot saved: (.+\.jpg)/.exec(out)?.[1];
    check('the failure screenshot of that call does not hold the indicator', !!shot && await clear(readFileSync(shot)), String(shot));
    await pause(500); // the cursor is on the window now
    const after = await image({ visual: true });
    const spot = [AT.rows.edit[1].x - 30, AT.rows.edit[1].y - 30, 60, 60];
    check('nor does the next frame, taken while the cursor is shown: its edges and the place of the cursor are as in the first', (await clear(after.img)) && (await teal(after.img, 'jpeg', spot)) <= (await teal(first.img, 'jpeg', spot)) + 5, `${await teal(first.img, 'jpeg', spot)} → ${await teal(after.img, 'jpeg', spot)}`);
    // a point that is refused: nothing landed, and its frame had ended, so nothing is shown after that call
    await s.call('act', { steps: [{ do: 'click', target: 'Flush log' }] }); await pause(300); app.state.events.length = 0;
    const refused = await s.call('act', { steps: [{ do: 'click', point: { frame: f.id, ...AT.rows.edit[2] } }] });
    await pause(400);
    await s.call('act', { steps: [{ do: 'click', target: 'Flush log' }] }); await pause(300);
    check('a point that is refused shows no cursor: the page got no element after that call', /refused before input \(stale_frame\)/.test(refused) && !app.state.events.some((e) => e.t === 'layer+'), `${refused.split('\n')[1]} | ${layerLog()}`);
    const snap = await s.call('snapshot', { mode: 'full' });
    check('the listing of the page has nothing of the indicator', !/fastqa-visual|FastQA · Visual/i.test(snap), snap);
    await s.close();
  }
}

await counter.close();
app.close(); strict.close();
process.exit(done() ? 1 : 0);
