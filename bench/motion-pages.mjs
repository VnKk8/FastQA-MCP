// Fixtures for bench/motion.mjs: pages that move. A control that never holds still, a control named by its title, a
// page a script keeps changing, a bottom sheet and a carousel that answer to swipes, a page that reads
// prefers-reduced-motion, pages to go back between, timed work and a menu that drops frames on a slow CPU. Served by
// the demo server under /motion/<kind>.

const shell = (title, body, script = '', style = '') => `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title>
<style>body{font-family:sans-serif;max-width:720px;margin:40px auto}${style}</style></head><body>
${body}
<script>${script}</script></body></html>`;

const out = `<p id="out" role="status"></p>`;
const say = (text) => `document.getElementById('out').textContent = ${JSON.stringify(text)};`;

const pages = {
  // a call-to-action that bobs for ever (a CSS animation), next to one that stands still
  wobble: () => shell('Motion wobble', `<h1>Zones</h1>
<button type="button" id="go" class="bob">Pick a zone</button> <button type="button" id="still">Still button</button>
${out}`, `
document.getElementById('go').onclick = () => { ${say('Zones open')} };
document.getElementById('still').onclick = () => { ${say('Still clicked')} };`,
  '@keyframes bob{0%,100%{transform:translateY(0)}50%{transform:translateY(-12px)}}.bob{animation:bob .6s ease-in-out infinite}'),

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

/** A /motion/<kind> page, or undefined. */
export function motionPage(pathname) {
  const m = /^\/motion\/(\w+)$/.exec(pathname);
  return m && pages[m[1]] ? pages[m[1]]() : undefined;
}
