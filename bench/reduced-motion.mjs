// prefers-reduced-motion as a fact: with open motion "reduce", a page seen for the first time gets one line that says
// whether it reads the setting (CSS rules, matchMedia queries) and what still moves under it (an observation: it may be
// on purpose). A session without motion pays nothing: no line, no init script, no evaluation. Fixtures are served here,
// one per case; a second server on another port serves the cross-origin stylesheet.
import http from 'node:http';
import { connect, suite } from './lib.mjs';
import { motionLine } from '../dist/motion.js';

const shell = (title, body, { style = '', head = '', script = '' } = {}) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title>
${style ? `<style>${style}</style>` : ''}${head}</head><body><h1>${title}</h1>
${body}
${script ? `<script>${script}</script>` : ''}</body></html>`;
const SPIN = '@keyframes spin{to{transform:rotate(360deg)}}';
const BOX = 'display:inline-block;width:20px;height:20px;background:#357';
const GIF = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');

// a short looping video for the autoplay fixture, recorded from a canvas in a browser of its own (no media file in the repo)
const WEBM = await (async () => {
  const { chromium } = await import('playwright');
  const b = await chromium.launch({ executablePath: process.env.FASTQA_CHROME || undefined });
  try {
    const p = await b.newPage();
    const b64 = await p.evaluate(async () => {
      const c = document.createElement('canvas'); c.width = 160; c.height = 90;
      const g = c.getContext('2d'); const parts = [];
      const rec = new MediaRecorder(c.captureStream(30), { mimeType: 'video/webm' });
      rec.ondataavailable = (e) => parts.push(e.data);
      let t = 0; const iv = setInterval(() => { g.fillStyle = `hsl(${t++ * 10},80%,50%)`; g.fillRect(0, 0, 160, 90); }, 30);
      rec.start(); await new Promise((r) => setTimeout(r, 1500)); rec.stop(); await new Promise((r) => { rec.onstop = r; }); clearInterval(iv);
      const bytes = new Uint8Array(await new Blob(parts).arrayBuffer());
      let s = ''; for (const x of bytes) s += String.fromCharCode(x);
      return btoa(s);
    });
    return Buffer.from(b64, 'base64');
  } finally { await b.close(); }
})();

const remote = http.createServer((req, res) => {
  // a stylesheet on another origin: it applies, but its rules cannot be read from the page
  res.writeHead(200, { 'content-type': 'text/css' });
  res.end(`.ticker{${BOX};animation:slide 3s linear infinite}@keyframes slide{to{transform:translateX(20px)}}@media (prefers-reduced-motion: reduce){.ticker{animation:none}}`);
});
await new Promise((r) => remote.listen(0, '127.0.0.1', r));
const remoteBase = `http://127.0.0.1:${remote.address().port}`;

const pages = {
  // reads it in CSS only, and that stops the one endless animation
  '/css-only': () => shell('Shop loader', '<div class="loader"></div>', { style: `.loader{${BOX};animation:spin 1s linear infinite}${SPIN}@media (prefers-reduced-motion: reduce){.loader{animation:none}}` }),
  // reads it with matchMedia only: a badge bobs only when the visitor did not ask for less motion
  '/match-media': () => shell('Invoices', '<span class="badge">3 new</span> <a href="/smil">Trail map</a>', {
    style: `.badge{${BOX}}`,
    script: `if (!matchMedia('(prefers-reduced-motion: reduce)').matches) document.querySelector('.badge').animate([{ transform: 'translateY(0)' }, { transform: 'translateY(-4px)' }], { duration: 800, iterations: Infinity, direction: 'alternate' });`,
  }),
  // reads it, the call-to-action stops bobbing, the map dot keeps pulsing
  '/partial': () => shell('Trail map', '<a class="cta" href="#">Plan a hike</a> <span class="map-dot"></span>', {
    style: `.cta{display:inline-block;animation:bob 1.2s ease-in-out infinite alternate}.map-dot{${BOX};animation:pulse 2s infinite}@keyframes bob{to{transform:translateY(-6px)}}@keyframes pulse{50%{transform:scale(1.5)}}@media (prefers-reduced-motion: reduce){.cta{animation:none}}`,
  }),
  // never reads it, with an endless spinner
  '/ignores': () => shell('Orders', '<div class="spinner"></div>', { style: `.spinner{${BOX};animation:spin 1s linear infinite}${SPIN}` }),
  // never reads it; a script starts an endless Web Animation
  '/web-animation': () => shell('Cart', '<span class="badge">2 items</span>', {
    style: `.badge{${BOX}}`,
    script: `document.querySelector('.badge').animate([{ opacity: 1 }, { opacity: 0.4 }], { duration: 900, iterations: Infinity, direction: 'alternate' });`,
  }),
  // reads it in the ways that stop an endless animation without removing it (paused, the 0.01ms reset), and one that
  // never shows: none of them is counted as moving
  '/stopped': () => shell('Account', '<div class="paused"></div><div class="reset"></div><div class="hidden"></div>', {
    style: `.paused,.reset,.hidden{${BOX};animation:spin 1s linear infinite}.hidden{opacity:0}${SPIN}@media (prefers-reduced-motion: reduce){.paused{animation-play-state:paused}.reset{animation-duration:0.01ms!important}}`,
  }),
  // never reads it, and nothing moves
  '/still': () => shell('Receipts', '<p class="total">Total 42.00</p>', { style: '.total{font-weight:bold}' }),
  // a framework sheet reads it for its own collapse; the page's own spinner ignores it
  '/framework': () => shell('Catalog', '<div class="fw-collapse">Filters</div><div class="own-spinner"></div>', {
    head: '<link rel="stylesheet" href="/framework.css">', style: `.own-spinner{${BOX};animation:spin 1s linear infinite}${SPIN}`,
  }),
  '/framework.css': () => '.fw-collapse{transition:height .3s}@media (prefers-reduced-motion: reduce){.fw-collapse{transition:none}}',
  // the only rule about it is in a cross-origin stylesheet
  '/cross': () => shell('Deliveries', '<div class="ticker"></div><p class="note">Today</p>', { head: `<link rel="stylesheet" href="${remoteBase}/remote.css">`, style: '.note{color:#333}' }),
  // the rule inside @supports, inside @layer, inside a nested style rule, in an @import, adopted, in a shadow root
  '/supports': () => shell('Supports', '<div class="a"></div>', { style: `.a{${BOX}}@supports (display: grid){@media (prefers-reduced-motion: reduce){.a{animation:none}}}` }),
  '/layer': () => shell('Layer', '<div class="a"></div>', { style: `@layer base{.a{${BOX}}@media (prefers-reduced-motion: reduce){.a{animation:none}}}` }),
  '/nesting': () => shell('Nesting', '<div class="card"></div>', { style: `.card{${BOX};transition:transform .2s;@media (prefers-reduced-motion: reduce){transition:none}}` }),
  '/import': () => shell('Import', '<div class="a"></div>', { style: '@import url(/motion-base.css);' }),
  '/motion-base.css': () => `.a{${BOX}}@media (prefers-reduced-motion: reduce){.a{transition:none}}`,
  '/adopted': () => shell('Adopted', '<div class="a"></div>', {
    script: `const s = new CSSStyleSheet(); s.replaceSync('.a{${BOX}}@media (prefers-reduced-motion: reduce){.a{animation:none}}'); document.adoptedStyleSheets = [s];`,
  }),
  '/shadow': () => shell('Shadow', '<invoice-card></invoice-card>', {
    script: `customElements.define('invoice-card', class extends HTMLElement { constructor() { super(); this.attachShadow({ mode: 'open' }).innerHTML = '<style>:host{display:block}@media (prefers-reduced-motion: reduce){:host{transition:none}}</style><p>Invoice 12</p>'; } });`,
  }),
  // an endless animation inside an open shadow root (the document's own list leaves it out)
  '/shadow-spinner': () => shell('Shadow spinner', '<status-ring></status-ring>', {
    script: `customElements.define('status-ring', class extends HTMLElement { constructor() { super(); this.attachShadow({ mode: 'open' }).innerHTML = '<style>${SPIN}.ring{${BOX};animation:spin 1s linear infinite}</style><div class="ring"></div>'; } });`,
  }),
  // a dot a script moves on every frame
  '/raf': () => shell('Live map', '<div class="track"><div class="dot"></div></div>', {
    style: '.track{position:relative;height:20px}.dot{position:absolute;width:12px;height:12px;background:#e63}',
    script: `const dot = document.querySelector('.dot'); const tick = (t) => { dot.style.transform = 'translateX(' + Math.round(100 + 90 * Math.sin(t / 300)) + 'px)'; requestAnimationFrame(tick); }; requestAnimationFrame(tick);`,
  }),
  // a spinner a script turns only while the page loads its data: 2.5 s, then the page is still
  '/loading': () => shell('Stock', '<svg width="40" height="40"><circle class="spin" cx="20" cy="20" r="15" fill="none" stroke="#36c" stroke-dasharray="60 40"></circle></svg><p id="out"></p>', {
    script: `const ring = document.querySelector('.spin'); let a = 0; const t0 = performance.now(); const timer = setInterval(() => { if (performance.now() - t0 >= 2500) { clearInterval(timer); document.getElementById('out').textContent = 'Stock loaded'; return; } ring.setAttribute('stroke-dashoffset', String(a = (a + 4) % 100)); }, 16);`,
  }),
  // an app that shows its second view under a new address without loading again; the same dot goes on moving
  '/views': () => shell('Live map', '<div class="track"><div class="dot"></div></div><button type="button" id="next">Next view</button><p id="view">Overview</p>', {
    style: '.track{position:relative;height:20px}.dot{position:absolute;width:12px;height:12px;background:#e63}',
    script: `const dot = document.querySelector('.dot'); let x = 0; setInterval(() => { dot.style.transform = 'translateX(' + (x = (x + 3) % 300) + 'px)'; }, 16);
document.getElementById('next').onclick = () => { history.pushState({}, '', '/views/route'); document.getElementById('view').textContent = 'Route'; };`,
  }),
  // an SVG (SMIL) animation that repeats for ever, and one that waits for a click
  '/smil': () => shell('Trail map', `<svg width="100" height="100"><circle class="dot" cx="50" cy="50" r="10"><animate attributeName="r" values="10;20;10" dur="1s" repeatCount="indefinite"/></circle>
<rect class="later" x="0" y="0" width="10" height="10"><animate attributeName="x" values="0;20" dur="1s" begin="click" repeatCount="indefinite"/></rect></svg>`),
  // a muted video that plays by itself and loops
  '/video': () => shell('Hike promo', '<video class="promo" src="/promo.webm" width="160" height="90" muted autoplay loop playsinline></video>'),
  // a canvas drawn on every frame and a GIF: neither can be seen from the page's elements
  '/canvas': () => shell('Weather', '<canvas width="200" height="100"></canvas><img src="/radar.gif" width="32" height="32" alt="radar">', {
    script: `const c = document.querySelector('canvas').getContext('2d'); const draw = (t) => { c.clearRect(0, 0, 200, 100); c.fillRect(100 + 80 * Math.sin(t / 300), 40, 10, 10); requestAnimationFrame(draw); }; requestAnimationFrame(draw);`,
  }),
  // what FastQA did to the page: calls to document.getAnimations and whether matchMedia was wrapped
  '/probes': () => shell('Probes', '<button type="button" id="show">Show probes</button><p id="out"></p>', {
    head: `<script>let calls = 0; const own = document.getAnimations.bind(document); document.getAnimations = (...a) => { calls++; return own(...a); };</script>`,
    script: `document.getElementById('show').onclick = () => { document.getElementById('out').textContent = 'getAnimations calls: ' + calls + '; matchMedia: ' + (String(window.matchMedia).includes('[native code]') ? 'native' : 'wrapped') + '; marker: ' + ('__fqMotion' in window ? 'yes' : 'no'); };`,
  }),
};

const srv = http.createServer((req, res) => {
  const p = req.url.split('?')[0];
  if (p === '/radar.gif') { res.writeHead(200, { 'content-type': 'image/gif' }); res.end(GIF); return; }
  if (p === '/promo.webm') { res.writeHead(200, { 'content-type': 'video/webm', 'content-length': WEBM.length }); res.end(WEBM); return; }
  const page = pages[p];
  if (!page) { res.writeHead(404); res.end('not found'); return; }
  res.writeHead(200, { 'content-type': p.endsWith('.css') ? 'text/css' : 'text/html; charset=utf-8' });
  res.end(page());
});
// keep-alive longer than Chromium keeps an idle socket (see bench/motion.mjs)
srv.keepAliveTimeout = 120_000;
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${srv.address().port}`;
const { has, lacks, check, done } = suite('reduced-motion');

/** the reduced motion line of a result, without its "↳ " */
const lineOf = (out) => out.split('\n').find((l) => l.startsWith('↳ reduced motion:'))?.slice(2) ?? '';
const shown = [];
/** `want` with "Nms watched" stands for any time: how long a script's changes were watched differs from run to run */
const expectLine = (name, out, want) => {
  const got = lineOf(out); shown.push(`${name}: ${got || '(no line)'}`);
  const same = want.includes('Nms watched') ? got.replace(/\b\d+ms watched/, 'Nms watched') : got;
  return check(name, same === want, `want: ${want}\ngot:  ${got}\n--- result ---\n${out}`);
};
/** the time a script's changes were watched, as the line gives it */
const watchedMs = (out) => Number(/\b(\d+)ms watched/.exec(lineOf(out))?.[1]);
const READS = 'reduced motion: the page reads the setting';
const NONE = 'reduced motion: nothing here reads prefers-reduced-motion (checked';
const MOVING = 'still moving (seen; may be on purpose):';

const s = await connect({ prefix: 'fq-reduced-motion-' });
const open = (p, extra = {}) => s.call('open', { url: `${base}${p}`, ...extra });
let out;

// ---------------------------------------------------------------- 1. does the page read it, and what still moves
expectLine('reads it in CSS only, and that stops everything', await open('/css-only', { motion: 'reduce' }),
  `${READS} (1 CSS rule in inline style); nothing endless seen moving`);
out = await open('/match-media');
expectLine('reads it with matchMedia only', out, `${READS} (1 matchMedia query); nothing endless seen moving`);
expectLine('reads it, and one animation keeps running (said as maybe on purpose)', await open('/partial'),
  `${READS} (1 CSS rule in inline style); ${MOVING} 1 endless CSS animation (span.map-dot)`);
expectLine('never reads it, with an endless animation', await open('/ignores'),
  `${NONE} 1 stylesheet and matchMedia calls); ${MOVING} 1 endless CSS animation (div.spinner)`);
expectLine('never reads it, with an endless Web Animation a script started', await open('/web-animation'),
  `${NONE} 1 stylesheet and matchMedia calls); ${MOVING} 1 endless Web Animation (span.badge)`);
expectLine('paused, reset to 0.01ms or never shown: not counted as moving', await open('/stopped'),
  `${READS} (1 CSS rule in inline style); nothing endless seen moving`);
expectLine('never reads it, and nothing moves: still one line, so the agent knows there is nothing to stop', await open('/still'),
  `${NONE} 1 stylesheet and matchMedia calls); nothing endless seen moving`);
expectLine('a framework sheet reads it for its own component; the page\'s own spinner ignores it', await open('/framework'),
  `${READS} (1 CSS rule in framework.css); ${MOVING} 1 endless CSS animation (div.own-spinner)`);
expectLine('a cross-origin stylesheet is counted as not read, never as not reading', await open('/cross'),
  `${NONE} 1 stylesheet and matchMedia calls; 1 cross-origin stylesheet could not be read); nothing endless seen moving`);

// ---------------------------------------------------------------- 2. where a rule can hide
for (const [p, where] of [['/supports', 'inline style'], ['/layer', 'inline style'], ['/nesting', 'inline style'], ['/import', 'motion-base.css'], ['/adopted', 'a constructed sheet'], ['/shadow', 'inline style']]) {
  expectLine(`a rule ${p.slice(1)} is found`, await open(p), `${READS} (1 CSS rule in ${where}); nothing endless seen moving`);
}

expectLine('an endless animation inside an open shadow root is seen', await open('/shadow-spinner'),
  `${NONE} 1 stylesheet and matchMedia calls); ${MOVING} 1 endless CSS animation (div.ring)`);

// ---------------------------------------------------------------- 3. movers that are not CSS animations
out = await open('/raf');
// A script's changes are known only from the wait fastqa made anyway. So they are said with the time they were watched,
// never as going on: an animation that ends a second later reads the same at that moment as one that never ends.
expectLine('a script that moves a dot on every frame: said with the time it was watched', out,
  `${NONE} 1 stylesheet and matchMedia calls); ${MOVING} 1 element a script kept changing for the Nms watched (div.dot)`);
check('…that time is the wait that saw it: a second or more', watchedMs(out) >= 1000 && watchedMs(out) <= 3000, lineOf(out));
has('…and the busy line names the element', out, /↳ busy page: .*div\.dot/);
out = await open('/loading');
expectLine('a spinner a script turns only while the page loads: the same words, bounded by the time watched', out,
  `${NONE} 0 stylesheets and matchMedia calls); ${MOVING} 1 element a script kept changing for the Nms watched (circle.spin)`);
lacks('…the line does not say that it goes on', lineOf(out), 'keeps changing');
// a second view of an app, under a new address in the same document: the dot was watched since the page opened, in
// that wait, between the calls and in this one, and the line gives all of that time, not only this short wait
out = await open('/views');
{
  const first = watchedMs(out);
  await new Promise((r) => setTimeout(r, 1200));
  out = await s.call('act', { steps: [{ do: 'click', target: 'Next view' }, { do: 'expect_text', value: 'Route' }] });
  expectLine('a view under a new address in the same document: its line names the mover that went on', out,
    `${NONE} 1 stylesheet and matchMedia calls); ${MOVING} 1 element a script kept changing for the Nms watched (div.dot)`);
  check('…with all the time it was watched, since the wait that first saw it', watchedMs(out) >= first + 1200, `at open ${first}ms, in the second view ${watchedMs(out)}ms\n${out}`);
}
// many movers of one kind (the paths of a drawn map): the name is given once with its count, not three times over
{
  const audit = { rules: 0, sheets: 1, mm: { queries: 0, early: true }, moving: [{ kind: 'css', n: 4, names: ['span.dot', 'span.dot', 'i.ring'] }] };
  const got = motionLine(audit, { n: 75, names: ['path', 'path', 'path'], ms: 1500 });
  check('equal names are given once with their count', got === `${NONE} 1 stylesheet and matchMedia calls); ${MOVING} 4 endless CSS animations (span.dot ×2, i.ring and 1 more), 75 elements a script kept changing for the 1500ms watched (path ×3 and 72 more)`, got);
  // a page that never paused, with no element that changed steadily: the same bound
  const none = motionLine({ rules: 0, sheets: 1, mm: { queries: 0, early: true }, moving: [] }, { n: 0, names: [], ms: 2010 });
  check('a page that never paused, with nobody steady: said with the time watched too', none === `${NONE} 1 stylesheet and matchMedia calls); ${MOVING} a script that kept changing the page for the 2010ms watched`, none);
}
expectLine('a muted video that plays by itself and loops', await open('/video'),
  `${NONE} 0 stylesheets and matchMedia calls); ${MOVING} 1 playing video (video.promo)`);
expectLine('a canvas and a GIF cannot be seen: said as not checked', await open('/canvas'),
  `${NONE} 0 stylesheets and matchMedia calls); nothing endless seen moving; not checked: 1 canvas, 1 GIF or WebP image`);

// a page reached by an action gets its line too, once
out = await open('/match-media');
lacks('a page seen before in this session gets no second line', out, 'reduced motion:');
out = await s.call('act', { steps: [{ do: 'click', target: 'Trail map' }, { do: 'expect_text', value: 'Trail map' }] });
expectLine('a page an action arrives at: an endless SVG animation (one that waits for a click is not counted)', out,
  `${NONE} 0 stylesheets and matchMedia calls); ${MOVING} 1 endless SVG animation (circle.dot)`);
lacks('…and its line is not repeated on the next action', await s.call('act', { steps: [{ do: 'expect_text', value: 'Trail map' }] }), 'reduced motion:');
await s.close();

// ---------------------------------------------------------------- 4. a session without motion pays nothing
{
  const c = await connect({ prefix: 'fq-reduced-motion-off-' });
  const probe = async () => (await c.call('act', { steps: [{ do: 'click', target: 'Show probes' }] }));
  out = await c.call('open', { url: `${base}/probes` });
  out += await c.call('open', { url: `${base}/ignores` });
  lacks('no motion: no line', out, 'reduced motion');
  await c.call('open', { url: `${base}/probes` });
  has('no motion: no init script and no evaluation in the page', await probe(), 'getAnimations calls: 0; matchMedia: native; marker: no');
  // switched on later in the same session, on a page that does not load again (only its #hash changes): its matchMedia
  // calls could not be watched, and the line says so instead of "nothing reads it"
  await c.call('open', { url: `${base}/ignores` });
  out = await c.call('open', { url: `${base}/ignores#top`, motion: 'reduce' });
  has('motion switched on for a page already loaded: its matchMedia calls are said not watched', lineOf(out),
    `${NONE} 1 stylesheet; matchMedia calls were not watched: the page loaded before the setting was on); ${MOVING} 1 endless CSS animation (div.spinner)`);
  // the script is added then, and the next load is watched from its start
  out = await c.call('open', { url: `${base}/probes` });
  has('motion switched on later: the line comes, with matchMedia watched from the page start', lineOf(out), `${NONE} 0 stylesheets and matchMedia calls); nothing endless seen moving`);
  has('…one evaluation, and matchMedia wrapped', await probe(), 'getAnimations calls: 1; matchMedia: wrapped; marker: yes');
  out = await c.call('open', { url: `${base}/ignores`, motion: 'no-preference' });
  lacks('motion set back to no-preference: no line', out, 'reduced motion');
  await c.call('open', { url: `${base}/probes` });
  has('…and no evaluation', await probe(), 'getAnimations calls: 0');
  await c.close();
}

console.log(`\n${shown.join('\n')}`);
srv.close(); remote.close();
process.exit(done() ? 1 : 0);
