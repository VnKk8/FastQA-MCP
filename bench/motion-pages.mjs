// Fixtures for bench/motion.mjs: pages that move. A control that never holds still, a control named by its title, a
// page a script keeps changing, a bottom sheet and a carousel that answer to swipes (and, for what a swipe moves: a
// snap carousel, a list with a strip nested in it, a right-to-left page, frames, a row, a slider, a map, and a strip on
// pages a phone lays out wider than its screen), a page that reads
// prefers-reduced-motion, pages to go back between, timed work and a menu that drops frames on a slow CPU. Served by
// the demo server under /motion/<kind>.

const shell = (title, body, script = '', style = '') => `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title>
<style>body{font-family:sans-serif;max-width:720px;margin:40px auto}${style}</style></head><body>
${body}
<script>${script}</script></body></html>`;

const out = `<p id="out" role="status"></p>`;
const say = (text) => `document.getElementById('out').textContent = ${JSON.stringify(text)};`;
// for the pages of moving controls: every button says its own name when clicked; a bob as on /motion/wobble
const named = `document.querySelectorAll('button').forEach((b) => { b.onclick = () => { document.getElementById('out').textContent = (b.getAttribute('aria-label') || b.textContent) + ' clicked'; }; });`;
const bob = '@keyframes bob{0%,100%{transform:translateY(0)}50%{transform:translateY(-12px)}}.bob{animation:bob .6s ease-in-out infinite}';

const pages = {
  // a call-to-action that bobs for ever (a CSS animation), next to one that stands still
  wobble: () => shell('Motion wobble', `<h1>Zones</h1>
<button type="button" id="go" class="bob">Pick a zone</button> <button type="button" id="still">Still button</button>
${out}`, `
document.getElementById('go').onclick = () => { ${say('Zones open')} };
document.getElementById('still').onclick = () => { ${say('Still clicked')} };`,
  '@keyframes bob{0%,100%{transform:translateY(0)}50%{transform:translateY(-12px)}}.bob{animation:bob .6s ease-in-out infinite}'),

  // ---- more controls that never hold still, for the click family. Every button says its own name when clicked.
  // movement that stays over one spot: a pulse in size, a turn, a shake, a wrapper that carries the movement, and a
  // parent whose shimmer moves nothing
  moves: () => shell('Motion moves', `<h1>Trails</h1>
<button type="button" class="pulse">Pulse button</button>
<button type="button" class="turn">Turn button</button>
<button type="button" class="shake">Shake button</button>
<div class="carry"><button type="button">Carried button</button></div>
<div class="shimmer"><button type="button">Shimmer button</button></div>
${out}`, named, `button{display:block;margin:50px 90px}
@keyframes pulse{from{transform:scale(1)}to{transform:scale(1.2)}}.pulse{animation:pulse .5s ease-in-out infinite alternate}
@keyframes turn{to{transform:rotate(360deg)}}.turn{animation:turn 1s linear infinite}
@keyframes shake{0%,100%{transform:translateX(-5px) rotate(-4deg)}50%{transform:translateX(5px) rotate(4deg)}}.shake{animation:shake .3s linear infinite}
@keyframes carry{from{transform:translateY(0)}to{transform:translateY(-10px)}}.carry{animation:carry .4s ease-in-out infinite alternate}
@keyframes shimmer{from{background-position:-200px 0}to{background-position:200px 0}}
.shimmer{position:relative;background:linear-gradient(90deg,#eee,#ccc,#eee) 0 0/200px 100%;animation:shimmer 1s linear infinite}
.shimmer::after{content:"";position:absolute;inset:0;pointer-events:none;background:linear-gradient(90deg,transparent,rgba(255,255,255,.6),transparent) 0 0/200px 100%;animation:shimmer 1s linear infinite}`),

  // movement that travels: a button that slides far back and forth, one on a marquee tape, a small icon that moves
  // nearly its own width, one that moves less, and a wide button that moves as far as the first icon
  far: () => shell('Motion far', `<h1>Lifts</h1>
<button type="button" class="slide">Slide button</button>
<div class="marquee"><div class="tape"><button type="button">Marquee button</button></div></div>
<button type="button" class="icon hop14" aria-label="Far icon"></button>
<button type="button" class="icon hop10" aria-label="Near icon"></button>
<button type="button" class="wide hop14">Wide button</button>
${out}`, named, `button{display:block;margin:30px 60px}
@keyframes slide{from{transform:translateX(0)}to{transform:translateX(200px)}}.slide{animation:slide .8s ease-in-out infinite alternate}
.marquee{overflow:hidden;width:400px}@keyframes tape{from{transform:translateX(300px)}to{transform:translateX(-200px)}}.tape{animation:tape 3s linear infinite}
.icon{width:16px;height:16px;padding:0;border:0;background:#36c}.wide{width:200px}
@keyframes hop14{from{transform:translateX(0)}to{transform:translateX(14px)}}.hop14{animation:hop14 .4s ease-in-out infinite alternate}
@keyframes hop10{from{transform:translateX(0)}to{transform:translateX(10px)}}.hop10{animation:hop10 .4s ease-in-out infinite alternate}`),

  // a bobbing button under a veil, and a bobbing button that is disabled: neither can be clicked by a person
  guarded: () => shell('Motion guarded', `<h1>Passes</h1>
<div class="stage"><button type="button" class="bob">Covered button</button><div class="veil" id="veil"></div></div>
<p><button type="button" class="bob" disabled>Disabled button</button></p>
${out}`, `${named}
document.getElementById('veil').onclick = () => { ${say('Veil clicked')} };`,
  `${bob}.stage{position:relative;display:inline-block;padding:24px}.veil{position:absolute;inset:0;background:rgba(0,0,0,.2)}`),

  // a bobbing button on a page whose own listener swallows every pointer event before anything else sees it
  swallowed: () => shell('Motion swallowed', `<h1>Passes</h1>
<button type="button" class="bob">Deaf button</button>
<p id="n">Swallowed 0</p>
${out}`, `${named}
let n = 0;
for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) {
  addEventListener(type, (e) => { e.stopImmediatePropagation(); if (type === 'pointerdown') document.getElementById('n').textContent = 'Swallowed ' + (++n); }, true);
}`, bob),

  // buttons a script moves on every frame (no CSS animation): one a little, one far. Round a circle and along a flat
  // loop, never there and back along a line: two frames on either side of a turning point would show the same place,
  // and a control that is in the same place for two frames is one that held still.
  scripted: () => shell('Motion scripted', `<h1>Huts</h1>
<button type="button" id="near">Script button</button>
<button type="button" id="farjs">Script slide button</button>
${out}`, `${named}
const near = document.getElementById('near'); const farjs = document.getElementById('farjs');
const tick = (t) => {
  near.style.transform = 'translate(' + 6 * Math.cos(t / 150) + 'px,' + 6 * Math.sin(t / 150) + 'px)';
  farjs.style.transform = 'translate(' + (150 + 150 * Math.sin(t / 300)) + 'px,' + 4 * Math.cos(t / 300) + 'px)';
  requestAnimationFrame(tick);
};
requestAnimationFrame(tick);`, 'button{display:block;margin:40px 60px}'),

  // movement that ends: a menu that slides in (a transition), a dialog that drops in (an animation that runs once), and
  // a dialog that drops in with a button that pulses for ever
  enter: () => shell('Motion enter', `<h1>Huts</h1>
<button type="button" id="openmenu">Open menu</button> <button type="button" id="opendialog">Open dialog</button> <button type="button" id="openoffer">Open offer</button>
<div class="menu" id="menu"><button type="button">Menu item</button></div>
<div class="dialog" id="dialog" hidden><button type="button">Dialog button</button></div>
<div class="dialog" id="offer" hidden><button type="button" class="pulse">Offer button</button></div>
${out}`, `${named}
document.getElementById('openmenu').onclick = () => document.getElementById('menu').classList.add('open');
document.getElementById('opendialog').onclick = () => { document.getElementById('dialog').hidden = false; };
document.getElementById('openoffer').onclick = () => { document.getElementById('offer').hidden = false; };`,
  `.menu{position:fixed;top:140px;left:0;padding:20px;background:#eee;transform:translateX(-260px);transition:transform .6s}.menu.open{transform:none}
.dialog{position:fixed;top:240px;left:300px;padding:30px;background:#ddd;animation:drop .6s ease-out both}@keyframes drop{from{transform:translateY(-200px)}to{transform:none}}
@keyframes pulse{from{transform:scale(1)}to{transform:scale(1.2)}}.pulse{animation:pulse .5s ease-in-out infinite alternate}`),

  // bobbing controls for the rest of the click family: a checkbox, a button that wants two clicks, one that answers
  // the pointer coming over it, and a link to another page
  family: () => shell('Motion family', `<h1>Passes</h1>
<p><input type="checkbox" id="news" class="lift" aria-label="Newsletter"></p>
<p><button type="button" class="lift" id="twice">Twice button</button></p>
<p><button type="button" class="lift" id="over">Over button</button></p>
<p><a class="lift" href="/motion/back2">Moving link</a></p>
${out}`, `
document.getElementById('news').onchange = (e) => { document.getElementById('out').textContent = 'Newsletter ' + (e.target.checked ? 'on' : 'off'); };
document.getElementById('twice').ondblclick = () => { ${say('Clicked twice')} };
document.getElementById('over').onmouseenter = () => { ${say('Pointer over')} };`,
  '@keyframes lift{from{transform:translateY(0)}to{transform:translateY(-5px)}}.lift{display:inline-block;animation:lift .4s ease-in-out infinite alternate}'),

  // the bobbing button of /motion/wobble inside an iframe, and one inside an open shadow root
  framed: () => shell('Motion framed', `<h1>Huts</h1><iframe src="/motion/wobble" title="Zones frame" width="420" height="220"></iframe>`),
  // the same iframe under a veil of the page around it: nothing inside the frame can see that veil
  veiled: () => shell('Motion veiled', `<h1>Huts</h1>
<div class="stage"><iframe src="/motion/wobble" title="Zones frame" width="420" height="220"></iframe><div class="veil" id="veil"></div></div>
${out}`, `document.getElementById('veil').onclick = () => { ${say('Veil clicked')} };`,
  '.stage{position:relative;display:inline-block}.veil{position:absolute;inset:0;background:rgba(0,0,0,.2)}'),
  shadow: () => shell('Motion shadow', `<h1>Huts</h1><div id="host"></div>${out}`, `
const root = document.getElementById('host').attachShadow({ mode: 'open' });
root.innerHTML = '<style>${bob}</style><button type="button" class="bob">Shadow button</button>';
root.querySelector('button').onclick = () => { ${say('Shadow button clicked')} };`),

  // a chip whose title is not its text: listed by its title, which must also find it
  titled: () => shell('Motion titled', `<h1>Lift</h1>
<button type="button" class="chip" title="Lift hours"><i class="dot"></i><b>Lift closed</b></button>
${out}`, `
document.querySelector('.chip').onclick = () => { ${say('Opens at 08:30')} };`),

  // a dot a script moves on every frame, and a button whose message comes a moment later
  busy: () => shell('Motion busy', `<h1>Map</h1>
<div class="track"><div class="dot"></div></div>
<button type="button" id="show">Show message</button>
${out}`, `
const dot = document.querySelector('.dot');
const tick = (t) => { dot.style.transform = 'translateX(' + Math.round(100 + 90 * Math.sin(t / 300)) + 'px)'; requestAnimationFrame(tick); };
requestAnimationFrame(tick);
document.getElementById('show').onclick = () => setTimeout(() => { ${say('Message shown')} }, 300);`,
  '.track{position:relative;height:20px}.dot{position:absolute;width:12px;height:12px;border-radius:6px;background:#e63}'),

  // the same page without the moving dot
  calm: () => shell('Motion calm', `<h1>Map</h1>
<button type="button" id="show">Show message</button>
${out}`, `
document.getElementById('show').onclick = () => setTimeout(() => { ${say('Message shown')} }, 300);`),

  // a bottom sheet whose handle is dragged up (pointer events: mouse or touch), and a carousel that only listens to
  // touch events, as many mobile carousels do
  sheet: () => shell('Motion sheet', `<h1>Rides</h1>
<div class="carousel" aria-label="Rides carousel"><div class="slide" id="slide">Slide 1</div></div>
<div class="sheet"><div class="handle" role="button" aria-label="Drag handle"></div><p>Pull up for details</p></div>
${out}`, `
const handle = document.querySelector('.handle');
let from = null;
handle.addEventListener('pointerdown', (e) => { from = e.clientY; handle.setPointerCapture(e.pointerId); });
handle.addEventListener('pointerup', (e) => {
  if (from === null) return;
  const dy = e.clientY - from; from = null;
  if (dy < -80) { document.querySelector('.sheet').classList.add('open'); ${say('Sheet expanded')} }
  else if (dy > 80) { document.querySelector('.sheet').classList.remove('open'); ${say('Sheet collapsed')} }
});
const car = document.querySelector('.carousel');
let startX = null;
car.addEventListener('touchstart', (e) => { startX = e.touches[0].clientX; }, { passive: true });
car.addEventListener('touchend', (e) => {
  if (startX === null) return;
  const dx = e.changedTouches[0].clientX - startX; startX = null;
  if (dx < -50) { document.getElementById('slide').textContent = 'Slide 2'; ${say('Swiped to slide 2')} }
});`,
  `.carousel{height:120px;background:#ddd;touch-action:pan-y;margin:10px 0}.slide{padding:40px;text-align:center}
.sheet{position:fixed;left:0;right:0;bottom:0;height:160px;background:#222;color:#fff;transition:height .2s}
.sheet.open{height:70vh}.handle{height:36px;margin:0 auto;width:120px;touch-action:none;background:#555;border-radius:0 0 8px 8px}`),

  // a trail-card carousel as wide as the screen that snaps to each card (native scroll-snap, no script), and a page tall
  // enough to scroll
  snap: () => shell('Motion snap', `<h1>Trails</h1>
<div class="snap" aria-label="Trail cards"><div class="card">Trail 1</div><div class="card">Trail 2</div><div class="card">Trail 3</div><div class="card">Trail 4</div></div>
<p class="tall">Trail map below</p>`, '',
  `body{margin:0;max-width:none}.snap{display:flex;overflow-x:auto;scroll-snap-type:x mandatory}
.card{flex:0 0 100%;height:160px;scroll-snap-align:start;background:#cde;box-sizing:border-box;padding:60px 20px;text-align:center}
.tall{height:2000px}`),

  // a long guide in parts of 600 px: the page itself scrolls, and a flick on a phone carries it on after the finger lifts
  guide: () => shell('Motion guide', Array.from({ length: 12 }, (_, i) => `<section id="part${i + 1}"><h2>Part ${i + 1}</h2><p>Text of part ${i + 1}.</p></section>`).join('\n'), '',
    'body{margin:0;max-width:none}section{height:600px;border-bottom:1px solid #ccc;padding:20px;box-sizing:border-box}'),

  // a vertical list that scrolls inside the page, with a horizontal photo strip nested in it
  list: () => shell('Motion list', `<h1>Stops</h1>
<div class="list" aria-label="Stop list"><div class="strip" aria-label="Photo strip">${[1, 2, 3, 4, 5].map((i) => `<div class="photo">Photo ${i}</div>`).join('')}</div>
${Array.from({ length: 20 }, (_, i) => `<div class="stop">Stop ${i + 1}</div>`).join('\n')}</div>`, '',
  `body{margin:0;max-width:none}.list{height:400px;overflow-y:auto}.strip{display:flex;overflow-x:auto}
.photo{flex:0 0 200px;height:120px;background:#dec;border-right:4px solid #fff}.stop{height:60px;border-bottom:1px solid #ccc}`),

  // the snap carousel on a right-to-left page: scrollLeft starts at 0 and goes negative
  rtl: () => pages.snap().replace('<html lang="en">', '<html lang="ar" dir="rtl">'),

  // the snap page in a frame: same origin, or (?cross) another origin (localhost instead of 127.0.0.1)
  frame: () => shell('Motion frame', `<h1>Framed</h1><iframe title="Trails frame"></iframe>`, `
const f = document.querySelector('iframe');
f.src = (new URLSearchParams(location.search).has('cross') ? location.origin.replace('127.0.0.1', 'localhost') : '') + '/motion/snap';`,
  'body{margin:0;max-width:none}iframe{width:100%;height:320px;border:0}'),

  // gestures a script answers: a row swiped aside to show its Delete button (touch events only), a range slider, an
  // offer carousel that moves on after a fast swipe and springs back after a slow one (pointer events: the speed is
  // the page's own decision, the same in every browser), a map that pans (pointer events), a small chip and a box
  // partly off the screen
  gestures: () => shell('Motion gestures', `<h1>Gestures</h1>
<div class="rowwrap"><button type="button" class="del">Delete</button><div class="row" aria-label="Invoice row">Invoice A</div></div>
<input type="range" aria-label="Price limit" min="0" max="100" value="50">
<div class="flick" aria-label="Offers"><div class="track"><div>Offer 1</div><div>Offer 2</div></div></div>
<div class="map" aria-label="Trail map"><div class="layer">Map tiles</div></div>
<button type="button" class="chip">Tag</button>
<div class="peek">Peek box</div>
${out}`, `
const row = document.querySelector('.row'); let rx = null; let dx = 0;
row.addEventListener('touchstart', (e) => { rx = e.touches[0].clientX; }, { passive: true });
row.addEventListener('touchmove', (e) => { if (rx === null) return; dx = Math.max(-100, Math.min(0, e.touches[0].clientX - rx)); row.style.transform = 'translateX(' + dx + 'px)'; }, { passive: true });
row.addEventListener('touchend', () => { rx = null; const open = dx < -50; dx = 0; row.style.transform = open ? 'translateX(-80px)' : ''; if (open) { ${say('Delete shown')} } });
const flick = document.querySelector('.flick'); const track = flick.querySelector('.track'); let fx = null; let ft = 0;
flick.addEventListener('pointerdown', (e) => { fx = e.clientX; ft = performance.now(); flick.setPointerCapture(e.pointerId); });
flick.addEventListener('pointermove', (e) => { if (fx !== null) track.style.transform = 'translateX(' + Math.min(0, e.clientX - fx) + 'px)'; });
flick.addEventListener('pointerup', (e) => {
  if (fx === null) return;
  const d = fx - e.clientX; const speed = d / Math.max(1, performance.now() - ft); fx = null;
  const next = d > flick.clientWidth / 2 || (d > 30 && speed > 0.5);
  track.style.transform = next ? 'translateX(-' + flick.clientWidth + 'px)' : '';
  document.getElementById('out').textContent = next ? 'Offer 2 shown (' + (d > flick.clientWidth / 2 ? 'past half' : 'fast swipe') + ')' : 'Offer 1 shown (sprang back)';
});
const map = document.querySelector('.map'); const layer = map.querySelector('.layer'); let m0 = null; let at = [0, 0];
map.addEventListener('pointerdown', (e) => { m0 = [e.clientX - at[0], e.clientY - at[1]]; map.setPointerCapture(e.pointerId); });
map.addEventListener('pointermove', (e) => { if (!m0) return; at = [e.clientX - m0[0], e.clientY - m0[1]]; layer.style.transform = 'translate(' + at[0] + 'px,' + at[1] + 'px)'; });
map.addEventListener('pointerup', () => { m0 = null; });`,
  `body{margin:0;max-width:none}h1{margin:8px 0;font-size:20px}.rowwrap{position:relative;height:48px;overflow:hidden}
.del{position:absolute;right:0;top:0;height:48px;width:80px}.row{position:relative;height:48px;line-height:48px;background:#eee;touch-action:pan-y}
input[type=range]{display:block;width:300px;margin:12px 0}.flick,.map{user-select:none}.flick{width:300px;height:80px;overflow:hidden;touch-action:none;background:#eef}
.track{display:flex;width:600px}.track div{flex:0 0 300px;line-height:80px;text-align:center}
.map{width:300px;height:140px;overflow:hidden;touch-action:none;background:#cdb;margin-top:8px}.layer{width:900px;height:420px;background:#bca}
.chip{display:block;width:44px;margin:8px 0}.peek{margin-left:-150px;width:300px;height:40px;background:#fdc;text-align:right}`),

  // a gallery strip whose touch and mouse listeners say where the finger (or the mouse) went down, on what, and where it
  // lifted, on a page that a phone lays out wider than its screen: drawn at 50% (zoomhalf: 780×1328 page pixels on a
  // 390×664 screen) or with no viewport tag at all (nometa: 980 pixels wide), the strip low and right, where the page is
  // wider than the screen. zoomfull: a normal phone page, the strip on its screen.
  zoomhalf: () => gallery('width=device-width, initial-scale=0.5', 420, 760),
  nometa: () => gallery('', 420, 760),
  zoomfull: () => gallery('width=device-width, initial-scale=1', 25, 300),

  // two pages to go back between, and a page that opens a sheet as a history entry (Back closes it)
  back1: () => shell('Motion back 1', `<h1>First page</h1><a href="/motion/back2">Next page</a>`),
  back2: () => shell('Motion back 2', `<h1>Second page</h1>`),
  spa: () => shell('Motion spa', `<h1>Map</h1><button type="button" id="open">Open sheet</button>${out}`, `
document.getElementById('open').onclick = () => { history.pushState({ sheet: 1 }, '', '#sheet'); ${say('Sheet open')} };
addEventListener('popstate', () => { ${say('Sheet closed')} });`),

  // a fixed amount of work, timed by the page: what a slower CPU makes slower
  cpu: () => shell('Motion cpu', `<h1>Work</h1><button type="button" id="run">Run work</button>${out}`, `
document.getElementById('run').onclick = () => {
  const t = performance.now(); let x = 0;
  for (let i = 0; i < 2e7; i++) x += Math.sqrt(i);
  document.getElementById('out').textContent = 'Work took ' + Math.round(performance.now() - t) + ' ms' + (x < 0 ? '!' : '');
};`),

  // a menu that slides in by script for a second, with a fixed amount of work in every frame (?n= square roots, which
  // the test sizes to about 24 ms on the full CPU): frames over 50 ms on one four times slower. Counted work, not a
  // wait on the clock, which a slower CPU would not make longer
  jank: () => shell('Motion jank', `<h1>Menu</h1><button type="button" id="open">Open menu</button>
<div class="menu" id="menu">Menu</div>${out}`, `
const n = Number(new URLSearchParams(location.search).get('n')) || 1e7;
let sink = 0;
document.getElementById('open').onclick = () => {
  const menu = document.getElementById('menu'); const t0 = performance.now();
  const frame = (t) => {
    let x = 0; for (let i = 0; i < n; i++) x += Math.sqrt(i); // the work of a heavy frame, as /motion/cpu does it
    sink += x;
    const p = Math.min(1, (t - t0) / 1000);
    menu.style.transform = 'translateX(' + Math.round(-300 + 300 * p) + 'px)';
    if (p < 1) requestAnimationFrame(frame); else { ${say('Menu open')} }
  };
  requestAnimationFrame(frame);
};`, '.menu{position:fixed;top:0;left:0;width:280px;height:100vh;background:#222;color:#fff;transform:translateX(-300px)}'),

  // what the page reads from prefers-reduced-motion, kept current
  prefers: () => shell('Motion prefers', `<h1>Motion</h1>
<p id="m"></p>`, `
const q = matchMedia('(prefers-reduced-motion: reduce)');
const show = () => { document.getElementById('m').textContent = 'Motion: ' + (q.matches ? 'reduce' : 'full'); };
show(); q.addEventListener('change', show);`),
};

function gallery(meta, left, top) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">${meta ? `<meta name="viewport" content="${meta}">` : ''}<title>Gallery</title>
<style>body{margin:0;font-family:sans-serif}#strip{position:absolute;left:${left}px;top:${top}px;width:340px;height:200px;background:#cde;touch-action:none;user-select:none}</style></head><body>
<h1 style="margin:0;font-size:16px">Gallery</h1><p id="out" role="status"></p>
<div id="strip" aria-label="Gallery strip">Photos</div>
<script>
const strip = document.getElementById('strip'); const out = document.getElementById('out');
const at = (p) => Math.round(p.clientX) + ',' + Math.round(p.clientY);
let down = '';
strip.addEventListener('touchstart', (e) => { down = 'touch on ' + e.target.id + ' from ' + at(e.touches[0]); }, { passive: true });
strip.addEventListener('touchend', (e) => { out.textContent = down + ' to ' + at(e.changedTouches[0]); });
strip.addEventListener('mousedown', (e) => { down = 'mouse on ' + e.target.id + ' from ' + at(e); });
addEventListener('mouseup', (e) => { if (down.startsWith('mouse')) out.textContent = down + ' to ' + at(e); });
</script></body></html>`;
}

/** A /motion/<kind> page, or undefined. */
export function motionPage(pathname) {
  const m = /^\/motion\/(\w+)$/.exec(pathname);
  return m && pages[m[1]] ? pages[m[1]]() : undefined;
}
