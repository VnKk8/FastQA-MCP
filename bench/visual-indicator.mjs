// The headed indicator (indicator.ts): what a person who watches the browser window is shown of visual targeting. A
// soft teal glow around the page and a small label while the agent holds a visual frame; a painted cursor in a ring where an
// action aimed by a point landed. It is one element under <html>, built in a world of its own, and it is kept away
// from everything fastqa does: drawn only when a call has ended, taken away (confirmed) before the next one reads,
// acts or captures. So no result, listing, finding or image may differ with it, a click goes through it, and the only
// thing a page can see of it is that element coming and going between calls. A headless browser gets none of it.
// The last part opens a browser window for a few seconds; FASTQA_TEST_HEADED=0 skips it (and a Linux without a display).
import http from 'node:http';
import { readFileSync } from 'node:fs';
import { connect, suite } from './lib.mjs';
import { startVisualApp, frameOf, AT } from './visual-pages.mjs';
import { Indicator, GLIDE_MS, DRAG_GLIDE_MS, OFF_MAX_MS } from '../dist/indicator.js';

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
// the painted cursor (an arrow in an open ring) has some 270 pixels of its green in the 60 by 60 around its point; a
// place without it has a few tens at most (the glow is faint there)
const CURSOR = 150;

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
  // the parts of the layer that fade in, by the length of that fade, since the last time this was asked (read by the
  // browser's own protocol: the page cannot reach into the layer, and neither can this test)
  const cdp = await ctx.newCDPSession(p); await cdp.send('Animation.enable');
  const fades = [], moves = [];
  cdp.on('Animation.animationStarted', (e) => { if (e.animation.name === 'in') fades.push(Math.round(e.animation.source.duration)); else if (e.animation.type === 'WebAnimation') moves.push(Math.round(e.animation.source.duration)); });
  const comesIn = () => fades.splice(0).sort((a, b) => a - b).join();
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
  check('the first glow of a stretch fades in', comesIn() === '160,160', fades.join());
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
  comesIn(); ind.show(p, AT.rows.edit[0]); await pause(400);
  const curShot = await shot();
  const near = [AT.rows.edit[0].x - 30, AT.rows.edit[0].y - 30, 60, 60];
  check('the cursor and its ring are drawn at the point', (await teal(curShot, 'png', near)) > (await teal(glowShot, 'png', near)) + CURSOR, `${await teal(glowShot, 'png', near)} → ${await teal(curShot, 'png', near)}`);
  check('…with one layer in the page, not two', (await layers()) === 1);
  check('…and the glow that was there does not fade in again: only the cursor does', comesIn() === '140', fades.join());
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
  // taken away for a capture and shown again: it is back at once
  ind.show(p); await pause(250); await ind.hide(); comesIn();
  check('taken away for a capture: gone when the capture is made', (await layers()) === 0);
  ind.show(p); await pause(250);
  check('…and back afterwards without fading in', (await layers()) === 1 && comesIn() === '', fades.join());
  await ind.off();
  // the cursor stays where an action landed, through a capture, and glides to the place of the next action
  {
    const cur = new Indicator();
    const A = { x: 600, y: 120 }, B = { x: 300, y: 400 }, C = { x: 650, y: 380 };
    const around = (q) => [q.x - 30, q.y - 30, 60, 60];
    cur.show(p); await pause(350);
    const base = await shot();
    const at = async (img, q) => (await teal(img, 'png', around(q))) - (await teal(base, 'png', around(q)));
    moves.length = 0;
    cur.show(p, A); await pause(900);
    const onA = await shot();
    check('the cursor stays where the action landed: it does not fade away', (await at(onA, A)) > CURSOR && (await layers()) === 1, String(await at(onA, A)));
    check('…the first one of a stretch has nowhere to come from: it does not glide', !moves.includes(GLIDE_MS) && !moves.includes(DRAG_GLIDE_MS), moves.join());
    await cur.hide(); check('…a capture takes it away with the glow', (await layers()) === 0);
    cur.show(p); await pause(300);
    check('…and it is back in its place afterwards', (await at(await shot(), A)) > CURSOR);
    moves.length = 0;
    cur.show(p, B); await pause(150);
    check('the next action: the cursor glides there from where it stood', moves.includes(GLIDE_MS), moves.join());
    await pause(800);
    const onB = await shot();
    check('…arrives where that action landed and has left the place before', (await at(onB, B)) > CURSOR && (await at(onB, A)) <= 5, `${await at(onB, B)} / ${await at(onB, A)}`);
    // a layer drawn again in the middle of a glide (a capture came at once) goes on with it
    moves.length = 0;
    cur.show(p, A); await pause(60); await cur.hide(); cur.show(p); await pause(150);
    check('a capture in the middle of a glide: the glide goes on afterwards', moves.filter((d) => d === GLIDE_MS).length === 2, moves.join());
    await pause(700);
    check('…and ends where the action landed', (await at(await shot(), A)) > CURSOR);
    // a drag: through its start to its end
    moves.length = 0;
    cur.show(p, C, B); await pause(150);
    check('a drag: the cursor goes through its start to its end', moves.includes(DRAG_GLIDE_MS), moves.join());
    await pause(900);
    const onC = await shot();
    check('…and stands at its end', (await at(onC, C)) > CURSOR && (await at(onC, B)) <= 5 && (await at(onC, A)) <= 5, `${await at(onC, C)} / ${await at(onC, B)}`);
    check('…with the glow around it all the while', (await layers()) === 1 && cur.on === true && (await teal(onC, 'png', [200, 0, 400, 6])) > 600);
    // the stretch ends: it fades and is removed by itself
    cur.end(); await pause(150);
    check('when the stretch ends the layer fades: it is still there for a moment', (await layers()) === 1);
    await pause(700);
    check('…and is then removed by itself', (await layers()) === 0 && cur.on === false);
    cur.show(p); await pause(350);
    check('a new stretch starts without the cursor of the one before', (await at(await shot(), C)) <= 5, String(await at(await shot(), C)));
    await cur.off();
  }
  // nothing more is asked of the session: it does not stay for good
  const brief = new Indicator(300); brief.show(p); await pause(200);
  check('a layer of a session that is asked nothing more…', (await layers()) === 1);
  await pause(1100);
  check('…fades and is removed by itself', (await layers()) === 0 && brief.on === false);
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
  check('a strict policy, Trusted Types and a page that broke attachShadow, createElement and CSSStyleSheet: drawn all the same', (await teal(during, 'png')) > (await teal(before, 'png')) + 8000 && (await teal(during, 'png', [370, 220, 60, 60])) > CURSOR, `${await teal(before, 'png')} → ${await teal(during, 'png')}`);
  const tr = [800 - 14 - 124, 14, 124, 26], br = [800 - 14 - 124, 500 - 14 - 26, 124, 26];
  // (the label is a light pill: where it stands the dark pixels of this dark page go. The corner with the control keeps
  // its own, give or take the few at the edges of the button that the glow tints, which differ from one font renderer to another)
  const trWas = (await count(before, 'png', tr)).dark, trNow = (await count(during, 'png', tr)).dark;
  check('…the label avoids the corner that holds a control and takes the next', trNow > trWas * 0.6 && (await count(during, 'png', br)).dark < (await count(before, 'png', br)).dark - 1000, `top right ${trWas} → ${trNow} · bottom right ${JSON.stringify(await count(before, 'png', br))} → ${JSON.stringify(await count(during, 'png', br))}`);
  await ind2.off();
  check('what such a page can see of it: one element that came and went, nothing else', (await q.evaluate(() => window.seen.join())) === '+FASTQA-VISUAL,-FASTQA-VISUAL', await q.evaluate(() => window.seen.join()));
  check('…and it looks as before', Buffer.compare(await q.screenshot({ type: 'png', caret: 'initial' }), before) === 0);
  await b.close();
}
{
  // a browser that gives no connection: no indicator and no error
  const nolink = { isClosed: () => false, context: () => ({ newCDPSession: async () => { throw new Error('not chromium'); } }) };
  const ind = new Indicator(); ind.show(nolink);
  check('a browser without such a connection: no indicator and no error', (await ind.off()) === true && ind.broken === false && (await ind.clear(nolink)) === true);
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
// what the page-wide readings of a session say: an accessibility audit, checks and a full listing while a frame is held
const wide = async (s) => {
  const out = [];
  out.push(await s.call('open', { url: `${app.base}/rows?quiet` }));
  const f = frameOf(await s.raw('screenshot', { visual: true }));
  await pause(500); // in a headed window the glow is shown now, and stays through what follows
  out.push(await s.call('audit', {}));
  out.push(await s.call('act', { keep_going: true, steps: [{ do: 'expect_accessible' }, { do: 'read' }, { do: 'expect_visible', target: 'Flush log' }, { do: 'expect_count', target: 'css=button', value: '0' }, { do: 'expect_count', target: 'css=body *', value: '0' }, { do: 'expect_no_errors', value: 'strict' }] }));
  out.push(await s.call('snapshot', { mode: 'full' }));
  out.push(await s.call('act', { steps: [{ do: 'click', point: { frame: f.id, ...AT.rows.edit[0] } }, { do: 'expect_text', value: 'Editing: Invoice 1000' }, { do: 'expect_accessible' }] }));
  out.push(await s.call('audit', {}));
  out.push(await s.call('evidence', { view: 'review' }));
  out.push(await s.call('act', { steps: [{ do: 'click', target: 'Flush log' }] }));
  await pause(300);
  return out.join('\n=====\n').replace(/V-[0-9a-f]{8}/g, 'V-x').replace(/\d+(\.\d+)?\s?ms\b/g, 'Nms').replace(/session time [^\n·]+/g, 'session time T').replace(/:\d{4,5}\//g, ':PORT/').replace(/\b\d{2}:\d{2}:\d{2}(\.\d+)?\b/g, 'HH:MM:SS').replace(/\+\d+(\.\d+)?s\b/g, '+Ns').replace(/[^\s"]*shot-\d+\.jpg|[^\s"]*fail-\d+\.jpg/g, 'FILE').replace(/ {2,}/g, ' ');
};
let headlessStory = '';
let headlessWide = '';
{
  // a headless session over MCP: frames and points work, and the page never gets the element
  app.state.events.length = 0; app.state.edits.length = 0;
  const s = await connect({ prefix: 'fq-ind-headless-', env: { FASTQA_HEADED: '' } });
  headlessStory = await story(s);
  has('headless: frames and points work, with nothing to show', headlessStory, 'PASSED 2/2', 'input sent to button "Edit"');
  check('…and the page never held the element', layerLog() === 'mousedown click', layerLog());
  await s.close();
  const w = await connect({ prefix: 'fq-ind-wide-headless-', env: { FASTQA_HEADED: '' } });
  headlessWide = await wide(w);
  has('headless: the audit, the checks and the listing of the page-wide story ran', headlessWide, 'expect_accessible', 'input sent to button "Edit"');
  await w.close();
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
    // the glow comes with the frame and stays while the click is sent; when the action has landed the layer is replaced
    // by one with the cursor (in one task: no gap); it goes when a call ends that has nothing visual (after the log was sent)
    check('the glow is steady: the element stays in the page while the click is sent, and is replaced once when it landed', /^layer\+ mousedown click layer- layer\+( layer-)?$/.test(layerLog()), layerLog());
    check('…and the click was sent once', app.state.edits.join() === '1000', app.state.edits.join());
    await s.close();
  }
  {
    // the glow is in the page while fastqa reads the whole of it: what it reads is the same
    app.state.events.length = 0; app.state.edits.length = 0;
    const s = await connect({ prefix: 'fq-ind-wide-headed-', env: { FASTQA_HEADED: '1' } });
    const headedWide = await wide(s);
    check('with the glow in the page, the accessibility audit, the checks, the counts, the listing and the review read as in a headless browser', headedWide === headlessWide, `--- headless\n${headlessWide}\n--- headed\n${headedWide}`);
    // (one gap before the click: the failure screenshot of the checks, which must not hold it)
    check('…and the glow was there through all of it: drawn with the frame, taken away once for the failure screenshot of the checks, replaced when the click landed', /^layer\+ layer- layer\+ mousedown click layer- layer\+/.test(layerLog()), layerLog());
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
