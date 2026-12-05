// Pages that never go quiet: a script keeps changing them (map markers moved on every frame, a stopwatch, a live feed,
// a spinner). The settle after each action runs to its cap there, and the result must say so: on the first result that
// can know it, once per situation, with what is known about who kept changing. Pages that only render for a while, or
// change now and then (a rotating carousel, a player's time text), stay silent. Once an animation is known, later
// waits leave it out: an action then waits for what else changes, and no result is read before its effect is there.
// Fixtures: the server below.
import http from 'node:http';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { connect, suite, DIST } from './lib.mjs';

const shell = (title, body, script = '', style = '') => `<!doctype html><html lang="en"><head><meta charset="utf-8">
<title>${title}</title><style>body{font-family:sans-serif;max-width:720px;margin:40px auto}${style}</style></head><body>
${body}
<script>${script}</script></body></html>`;
const out = '<p id="out" role="status"></p>';
const show = '<button type="button" id="show">Show message</button>';
// the message comes 300 ms after the click: a result read too early does not have it
const onShow = `document.getElementById('show').onclick = () => setTimeout(() => { document.getElementById('out').textContent = 'Message shown'; }, 300);`;
const DOT = '.track{position:relative;height:20px}.dot{position:absolute;width:12px;height:12px;border-radius:6px;background:#e63}';

const pages = {
  // timed work, to learn how fast this machine is
  '/calc': () => shell('Timed work', `<h1>Work</h1>
<button type="button" id="run">Run work</button>
${out}`, `
document.getElementById('run').onclick = () => {
  const t0 = performance.now(); let x = 0;
  for (let i = 0; i < 2e7; i++) x += Math.sqrt(i);
  document.getElementById('out').textContent = 'Work took ' + Math.max(1, Math.round(performance.now() - t0)) + ' ms';
};`),

  // a trail map: 80 hiker markers, each moved on every frame. Every frame can also take time, as on a slow phone:
  // ?work=150 for 150 ms by the clock, ?calc=N for N square roots
  '/map': () => shell('Trail map', `<h1>Trail map</h1>
<svg id="map" viewBox="0 0 400 200" width="400" height="200"></svg>
${show}
${out}`, `
const NS = 'http://www.w3.org/2000/svg';
const map = document.getElementById('map');
const marks = [];
for (let i = 0; i < 80; i++) {
  const g = document.createElementNS(NS, 'g'); g.setAttribute('class', 'hiker');
  const c = document.createElementNS(NS, 'circle'); c.setAttribute('r', '3'); g.appendChild(c);
  map.appendChild(g); marks.push(g);
}
const query = new URLSearchParams(location.search);
const work = Number(query.get('work') || 0);
const calc = Number(query.get('calc') || 0);
const frame = (t) => {
  const until = performance.now() + work;
  while (performance.now() < until) { /* the frame's own work, by the clock */ }
  let x = 0;
  for (let i = 0; i < calc; i++) x += Math.sqrt(i); // …or by the amount, which a slower CPU takes longer for
  for (let i = 0; i < marks.length; i++) marks[i].setAttribute('transform', 'translate(' + (200 + 150 * Math.sin(t / 900 + i)).toFixed(1) + ' ' + (100 + 80 * Math.cos(t / 700 + i)).toFixed(1) + ')');
  requestAnimationFrame(frame);
};
requestAnimationFrame(frame);
${onShow}`),

  // 100 dots; every 20 ms the next one moves, so each dot changes once in two seconds and the page never pauses
  '/dots': () => shell('Parcel dots', `<h1>Parcels</h1>
<svg id="plot" viewBox="0 0 400 200" width="400" height="200"></svg>
${show}
${out}`, `
const NS = 'http://www.w3.org/2000/svg';
const dots = [];
for (let i = 0; i < 100; i++) { const c = document.createElementNS(NS, 'circle'); c.setAttribute('class', 'parcel'); c.setAttribute('r', '2'); c.setAttribute('cy', String(2 * i)); document.getElementById('plot').appendChild(c); dots.push(c); }
let k = 0;
setInterval(() => { const d = dots[k++ % dots.length]; d.setAttribute('cx', String((k * 7) % 400)); }, 20);
${onShow}`),

  // a stopwatch: the text of one element changes every 40 ms
  '/stopwatch': () => shell('Stopwatch', `<h1>Lap timer</h1>
<p>Elapsed: <span id="elapsed">0.00</span> s</p>
${show}
${out}`, `
const el = document.getElementById('elapsed'); const t0 = performance.now();
setInterval(() => { el.firstChild.data = ((performance.now() - t0) / 1000).toFixed(2); }, 40);
${onShow}`),

  // a live feed: a new row every 30 ms, the oldest one goes
  '/feed': () => shell('Live feed', `<h1>Orders</h1>
<ul id="feed"></ul>
${show}
${out}`, `
const feed = document.getElementById('feed'); let n = 0;
setInterval(() => { const li = document.createElement('li'); li.textContent = 'Order ' + (++n); feed.prepend(li); if (feed.children.length > 5) feed.lastElementChild.remove(); }, 30);
${onShow}`),

  // a spinner a script draws by changing an attribute, for ever
  '/spinner': () => shell('Spinner', `<h1>Sync</h1>
<svg width="40" height="40"><circle class="spin" cx="20" cy="20" r="15" fill="none" stroke="#36c" stroke-dasharray="60 40"></circle></svg>
${show}
${out}`, `
const ring = document.querySelector('.spin'); let a = 0;
setInterval(() => { ring.setAttribute('stroke-dashoffset', String(a = (a + 4) % 100)); }, 16);
${onShow}`),

  // one address, three views: a route with a moving dot, live rates whose text ticks, and a still help text
  '/app': () => shell('One address', `<h1>Depot</h1>
<nav><button type="button" data-view="route">Route</button> <button type="button" data-view="rates">Rates</button> <button type="button" data-view="help">Help</button></nav>
<main id="view"></main>`, `
const view = document.getElementById('view'); let timer;
const views = {
  route: () => { view.innerHTML = '<h2>Route view</h2><div class="track"><div class="dot"></div></div>'; const dot = view.querySelector('.dot'); let x = 0; timer = setInterval(() => { dot.style.transform = 'translateX(' + (x = (x + 3) % 300) + 'px)'; }, 16); },
  rates: () => { view.innerHTML = '<h2>Rates view</h2><p>Rate: <b id="rate">1.000</b></p>'; const rate = view.querySelector('#rate'); let r = 1000; timer = setInterval(() => { rate.textContent = (++r / 1000).toFixed(3); }, 30); },
  help: () => { view.innerHTML = '<h2>Help view</h2><p>Call the depot.</p>'; },
};
const go = (name) => { clearInterval(timer); views[name](); };
for (const b of document.querySelectorAll('nav button')) b.onclick = () => go(b.dataset.view);
go('route');`, DOT),

  // the page asks for data that takes 1.4 s, and a dot moves all the while: the open cannot tell loading from moving
  '/late': () => shell('Late data', `<h1>Depot map</h1>
<div class="track"><div class="dot"></div></div>
${show}
${out}
<p id="data"></p>`, `
const dot = document.querySelector('.dot'); let x = 0;
setInterval(() => { dot.style.transform = 'translateX(' + (x = (x + 3) % 300) + 'px)'; }, 16);
fetch('/slow?ms=1400').then((r) => r.text()).then((t) => { document.getElementById('data').textContent = t; });
${onShow}`, DOT),

  // rows are drawn for 600 ms, then the page is still
  '/render': () => shell('Invoices', `<h1>Invoices</h1>
<ul id="rows"></ul>
${show}
${out}`, `
const rows = document.getElementById('rows'); const t0 = performance.now(); let n = 0;
const timer = setInterval(() => {
  if (performance.now() - t0 >= 600) { clearInterval(timer); document.getElementById('out').textContent = 'All invoices listed'; return; }
  const li = document.createElement('li'); li.textContent = 'Invoice ' + (++n); rows.appendChild(li);
}, 16);
${onShow}`),

  // a carousel that slides to the next picture every second (300 ms of movement, then rest)
  '/carousel': () => shell('Carousel', `<h1>Shop</h1>
<div class="strip"><div class="slides" id="slides"><span>Boots</span><span>Tents</span><span>Maps</span></div></div>
${show}
${out}`, `
const slides = document.getElementById('slides'); let at = 0;
setInterval(() => {
  const from = at; at = (at + 1) % 3; const t0 = performance.now();
  const step = setInterval(() => {
    const p = Math.min(1, (performance.now() - t0) / 300);
    slides.style.transform = 'translateX(' + (-(from + (at - from) * p) * 200) + 'px)';
    if (p >= 1) clearInterval(step);
  }, 16);
}, 1000);
${onShow}`, '.strip{width:200px;overflow:hidden}.slides{display:flex;width:600px}.slides span{width:200px}'),

  // a player that writes its time four times a second
  '/player': () => shell('Player', `<h1>Trail film</h1>
<p>Time: <span id="time">0:00.0</span></p>
${show}
${out}`, `
const time = document.getElementById('time'); let q = 0;
setInterval(() => { q++; time.textContent = '0:' + String(Math.floor(q / 4)).padStart(2, '0') + '.' + (q % 4) * 25; }, 250);
${onShow}`),

  // nothing moves
  '/still': () => shell('Still', `<h1>Depot</h1>
${show}
${out}`, onShow),

  // A depot desk with a dot that never stops, and buttons whose effects land in different places and at different
  // times. The page draws itself with draw(), so "Redraw" replaces every element. ?still=1: the same desk without the dot.
  '/desk': () => shell('Depot desk', '<div id="root"></div>', `
const still = new URLSearchParams(location.search).has('still');
let timer; let count = 0; let told = 0;
const button = (name) => '<button type="button">' + name + '</button> ';
function draw(note) {
  clearInterval(timer);
  document.getElementById('root').innerHTML = '<h1>Depot desk</h1>'
    + ['Count', 'Show message', 'Load', 'Mark dot', 'Label dot', 'Tint dot', 'Nothing', 'Swap dot', 'Redraw', 'Reload'].map(button).join('')
    + '<div class="track"><div class="dot"></div></div><p id="count">Count ' + count + '</p><p id="out" role="status">' + note + '</p>';
  const say = (text) => { document.getElementById('out').textContent = text; };
  const move = (el) => { let x = 0; clearInterval(timer); if (!still) timer = setInterval(() => { el.style.transform = 'translateX(' + (x = (x + 3) % 300) + 'px)'; }, 16); };
  let dot = document.querySelector('.dot');
  move(dot);
  const on = {
    // at once, in another element
    'Count': () => { document.getElementById('count').textContent = 'Count ' + (++count); },
    // 300 ms later, in another element
    'Show message': () => setTimeout(() => say('Message ' + (++told) + ' shown'), 300),
    // after a request
    'Load': () => fetch('/slow?ms=400').then((r) => r.text()).then(say),
    // 300 ms later, in the mover itself: another attribute, and nothing else
    'Mark dot': () => setTimeout(() => dot.classList.add('marked'), 300),
    // 300 ms later, in the mover itself: a new child
    'Label dot': () => setTimeout(() => { const b = document.createElement('b'); b.textContent = 'Dot labelled'; dot.appendChild(b); }, 300),
    // 300 ms later, in the mover itself and in the attribute that moves it: nothing tells it from the movement
    'Tint dot': () => setTimeout(() => { dot.style.background = '#093'; }, 300),
    'Nothing': () => {},
    // the mover goes and another one comes
    'Swap dot': () => { const pin = document.createElement('div'); pin.className = 'pin'; dot.replaceWith(pin); dot = pin; move(pin); say('Pin shown'); },
    'Redraw': () => draw('Redrawn'),
    'Reload': () => location.reload(),
  };
  for (const b of document.querySelectorAll('button')) b.onclick = on[b.textContent];
}
draw('');`, `${DOT}.pin{position:absolute;width:8px;height:16px;background:#36c}`),

  // a moving dot, and a clock whose text ticks every second. "Stamp" writes into the clock 300 ms later, and the clock
  // ticks once in between: the tick is not the effect
  '/clock': () => shell('Depot clock', `<h1>Depot clock</h1>
<div class="track"><div class="dot"></div></div>
<p id="clock">tick 0</p>
<button type="button" id="stamp">Stamp</button>`, `
const dot = document.querySelector('.dot'); let x = 0;
setInterval(() => { dot.style.transform = 'translateX(' + (x = (x + 3) % 300) + 'px)'; }, 16);
const clock = document.getElementById('clock'); let n = 0; let stamped = false;
const tick = () => { clock.textContent = (stamped ? 'Stamped, ' : '') + 'tick ' + (++n); };
setInterval(tick, 1000);
document.getElementById('stamp').onclick = () => { setTimeout(tick, 60); setTimeout(() => { stamped = true; tick(); }, 300); };`, DOT),

  // busy only while it loads: a script turns a spinner for 2.5 s, then the page is still
  '/loading': () => shell('Loading', `<h1>Stock</h1>
<svg width="40" height="40"><circle class="spin" cx="20" cy="20" r="15" fill="none" stroke="#36c" stroke-dasharray="60 40"></circle></svg>
<button type="button">Nothing</button>
${out}`, `
const ring = document.querySelector('.spin'); let a = 0; const t0 = performance.now();
const timer = setInterval(() => {
  if (performance.now() - t0 >= 2500) { clearInterval(timer); document.getElementById('out').textContent = 'Stock loaded'; return; }
  ring.setAttribute('stroke-dashoffset', String(a = (a + 4) % 100));
}, 16);`),
};

const srv = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  if (u.pathname === '/slow') { setTimeout(() => { res.writeHead(200, { 'content-type': 'text/plain' }); res.end('Data loaded'); }, Number(u.searchParams.get('ms') || 0)); return; }
  const page = pages[u.pathname];
  if (!page) { res.writeHead(404, { 'content-type': 'text/plain' }); res.end('not found'); return; }
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end(page());
});
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
srv.keepAliveTimeout = 120_000;
const base = `http://127.0.0.1:${srv.address().port}`;
const { has, lacks, check, done } = suite('busy-page');

const busyLines = (text) => text.split('\n').filter((l) => l.startsWith('↳ busy page'));
const click = (target) => ({ do: 'click', target });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const SLOW = 'on a slow device this work competes with scrolling and transitions';
/** text or content that keeps changing, or nobody steady: every wait is held up */
const FULL_FIRST = `Every action here waits the full settle, and ${SLOW}`;
const FULL_AGAIN = 'Every action here waits the full settle';
const FULL = `(${FULL_FIRST}|${FULL_AGAIN})`;
/** an attribute that keeps changing (an animation): later waits leave it out */
const LEFT_FIRST = `Once they have gone on for a second with no action, waits here leave these changes out and last the full settle only when nothing else changes; ${SLOW}`;
const LEFT_AGAIN = 'Waits leave these changes out, as before';
// what it costs is explained the first time a session meets each case; later lines only name the case
const LEFT = `(${LEFT_FIRST}|${LEFT_AGAIN})`;
/** the whole line, with who keeps changing as a pattern */
const line = (who) => new RegExp(`^↳ busy page: the page changed for \\d+ms without an 80 ms pause: ${who}$`);
const named = (what, more = '', cost = FULL) => `a script keeps changing ${what} \\(\\d+×\\)${more}\\. ${cost}`;
const moved = (what, more = '') => named(what, more, LEFT);
const counted = (what) => `\\d+ elements? changed \\d+ times in all \\((mostly )?${what}\\)\\. ${FULL}`;
/** frames that take long can leave an element steady or not: either way it is named */
const either = (what) => `(${moved(what, '( and \\d+ more elements?)?')}|${counted(what)})`;

const s = await connect({ prefix: 'fq-busy-' });
const open = (p, extra = {}) => s.call('open', { url: `${base}${p}`, ...extra });
const act = (steps, extra = {}) => s.call('act', { steps, ...extra });
let got; let lines;

/** open says it once with `who`; the action after it gets its effect and does not say it again */
async function saidOnOpen(name, p, who) {
  lines = busyLines(got = await open(p));
  check(`${name}: the open says busy page, once`, lines.length === 1, got);
  has('…with who keeps changing', lines[0] ?? '', line(who));
  got = await act([click('Show message')]);
  has('…the action after it still gets its effect', got, 'Message shown');
  lacks('…and the same situation is not said again', got, 'busy page');
}

// ---------------------------------------------------------------- 1. the forms a page that never pauses takes
await saidOnOpen('80 map markers moved on every frame', '/map', moved('transform of g\\.hiker', ' and 79 more elements'));
check('the first line about movers that waits leave out says in full what that means', (lines[0] ?? '').endsWith(`. ${LEFT_FIRST}`), lines[0]);
await saidOnOpen('the same map when every frame takes 150 ms', '/map?work=150', either('transform of g\\.hiker'));
await saidOnOpen('100 dots that each move once in two seconds: nobody to name, so the count', '/dots', counted('cx of circle\\.parcel'));
await saidOnOpen('a stopwatch whose text changes', '/stopwatch', named('text of span#elapsed'));
await saidOnOpen('a live feed that gets a row every 30 ms', '/feed', named('content of ul#feed'));
check('a later line about changes that hold every wait only names the case', (lines[0] ?? '').endsWith(`). ${FULL_AGAIN}`), lines[0]);
await saidOnOpen('a spinner drawn by changing an attribute', '/spinner', moved('stroke-dashoffset of circle\\.spin'));
check('…and so does a later line about movers that waits leave out', (lines[0] ?? '').endsWith(`). ${LEFT_AGAIN}`), lines[0]);

// ---------------------------------------------------------------- 2. the same map on a CPU four times slower
{
  const c = await connect({ prefix: 'fq-busy-cpu-' });
  await c.call('open', { url: `${base}/calc` });
  const fast = Number(/Work took (\d+) ms/.exec(await c.call('act', { steps: [click('Run work')] }))?.[1] ?? NaN);
  // a frame's work: about 30 ms on this machine's full CPU, so about 120 ms at cpu 4
  const calc = Math.round((2e7 * 30) / Math.max(fast, 1));
  lines = busyLines(got = await c.call('open', { url: `${base}/map?calc=${calc}`, cpu: 4 }));
  check(`with cpu 4 and frames of about 120 ms the open says busy page, once (2e7 square roots took ${fast} ms)`, lines.length === 1, got);
  has('…and names the markers', lines[0] ?? '', line(either('transform of g\\.hiker')));
  got = await c.call('act', { steps: [click('Show message')] });
  has('…the action after it gets its effect', got, 'Message shown');
  lacks('…and it is not said again', got, 'busy page');
  await c.close();
}

// ---------------------------------------------------------------- 3. one address, three views
lines = busyLines(got = await open('/app'));
check('one address, the route view: said on open', lines.length === 1, got);
has('…the moving dot', lines[0] ?? '', line(moved('style of div\\.dot')));
lines = busyLines(got = await act([click('Rates')]));
has('the rates view of the same address has another mover', got, 'Rates view');
check('…so it is said again', lines.length === 1, got);
has('…with the ticking rate', lines[0] ?? '', line(named('content of b#rate')));
const t0 = Date.now();
got = await act([click('Help')]);
const helpMs = Date.now() - t0;
has('the help view is still', got, 'Help view');
lacks('…nothing is said', got, 'busy page');
check('…and its action does not wait the full settle (under 1200 ms)', helpMs < 1200, `${helpMs}ms`);
got = await act([click('Route')]);
has('back in the route view', got, 'Route view');
lacks('…the dot was said already', got, 'busy page');
got = await act([click('Rates')]);
has('back in the rates view', got, 'Rates view');
lacks('…the rate was said already', got, 'busy page');
await s.call('close');
lines = busyLines(got = await open('/app'));
check('after close a new browser session starts: the first result says it again', lines.length === 1, got);

// ---------------------------------------------------------------- 4. a result that cannot know it yet
got = await open('/late');
has('data that takes 1.4 s to come: the open waits for it', got, 'Data loaded');
lacks('…and says nothing: under a second was left to watch the page', got, 'busy page');
lines = busyLines(got = await act([click('Show message')]));
check('the first action can know it, and says it', lines.length === 1, got);
has('…with the moving dot', lines[0] ?? '', line(moved('style of div\\.dot')));
lacks('…the next action does not say it again', await act([click('Show message')]), 'busy page');

// ---------------------------------------------------------------- 5. pages that pause stay silent
got = await open('/render');
has('rows drawn for 600 ms: the open waits until they are all there', got, 'All invoices listed');
got += await act([click('Show message')]);
lacks('…and nothing is said', got, 'busy page');
for (const [name, p] of [['a carousel that slides every second', '/carousel'], ['a player that writes its time four times a second', '/player'], ['a still page', '/still']]) {
  got = await open(p);
  got += await act([click('Show message')]);
  got += await act([click('Show message')]);
  has(`${name}: the action gets its effect`, got, 'Message shown');
  lacks('…and nothing is said', got, 'busy page');
}

// ---------------------------------------------------------------- 6. once a mover is known, waits leave it out
// A mover is left out after it has gone on for a second with no action. An agent's turn takes longer than that; here
// a pause stands for it.
const THINK = 1200;
/** one act: its result and how long it took */
const timed = async (steps) => { const t = Date.now(); const text = await act(steps); return { text, ms: Date.now() - t }; };
/** five clicks on "Count", each result with its count: the median time, or NaN when a count was missing */
const counts = async (from) => {
  const ms = [];
  for (let i = 1; i <= 5; i++) { const r = await timed([click('Count')]); ms.push(r.text.includes(`Count ${from + i}`) ? r.ms : NaN); }
  return ms.sort((a, b) => a - b)[2];
};
lines = busyLines(got = await open('/desk'));
has('a desk with a dot that never stops: said on open', lines[0] ?? '', line(moved('style of div\\.dot')));
got = await act([click('Show message')]);
has('straight after the open nothing is left out yet: the late effect is in the result', got, 'Message 1 shown');
await sleep(THINK);
let ms = await counts(0);
check(`an effect at once, in another element: in every result, and the action does not wait the full settle (median ${ms} ms of 5, under 1200)`, ms < 1200, `${ms}ms`);
let r = await timed([click('Show message')]);
has('an effect 300 ms later, in another element: waited for', r.text, 'Message 2 shown');
check(`…and no longer than that takes (${r.ms} ms, under 1200)`, r.ms < 1200, `${r.ms}ms`);
has('an effect after a request: waited for', await act([click('Load')]), 'Data loaded');
has('an effect 300 ms later in the mover itself, as a new child: waited for', await act([click('Label dot')]), 'Dot labelled');
lines = busyLines(got = await act([click('Swap dot')]));
has('the mover goes and another comes: the effect is in the result', got, 'Pin shown');
has('…and the new mover is said', lines[0] ?? '', line(moved('style of div\\.pin')));
has('…it is not left out yet: the late effect of the next action is in the result', await act([click('Show message')]), 'Message 3 shown');
await sleep(THINK);
ms = await counts(5);
check(`…a second later it is left out too (median ${ms} ms of 5, under 1200)`, ms < 1200, `${ms}ms`);
has('the page draws itself again, every element is new: the effect is in the result', await act([click('Redraw')]), 'Redrawn');
has('…and the late effect of the next action too', await act([click('Show message')]), 'Message 4 shown');
got = await act([click('Reload')]);
has('the page is loaded again, a new document: its first state is in the result', got, 'Count 0');
lacks('…the same page and mover are not said again', got, 'busy page');
has('…and the late effect of the next action too', await act([click('Show message')]), 'Message 1 shown');
await sleep(THINK);
ms = await counts(0);
check(`…a second later the new document's mover is left out (median ${ms} ms of 5, under 1200)`, ms < 1200, `${ms}ms`);

await open('/desk?still=1');
await sleep(THINK);
ms = await counts(0);
check(`the same desk without the dot: its actions are as fast as before (median ${ms} ms of 5, under 1200)`, ms < 1200, `${ms}ms`);

lines = busyLines(got = await open('/clock'));
has('a moving dot and a clock that ticks every second: said on open', lines[0] ?? '', line(moved('style of div\\.dot')));
await sleep(THINK);
has('an effect in the clock\'s own text, with a tick just before it: the tick is not taken for the effect', await act([click('Stamp')]), 'Stamped, tick');
await s.close();

// ---------------------------------------------------------------- 7. the last settle, for other lines to read
{
  process.env.FASTQA_DIR = mkdtempSync(path.join(tmpdir(), 'fq-busy-unit-'));
  const { Session } = await import(pathToFileURL(path.join(path.dirname(DIST), 'session.js')).href);
  const u = new Session();
  const page = await u.ensure();
  check('before any settle there is no last settle', u.lastSettle === undefined, JSON.stringify(u.lastSettle));
  await page.goto(`${base}/app`);
  await u.settle(1200);
  let last = u.lastSettle;
  check('after a settle that never paused: not quiet, with the mover', last?.url === `${base}/app` && last.dom.quiet === false && last.dom.top?.[0]?.el === 'div.dot' && last.dom.top[0].what.join() === 'style', JSON.stringify(last));
  await page.getByRole('button', { name: 'Help' }).click();
  await u.settle(1200);
  last = u.lastSettle;
  check('after a settle that paused: quiet, and no mover left over', last?.dom.quiet === true && !last.dom.top, JSON.stringify(last));
  await page.goto(`${base}/still`);
  check('after the page went elsewhere it is unset until the next settle', u.lastSettle === undefined, JSON.stringify(u.lastSettle));

  // ---------------------------------------------------------------- 8. what holds a wait once the mover is known
  /** clicks a button and settles as a step does: the result of the wait */
  const press = async (name) => { const since = Date.now(); await page.getByRole('button', { name }).click(); await u.settle(1500, since); return u.lastSettle?.dom; };
  const dot = (probe) => page.evaluate(probe);
  await page.goto(`${base}/desk`);
  await u.settle(2000, Date.now());
  check('the desk: the open never paused, and its mover can be left out later', u.lastSettle?.dom.quiet === false && u.lastSettle.dom.apart === 1, JSON.stringify(u.lastSettle));
  await sleep(THINK);
  let d = await press('Count');
  check('an effect at once: the wait pauses early, and says the mover went on', d?.quiet === true && d.ms < 1000 && d.movers === 1 && d.top?.[0]?.el === 'div.dot' && d.top[0].what.join() === 'style', JSON.stringify(d));
  d = await press('Mark dot');
  check('a class set on the mover 300 ms later, and nothing else: the wait lasts until it is there', d?.quiet === true && await dot(() => document.querySelector('.dot').classList.contains('marked')), JSON.stringify(d));
  d = await press('Label dot');
  check('a child added to the mover 300 ms later: the wait lasts until it is there', d?.quiet === true && await dot(() => !!document.querySelector('.dot b')), JSON.stringify(d));
  d = await press('Tint dot');
  check('a change in the very attribute that moves it cannot be told from the movement: the full wait, as before', d?.quiet === false && d.ms >= 1300 && await dot(() => document.querySelector('.dot').style.background !== ''), JSON.stringify(d));
  d = await press('Nothing');
  check('an action that changes nothing: the full wait, as before', d?.quiet === false && d.ms >= 1300, JSON.stringify(d));
  lines = [];
  for (let i = 0; i < 3; i++) lines.push((await press('Count'))?.quiet);
  check('…and after those full waits an effect at once still ends the wait early', lines.every((q) => q === true), JSON.stringify(lines));

  await page.goto(`${base}/map?work=150`);
  await u.settle(2000, Date.now());
  await sleep(THINK);
  await press('Show message');
  check('markers moved in frames of 150 ms: the late effect is there when the wait ends', await dot(() => document.getElementById('out').textContent === 'Message shown'), JSON.stringify(u.lastSettle));

  await page.goto(`${base}/loading`);
  await u.settle(2000, Date.now());
  check('a spinner that turns only while the page loads: the open never paused', u.lastSettle?.dom.quiet === false && u.lastSettle.dom.top?.[0]?.el === 'circle.spin', JSON.stringify(u.lastSettle));
  await page.getByText('Stock loaded').waitFor({ timeout: 15000 });
  await sleep(THINK);
  d = await press('Nothing');
  check('once it has stopped the page is still: an action that changes nothing does not wait for it', d?.quiet === true && d.ms < 1000 && !d.top, JSON.stringify(d));
  await u.close();
}

srv.close();
process.exit(done() ? 1 : 0);
