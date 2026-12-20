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
const STACK = (twins, many, spin) => `${head('Stack', `${many ? Array.from({ length: 20001 }, (_, i) => `.r${i}{color:#000}`).join('') : ''}#a,#b{position:absolute;left:300px;top:100px;width:200px;height:60px;border:0;font-size:16px}
#a{z-index:2;background:${twins ? '#d8e8f8' : '#19A88F'}}#b{z-index:1;background:${twins ? '#d8e8f8' : '#c0392b'}}
body.flip #a{z-index:1}body.flip #b{z-index:2}#b.up{z-index:3}body.dark{background:#223}
#sw.on ~ #b{z-index:3}#sw.pe ~ #a{pointer-events:none}body:has(#flag:checked) #b{z-index:3}#box:focus-within ~ #b{z-index:3}#mark ~ #b{z-index:3}
@keyframes turn{to{transform:rotate(360deg)}}#spin{animation:turn 1s linear infinite}`)}
<h1 style="position:absolute;left:20px;top:10px;margin:0">Stack</h1>
${spin ? '<div id="spin" style="position:absolute;left:20px;top:200px;width:30px;height:30px;background:#888"></div>' : ''}
<div id="box" style="position:absolute;left:20px;top:500px;width:200px;height:30px"><input id="sink" aria-label="Search" style="width:180px"></div>
<input type="checkbox" id="flag" aria-label="Flag" style="position:absolute;left:20px;top:560px">
<p id="note" style="position:absolute;left:20px;top:600px;margin:0">Note</p>
<button type="button" id="ico" style="position:absolute;left:700px;top:300px;width:200px;height:60px" onclick="${post('ico')}"><span style="pointer-events:none;display:inline-block;width:150px;height:40px;line-height:40px">Star</span></button>
<div id="sw"></div>
<button type="button" id="a" onclick="${post('keep')}">${twins ? 'Open' : 'Keep'}</button>
<button type="button" id="b" onclick="${post('wipe')}">${twins ? 'Open' : 'Delete all'}</button>
<button type="button" id="solo" style="position:absolute;left:300px;top:300px;width:200px;height:60px" onclick="${post('solo')}">Save</button>
<div id="pair2"><button type="button" id="c" style="position:absolute;left:700px;top:100px;width:200px;height:60px;border:0;background:#c0392b" onclick="${post('wipe2')}">Delete all</button><button type="button" id="d" style="position:absolute;left:700px;top:100px;width:200px;height:60px;border:0;background:#19A88F" onclick="${post('keep2')}">Keep</button></div>
<label style="position:absolute;left:20px;top:420px;width:260px;height:30px"><input type="checkbox" id="agree" onchange="fetch('/api/agree?now=' + this.checked, { method: 'POST' })"> I agree to the terms</label>
<label style="position:absolute;left:320px;top:420px;width:260px;height:30px"><input type="checkbox" id="news" onchange="fetch('/api/news?now=' + this.checked, { method: 'POST' })"> Send me the news</label>
<script>
const made = new CSSStyleSheet(); document.adoptedStyleSheets = [made];
const own = document.styleSheets[0];
const change = {
  // R55: the style sheet itself is changed by a script, and no node or attribute of the document is
  insert() { own.insertRule('#a{z-index:1}', own.cssRules.length); own.insertRule('#b{z-index:2}', own.cssRules.length); },
  rule() { for (const r of own.cssRules) if (r.selectorText === '#b') r.style.zIndex = '5'; },
  replace() { made.replaceSync('#a{z-index:1}#b{z-index:2}'); },
  adopt() { const s = new CSSStyleSheet(); s.replaceSync('#a{z-index:1}#b{z-index:2}'); document.adoptedStyleSheets = [made, s]; },
  // a rule that restyles the page and moves nothing
  tint() { own.insertRule('body{background:#223}', own.cssRules.length); },
  // the one beneath is put after the other in the document: the order of the two is all that changes
  reorder() { document.getElementById('d').after(document.getElementById('c')); },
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
  // C1: which of the two is on top is turned around with nothing of either changing
  // a class of a sibling that comes before them, read by a sibling rule
  on() { document.getElementById('sw').classList.add('on'); },
  // the same sibling's class makes the one on top take no clicks: the click falls through to the one beneath
  pe() { document.getElementById('sw').classList.add('pe'); },
  // a box ticked by a script elsewhere (a property: no mutation at all), read by :has()
  flag() { document.getElementById('flag').checked = true; },
  // an animation raises the one beneath (no mutation, no rule text)
  anim() { document.getElementById('b').animate([{ zIndex: 3 }, { zIndex: 3 }], { duration: 1e9, fill: 'forwards' }); },
  // a script moves the focus into a box elsewhere, read by :focus-within
  focus() { document.getElementById('sink').focus(); },
  // a node is put in elsewhere, read by a sibling rule
  mark() { const m = document.createElement('span'); m.id = 'mark'; document.body.insertBefore(m, document.getElementById('a')); },
  // an attribute of something unrelated far from every control
  attr() { document.getElementById('note').setAttribute('data-seen', '1'); },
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

// R56: a password field inside a closed shadow root, in the colour the tests look for in an image; ?empty: it holds
// nothing; ?open: the same field in a root that can be looked into.
const VAULT = (empty, open) => `${head('Vault')}<h1 style="position:absolute;left:20px;top:10px;margin:0">Vault</h1>
<div id="vault" style="position:absolute;left:300px;top:100px;width:200px;height:60px"></div>
<button type="button" id="far" style="position:absolute;left:300px;top:300px;width:200px;height:60px" onclick="${post('far')}">Save</button>
<script>
document.getElementById('vault').attachShadow({ mode: '${open ? 'open' : 'closed'}' }).innerHTML = '<input type="password" value="${empty ? '' : 'not-for-an-image'}" aria-label="Code" style="position:absolute;left:0;top:0;width:200px;height:60px;box-sizing:border-box;border:0;background:#ff00ff;color:#ff00ff">';
const change = { none() {} };
${LISTEN}</script></body></html>`;

// R60: a page that keeps the browser from answering one event of the mouse for a while (its handler does not return),
// once. Every event of the mouse that reaches the button is told to the server, numbered in the order it arrived.
const LATE = (on, ms) => `${head('Late')}<button type="button" id="go" style="position:absolute;left:300px;top:100px;width:200px;height:60px">Go</button>
<script>
let n = 0, held = false;
const go = document.getElementById('go');
for (const type of ['mousemove', 'mousedown', 'mouseup', 'click']) go.addEventListener(type, () => {
  const k = ++n;
  if (type === '${on}' && !held) { held = true; const t = Date.now(); while (Date.now() - t < ${ms}) {} }
  fetch('/api/' + String(k).padStart(2, '0') + '-' + type, { method: 'POST' });
});
</script></body></html>`;

// R72 (1.4.4): what turns two things at one place around, or puts another thing at the point, with no record of the
// document, no rule text and no new animation: an animation or a transition that ENDS, and the pointer itself, which
// comes to rest at the point before the button goes down. And what was refused already, kept so.
//   mode anim: the one beneath is held on top by an animation that is there when the image is taken
//   mode wait: a transition that has begun and waits: the one beneath comes on top when it ends
//   mode hover: where the pointer rests, the one beneath comes on top
//   mode row: a row shows its actions where the pointer rests, over the date the image shows there
//   mode same: the pointer changes only the look of the control, and a script puts a mark inside it
//   mode link: a style sheet of another origin (its rules cannot be read), nothing else
//   mode slow: a style sheet that is still on its way when the image is taken
// R72, from the review of 1.4.4: what a page does to the very thing under the pointer, or inside it, when the pointer
// comes; and the second press of a double click, which goes to whatever the first click left at the point.
//   mode card: a link shows a mark of its own, with its own handler, inside itself under the pointer
//   mode rowicon: a row that is no control shows such a mark inside itself
//   mode ground: the pointer over the empty page brings a part with a handler under itself
//   mode relabel: the same button, renamed by the pointer · mode icon: its drawing swapped, its name kept
//   mode label: only its accessible name changes · mode look: only its look changes (a rule)
//   mode dbl: the first click of two puts another button at the point · mode dblname: it renames the same one
//   mode dblsame: the first click only marks the button
const UNDER = (mode) => `${head('Under', `#card,.line,.b{position:absolute;left:300px;top:100px;width:300px;height:60px}
#card,.line{display:block;background:#eee}#card .del,.line i{display:none;position:absolute;right:0;top:0;width:100px;height:60px;background:#c0392b}
#card:hover .del,.line:hover i{display:block}#look:hover{background:#0c7a66}.b i{display:block;width:20px;height:20px;background:#e0a800}`)}
<button type="button" id="away" style="position:absolute;left:20px;top:700px;width:120px;height:40px">Away</button>
${mode === 'card' ? `<a id="card" href="#x" onclick="${post('open')};return false"><span>Invoice 5</span><span class="del" onclick="event.preventDefault();event.stopPropagation();${post('remove')}"></span></a>` : ''}
${mode === 'rowicon' ? `<div class="line" onclick="${post('open')}"><span>Order 1000</span><i onclick="event.stopPropagation();${post('remove')}"></i></div>` : ''}
${mode === 'relabel' || mode === 'icon' || mode === 'label' ? `<button type="button" class="b" id="b" data-act="view" ${mode === 'relabel' ? '' : 'aria-label="View"'} onclick="fetch('/api/' + this.dataset.act, { method: 'POST' })">${mode === 'relabel' ? 'View' : '<i></i>'}</button>` : ''}
${mode === 'look' ? `<button type="button" class="b" id="look" onclick="${post('keep')}">Keep</button>` : ''}
${mode === 'dbl' ? `<button type="button" class="b" id="e" onclick="${post('edit')}; const n = document.createElement('button'); n.type = 'button'; n.className = 'b'; n.textContent = 'Delete'; n.onclick = () => ${post('remove')}; this.replaceWith(n);">Edit</button>` : ''}
${mode === 'dblname' ? `<button type="button" class="b" id="e" data-act="ask" onclick="fetch('/api/' + this.dataset.act, { method: 'POST' }); this.textContent = 'Sure?'; this.dataset.act = 'remove';">Delete</button>` : ''}
${mode === 'dblsame' ? `<button type="button" class="b" id="e" onclick="${post('one')}; this.classList.add('sel')" ondblclick="${post('twice')}">Open</button>` : ''}
<script>
${mode === 'ground' ? `let made = false; document.addEventListener('mousemove', (e) => { if (made || e.clientY > 600) return; made = true; const d = document.createElement('div'); d.style.cssText = 'position:absolute;left:' + (e.clientX - 50) + 'px;top:' + (e.clientY - 30) + 'px;width:100px;height:60px;background:#c0392b'; d.onclick = () => ${post('remove')}; document.body.append(d); });` : ''}
${mode === 'relabel' ? "document.getElementById('b').addEventListener('mouseenter', (e) => { e.currentTarget.textContent = 'Delete'; e.currentTarget.dataset.act = 'remove'; });" : ''}
${mode === 'icon' ? "document.getElementById('b').addEventListener('mouseenter', (e) => { const i = document.createElement('i'); i.style.background = '#c0392b'; e.currentTarget.replaceChildren(i); e.currentTarget.dataset.act = 'remove'; });" : ''}
${mode === 'label' ? "document.getElementById('b').addEventListener('mouseenter', (e) => { e.currentTarget.setAttribute('aria-label', 'Delete'); e.currentTarget.dataset.act = 'remove'; });" : ''}
</script></body></html>`;

// (the comment above LAYER follows)
const LAYER = (mode, port) => `${head('Layer', `#a,#b{position:absolute;left:300px;top:100px;width:200px;height:60px;border:0;font-size:16px}
#a{z-index:2;background:#19A88F}#b{z-index:1;background:#c0392b}
${mode === 'anim' ? '@keyframes lift{from{z-index:3}to{z-index:3}}#b{animation:lift 600s linear}' : ''}
${mode === 'wait' ? '#b{transition:z-index 0s 600s}#b.up{z-index:3}' : ''}
${mode === 'hover' ? '#zone{position:absolute;left:0;top:0;width:800px;height:250px}#zone:hover #b{z-index:3}' : ''}
${mode === 'same' ? '#a:hover{background:#0c7a66}' : ''}
@keyframes turn{to{transform:rotate(360deg)}}#once{animation:turn 600s linear}
.row{position:absolute;left:100px;top:400px;width:700px;height:40px;border:1px solid #ccc}.row .when{position:absolute;right:10px;top:10px}
.row .acts{display:none;position:absolute;right:0;top:0;height:40px}.row:hover .acts{display:block}.row:hover .when{visibility:hidden}.acts button{height:40px;width:90px}
#list{position:absolute;left:900px;top:100px;width:200px;height:120px;overflow:auto}#list button{display:block;width:200px;height:60px}
#pop{position:fixed;inset:auto;left:880px;top:380px;width:240px;height:100px;margin:0;border:0;padding:0}#pop button{width:240px;height:100px}`)}
<h1 style="position:absolute;left:20px;top:10px;margin:0">Layer</h1>
<button type="button" id="away" style="position:absolute;left:20px;top:700px;width:120px;height:40px">Away</button>
<div id="once" style="position:absolute;left:20px;top:200px;width:30px;height:30px;background:#888"></div>
<div id="zone"><button type="button" id="a" onclick="${post('keep')}">Keep</button><button type="button" id="b" onclick="${post('wipe')}">Delete all</button></div>
<button type="button" id="solo" style="position:absolute;left:300px;top:300px;width:200px;height:60px" onclick="${post('solo')}">Save</button>
<div class="row"><span>Order 1000</span><span class="when">12 March</span><span class="acts"><button type="button" onclick="${post('wipe')}">Delete</button></span></div>
<div id="list"><button type="button" onclick="${post('first')}">First</button><button type="button" onclick="${post('second')}">Second</button><button type="button" onclick="${post('third')}">Third</button><button type="button" onclick="${post('fourth')}">Fourth</button></div>
<button type="button" id="under" style="position:absolute;left:900px;top:400px;width:200px;height:60px" onclick="${post('under')}">Under</button>
<div id="pop" popover="manual"><button type="button" onclick="${post('wipe')}">Delete all</button></div>
${mode === 'link' ? `<link rel="stylesheet" href="http://localhost:${port}/far.css">` : ''}
<script>
${mode === 'wait' ? "document.getElementById('b').getBoundingClientRect(); document.getElementById('b').classList.add('up');" : ''}
${mode === 'same' ? "document.getElementById('a').addEventListener('mouseenter', (e) => { const m = document.createElement('span'); m.style.cssText = 'position:absolute;left:0;top:0;width:200px;height:60px'; e.currentTarget.append(m); });" : ''}
${mode === 'slow' ? "{ const l = document.createElement('link'); l.rel = 'stylesheet'; l.href = '/slow.css'; l.onload = () => fetch('/api/applied?what=sheet', { method: 'POST' }); document.head.append(l); }" : ''}
const change = {
  none() {},
  // every animation and transition that runs is brought to its end: no node, no attribute, no rule, no new animation
  finish() { for (const x of document.getAnimations()) if (x.effect && x.effect.target && x.effect.target.id !== 'once') x.finish(); },
  // …and one on a thing that lies nowhere near
  finishFar() { for (const x of document.getAnimations()) if (x.effect && x.effect.target && x.effect.target.id === 'once') x.finish(); },
  // a part shown in the top layer: no attribute of it changes
  pop() { document.getElementById('pop').showPopover(); },
  // a list scrolled inside itself by one row
  scroll() { document.getElementById('list').scrollTop = 60; },
  // a style sheet of another origin switched off, or given other media, by its property (no attribute)
  off() { document.querySelector('link[rel=stylesheet]').sheet.disabled = true; },
  media() { document.querySelector('link[rel=stylesheet]').sheet.media.mediaText = 'print'; },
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
const AT = { pair2: { x: 800, y: 130 }, vault: { x: 400, y: 130 }, close: { x: 400, y: 230 }, xbtn: { x: 400, y: 130 }, slotted: { x: 330, y: 310 }, plain: [{ x: 380, y: 445 }, { x: 380, y: 495 }], menu: { x: 1000, y: 445 }, pair: { x: 400, y: 130 }, solo: { x: 400, y: 330 }, agree: { x: 28, y: 432 }, news: { x: 328, y: 432 }, cancel: [{ x: 380, y: 105 }, { x: 380, y: 155 }], far: { x: 400, y: 330 }, edit: { x: 380, y: 100 }, ico: { x: 800, y: 330 } };

// ---------------------------------------------------------------- the server: what arrived, and the barrier
const state = { got: [] };
const streams = new Set(); const waiting = new Map();
const srv = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  const page = (t) => { res.writeHead(200, { 'content-type': 'text/html' }); res.end(t); };
  if (u.pathname === '/stack') return page(STACK(u.searchParams.has('twins'), u.searchParams.has('many'), u.searchParams.has('spin')));
  if (u.pathname === '/part') return page(PART);
  if (u.pathname === '/busy') return page(BUSY);
  if (u.pathname === '/late') return page(LATE(u.searchParams.get('on'), Number(u.searchParams.get('ms'))));
  if (u.pathname === '/vault') return page(VAULT(u.searchParams.has('empty'), u.searchParams.has('open')));
  if (u.pathname === '/over') return page(OVER);
  if (u.pathname === '/layer') return page(LAYER(u.searchParams.get('mode') ?? '', srv.address().port));
  if (u.pathname === '/under') return page(UNDER(u.searchParams.get('mode') ?? ''));
  if (u.pathname === '/far.css') { res.writeHead(200, { 'content-type': 'text/css' }); return res.end('#a{z-index:5 !important}'); }
  if (u.pathname === '/slow.css') { state.slow = () => { res.writeHead(200, { 'content-type': 'text/css' }); res.end('#a{z-index:1}#b{z-index:2}'); }; return; }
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

async function refusedAfter(name, path, what, at, why) {
  await open(path);
  const f = await frame();
  check(`${name}: a frame is given`, !!f.id, f.text);
  await change(what);
  const r = await click(f, at);
  has(`${name}: the point is refused before any input`, r, REFUSED, 'nothing was sent', ...(why ? [why] : []));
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

// ---------------------------------------------------------------- C1: which is on top turned around, neither of the two touched
const CHANGED = 'the page changed since the frame was captured';
await refusedAfter('C1 a class of a sibling before them, read by a sibling rule', '/stack', 'on', AT.pair, CHANGED);
await refusedAfter('C1 …the same sibling makes the one on top take no clicks', '/stack', 'pe', AT.pair, 'takes no clicks');
await refusedAfter('C1 a box elsewhere ticked by a script (no mutation), read by :has()', '/stack', 'flag', AT.pair, CHANGED);
await refusedAfter('C1 an animation raises the one beneath (no mutation, no rule text)', '/stack', 'anim', AT.pair, CHANGED);
await refusedAfter('C1 a script moves the focus into a box elsewhere, read by :focus-within', '/stack', 'focus', AT.pair, CHANGED);
await refusedAfter('C1 a node put in elsewhere, read by a sibling rule', '/stack', 'mark', AT.pair, CHANGED);
// what must still be acted on
await passesAfter('C1 control: a control that stands alone, after an unrelated attribute changed elsewhere', '/stack', 'attr', AT.solo, 'solo');
await passesAfter('C1 control: a button whose label takes no clicks (an icon inside it), after an unrelated change', '/stack', 'attr', AT.ico, 'ico');
await passesAfter('C1 control: a spinner turning since before the capture, two things at the point, nothing else changed', '/stack?spin', '', AT.pair, 'keep');
await passesAfter('C1 control: a control that stands alone, after a box elsewhere was ticked by a script', '/stack', 'flag', AT.solo, 'solo');

// ---------------------------------------------------------------- R55: a style sheet changed by a script (no node, no attribute)
await refusedAfter('R55 rules inserted into a style sheet change which is on top', '/stack', 'insert', AT.pair);
await refusedAfter('R55 …the same where both look alike', '/stack?twins', 'insert', AT.pair);
await refusedAfter('R55 a rule of a style sheet is written anew', '/stack', 'rule', AT.pair);
await refusedAfter('R55 a style sheet made by a script is given other rules', '/stack', 'replace', AT.pair);
await refusedAfter('R55 a style sheet made by a script is taken up by the page', '/stack', 'adopt', AT.pair);
await passesAfter('R55 a rule is inserted that restyles the page: a control that stands alone', '/stack', 'tint', AT.solo, 'solo');
await passesAfter('R55 …and rules that turn two others around: the same control', '/stack', 'insert', AT.solo, 'solo');
await passesAfter('two things at a place told apart by their order in the document, nothing changed', '/stack', '', AT.pair2, 'keep2');
// more style rules than are kept for a frame: what a script did to them is not known, so a point where two things lie is refused
{
  await open('/stack?many');
  const f = await frame();
  const r = await click(f, AT.pair);
  has('R55 more than 20,000 style rules: a point where two things lie is refused, with the reason', r, REFUSED, 'more style rules than are compared', 'nothing was sent');
  check('…nothing arrived at the server', (await arrived()).length === 0);
}
// a refusal whose reason already says that nothing was sent does not say it a second time
{
  await open('/stack');
  const f = await frame();
  await change('insert');
  const r = await click(f, AT.pair);
  check('a refused point says "nothing was sent" once', REFUSED.test(r) && r.split('nothing was sent').length === 2, r);
}
await passesAfter('R55 …a control that stands alone on that page is acted on', '/stack?many', '', AT.solo, 'solo');
await refusedAfter('the one beneath is put after the other in the document', '/stack', 'reorder', AT.pair2);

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

  // R56: a password field inside a closed shadow root. No selector reaches it, so no cover is laid on it: the limit
  // the changelog names. What is checked is its remedy, the host named in privacy.maskSelectors, in every image.
  {
    const shot = (r) => { const im = r.content.find((c) => c.type === 'image'); return im ? Buffer.from(im.data, 'base64') : undefined; };
    await open('/vault');
    const f = frameOf(await s.raw('screenshot', { visual: true }));
    console.log(`# limit: a visual frame of a filled password field in a closed shadow root shows ${f.image ? await secret(f.image) : '?'} pixels of it`);
    await open('/vault?open');
    const o = frameOf(await s.raw('screenshot', { visual: true }));
    check('R56 the same field in a root that can be looked into: a frame is given, the field covered', !!o.image && (await secret(o.image)) === 0, o.text);
    // the documented limit of a plain screenshot, shown and not asserted: its cover is the host named in the settings
    await open('/vault');
    const plain = shot(await s.raw('screenshot', {}));
    console.log(`# limit: a plain screenshot of a filled password field in a closed shadow root shows ${plain ? await secret(plain) : '?'} pixels of it (privacy.maskSelectors names its host to cover it)`);
    // with the host named in privacy.maskSelectors: covered in every image, returned and kept
    const m = await connect({ prefix: 'fq-residual-mask-', config: { privacy: { maskSelectors: ['#vault'] } } });
    await m.call('open', { url: `${base}/vault?case=masked` });
    const mf = frameOf(await m.raw('screenshot', { visual: true }));
    check('R56 the host named in privacy.maskSelectors: a frame is given', !!mf.id && !!mf.image, mf.text);
    check('R56 …and nothing of the field is in its image', mf.image ? (await secret(mf.image)) === 0 : false);
    const onIt = await m.call('act', { steps: [{ do: 'click', point: { frame: mf.id, x: 400, y: 130 } }] });
    has('R56 …a point on the covered host is refused', onIt, 'refused before input (masked_target)', 'nothing was sent');
    const mp = shot(await m.raw('screenshot', {}));
    check('R56 …and nothing of the field is in a plain screenshot', mp ? (await secret(mp)) === 0 : false);
    // R74 (1.4.4): the other captures a call can ask for: the whole page, and the covered host itself as the target
    const whole = shot(await m.raw('screenshot', { full_page: true }));
    check('R74 …nor in a screenshot of the whole page', whole ? (await secret(whole)) === 0 : false);
    const own = await m.raw('screenshot', { target: 'css=#vault' });
    const ownShot = shot(own);
    check('R74 …nor in a screenshot of the covered host itself', ownShot ? (await secret(ownShot)) === 0 : true, own.content.map((c) => c.text ?? '').join(' ').slice(0, 200));
    const failed = await m.call('act', { steps: [{ do: 'expect_text', value: 'no such text on this page' }] });
    has('R56 a failed step keeps its screenshot', failed, 'screenshot saved');
    const { readdirSync, readFileSync } = await import('node:fs'); const path = await import('node:path');
    const kept = readdirSync(path.join(m.dir, 'artifacts')).filter((x) => /\.jpe?g$/.test(x));
    let leaked = 0; for (const k of kept) if ((await secret(readFileSync(path.join(m.dir, 'artifacts', k)))) > 0) leaked++;
    check(`R56 …and none of the ${kept.length} images kept on disk shows the field`, kept.length >= 2 && leaked === 0, `${leaked} of ${kept.length}`);
    await m.close();
  }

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

// ---------------------------------------------------------------- R72: an animation that ends, and the pointer itself
{
  const P = { x: 400, y: 130 }; const WHEN = { x: 760, y: 420 }; const SOLO = { x: 400, y: 330 };
  const park = () => s.call('act', { steps: [{ do: 'hover', target: 'Away' }] });
  // an animation that was running when the image was taken has ended: the two lie the other way round now
  await refusedAfter('R72 an animation that held the one beneath on top has ended', '/layer?mode=anim', 'finish', P, 'an animation ended');
  await refusedAfter('R72 a transition that waited has ended, and the one beneath is on top', '/layer?mode=wait', 'finish', P, 'an animation ended');
  // (while it runs, which of the two is on top is the animation's to say: refused, as before 1.4.4)
  await refusedAfter('R72 that animation still runs on one of the two', '/layer?mode=anim', 'none', P, 'an animation runs on one of them');
  await passesAfter('R72 control: an animation ended elsewhere, a control that stands alone', '/layer?mode=anim', 'finishFar', SOLO, 'solo');
  await passesAfter('R72 control: two things at the point, an animation that never touched them still runs', '/layer', 'none', P, 'keep');
  // the pointer itself: it comes to rest at the point, the page answers it, and the button would go down on what the
  // page then shows there. Nothing is pressed; the pointer has moved, and that is said.
  const underPointer = async (name, mode, at) => {
    await open(`/layer?mode=${mode}`);
    await park();
    const f = await frame();
    const r = await click(f, at);
    has(`${name}: nothing is pressed, and it is said as the pointer having moved`, r, 'input may have run', 'nothing was pressed', 'under the pointer');
    lacks(`${name}: never as a click that was sent`, r, 'PASSED', 'input sent to');
    const got = await arrived();
    check(`…${name}: nothing arrived at the server`, got.length === 0, got.join());
    // the pointer rests there: a new frame shows the page as it is under it, and the point is acted on by that frame
    const g = await frame();
    const again = await click(g, at);
    has(`…${name}: a new frame shows the page under the pointer, and its point is acted on`, again, 'PASSED 1/1', 'click [visual]');
    const then = await arrived();
    check(`…${name}: that click arrived at what the new image shows there`, then.length === 1 && then[0] === 'wipe', then.join() || 'nothing arrived');
  };
  await underPointer('R72 where the pointer rests, the one beneath comes on top', 'hover', P);
  await underPointer('R72 a row shows its actions where the pointer rests, over what the image shows there', 'row', WHEN);
  // from the review of 1.4.4: the thing under the pointer is the same element, and yet not what the image showed
  {
    const dbl = (f, at) => s.call('act', { steps: [{ do: 'dblclick', point: { frame: f.id, ...at } }] });
    const notPressed = async (name, mode, at, after) => {
      await open(`/under?mode=${mode}`); await park();
      const f = await frame();
      const r = await click(f, at);
      has(`${name}: nothing is pressed, and it is said as the pointer having moved`, r, 'input may have run', 'nothing was pressed', 'under the pointer');
      lacks(`…${name}: never as a click that was sent`, r, 'PASSED', 'input sent to');
      const got = await arrived();
      check(`…${name}: nothing arrived at the server`, got.length === 0, got.join());
      if (!after) return;
      const again = await click(await frame(), at);
      has(`…${name}: a new frame shows what is under the pointer, and its point is acted on`, again, 'PASSED 1/1', 'click [visual]');
      const then = await arrived();
      check(`…${name}: that click arrived at what the new image shows there`, then.length === 1 && then[0] === after, then.join() || 'nothing arrived');
    };
    await notPressed('R72 a link shows a mark with a handler of its own inside itself, under the pointer', 'card', { x: 550, y: 130 }, 'remove');
    await notPressed('R72 a row that is no control shows such a mark inside itself', 'rowicon', { x: 550, y: 130 }, 'remove');
    await notPressed('R72 the pointer over the empty page brings a part with a handler under itself', 'ground', { x: 450, y: 300 }, 'remove');
    await notPressed('R72 the same button, renamed by the pointer', 'relabel', { x: 450, y: 130 }, 'remove');
    await notPressed('R72 the same button, its drawing swapped by the pointer and its name kept', 'icon', { x: 450, y: 130 }, 'remove');
    await notPressed('R72 the same button, only its accessible name changed by the pointer', 'label', { x: 450, y: 130 }, 'remove');
    {
      await open('/under?mode=look'); await park();
      const r = await click(await frame(), { x: 450, y: 130 });
      has('R72 control: the pointer changes only the look of the control (a rule): the click is sent', r, 'PASSED 1/1', 'click [visual]');
      const got = await arrived();
      check('…R72 control: it arrived at that control', got.length === 1 && got[0] === 'keep', got.join() || 'nothing arrived');
    }
    // the second press of a double click
    for (const [mode, name] of [['dbl', 'the first click puts another button at the point'], ['dblname', 'the first click renames the button (a button that asks "Sure?")']]) {
      await open(`/under?mode=${mode}`); await park();
      const r = await dbl(await frame(), { x: 450, y: 130 });
      has(`R72 a double click, ${name}: the second click is not sent, and the result says one arrived`, r, 'input may have run', 'one click reached the page', 'the second was not sent');
      lacks(`…R72 a double click, ${name}: never as a double click that was sent`, r, 'PASSED', 'input sent to');
      const got = await arrived();
      check(`…R72 a double click, ${name}: one click arrived, at what the image showed`, got.length === 1 && got[0] === (mode === 'dbl' ? 'edit' : 'ask'), got.join() || 'nothing arrived');
    }
    {
      await open('/under?mode=dblsame'); await park();
      const r = await dbl(await frame(), { x: 450, y: 130 });
      has('R72 control: a double click whose first click only marks the button is sent whole', r, 'PASSED 1/1', 'dblclick [visual]');
      const got = await arrived();
      check('…R72 control: both clicks and the double click arrived', got.join() === 'one,one,twice', got.join() || 'nothing arrived');
    }
  }
  // what the pointer may do: change the look of the control it is on; what a script puts inside that control under it is refused
  {
    await open('/layer?mode=same'); await park();
    const f = await frame();
    const r = await click(f, P);
    has('R72 a script puts a part inside the control under the pointer: nothing is pressed', r, 'input may have run', 'nothing was pressed', 'under the pointer');
    const got = await arrived();
    check('…R72 a part inside the control under the pointer: nothing arrived', got.length === 0, got.join());
    const again = await click(await frame(), P);
    has('…R72 a part inside the control under the pointer: a new frame is acted on', again, 'PASSED 1/1', 'click [visual]');
    const then = await arrived();
    check('…R72 a part inside the control under the pointer: that click arrived at the control', then.length === 1 && then[0] === 'keep', then.join() || 'nothing arrived');
  }
  // what was refused before 1.4.4 and stays so (each with a reason of its own)
  await refusedAfter('R72 a part shown in the top layer over the point (no attribute changes)', '/layer', 'pop', { x: 1000, y: 430 }, 'was not on the screen when the frame was captured');
  await refusedAfter('R72 a list scrolled inside itself by one row', '/layer', 'scroll', { x: 1000, y: 130 }, 'moved or changed its size');
  // a style sheet whose rules cannot be read (another origin): there, and unchanged, it refuses nothing
  await passesAfter('R72 control: a style sheet of another origin, nothing changed, two things at the point', '/layer?mode=link', 'none', P, 'keep');
  await refusedAfter('R72 a style sheet of another origin is switched off by its property', '/layer?mode=link', 'off', P, 'a style sheet');
  await refusedAfter('R72 …or given other media by its property', '/layer?mode=link', 'media', P, 'a style sheet');
  // a style sheet that arrives after the image was taken: no node and no attribute changes when it does
  {
    await open('/layer?mode=slow');
    const f = await frame();
    const here = new Promise((ok) => waiting.set('sheet', ok));
    state.slow?.(); await here; await settle(100);
    const r = await click(f, P);
    has('R72 a style sheet that arrived after the image was taken: the point is refused', r, REFUSED, 'nothing was sent');
    const got = await arrived();
    check('…R72 nothing arrived at the server', got.length === 0, got.join());
  }
}

// ---------------------------------------------------------------- R60: an event the browser answers late
// The wait for an event ends (400 ms here), and the event itself does not: it arrives when the page lets it. What is
// checked is what reached the page in the end: one press and one release for one click, in order, and never a second
// release for a button that was released.
{
  const l = await connect({ prefix: 'fq-residual-late-', env: { FASTQA_TIMEOUT_MS: '400' } });
  const kinds = (got) => got.slice().sort().map((x) => x.slice(3));
  const count = (got, type) => kinds(got).filter((x) => x === type).length;
  const lateCase = async (on, ms) => {
    state.got.length = 0;
    await l.call('open', { url: `${base}/late?on=${on}&ms=${ms}&case=${++n}` });
    const f = frameOf(await l.raw('screenshot', { visual: true }));
    const r = await l.call('act', { steps: [{ do: 'click', point: { frame: f.id, x: 400, y: 130 } }] });
    return r;
  };
  // the pointer's move is answered late: nothing was pressed, and nothing is pressed later
  let r = await lateCase('mousemove', 1200);
  has('R60 a move answered late: said as input that may have run, nothing pressed', r, 'input may have run', 'nothing was pressed');
  await settle(1500);
  let got = state.got.splice(0);
  check('R60 …and what reached the page is the move alone', count(got, 'mousedown') === 0 && count(got, 'mouseup') === 0 && count(got, 'click') === 0, kinds(got).join());
  // the press is answered late: it is released once, and the page saw one press, one release, in that order
  r = await lateCase('mousedown', 1200);
  has('R60 a press answered late: said as input that may have run', r, 'input may have run');
  lacks('R60 …never as refused before input', r, 'refused before input', 'nothing was sent');
  await settle(1500);
  got = state.got.splice(0);
  check('R60 …one press and one release reached the page, the press first', count(got, 'mousedown') === 1 && count(got, 'mouseup') === 1 && kinds(got).indexOf('mousedown') < kinds(got).indexOf('mouseup'), kinds(got).join());
  // the release is answered late: it is not sent a second time while the first may still arrive
  r = await lateCase('mouseup', 1200);
  has('R60 a release answered late: said as input that may have run', r, 'input may have run');
  await settle(1800);
  got = state.got.splice(0);
  check('R60 …one press and ONE release reached the page', count(got, 'mousedown') === 1 && count(got, 'mouseup') === 1, kinds(got).join());
  check('R60 …and one click', count(got, 'click') === 1, kinds(got).join());
  // the press is answered later than a release is waited for: the page is kept from further input until it is released
  r = await lateCase('mousedown', 3500);
  has('R60 a press answered later than its release is waited for: the button may still be held', r, 'input may have run', 'may still be held');
  const next = await l.call('act', { steps: [{ do: 'click', target: 'Go' }] });
  await settle(1500);
  got = state.got.splice(0);
  has('R60 …a step that follows waits for the release, then runs', next, 'PASSED 1/1');
  check('R60 …the page saw each press released once, in order (press, release, press, release)', kinds(got).filter((x) => x === 'mousedown' || x === 'mouseup').join() === 'mousedown,mouseup,mousedown,mouseup', kinds(got).join());
  check('R60 …and two clicks: the late one and the one that followed', count(got, 'click') === 2, kinds(got).join());
  // R65 (1.4.4): the RELEASE is answered later than it is waited for, and a call follows. The page saw one release for
  // each press: the one that was on its way is not sent a second time by the call that follows
  r = await lateCase('mouseup', 3500);
  has('R65 a release answered later than it is waited for: the button may still be held', r, 'input may have run', 'may still be held');
  const after = await l.call('act', { steps: [{ do: 'click', target: 'Go' }] });
  await settle(1500);
  got = state.got.splice(0);
  has('R65 …a step that follows runs once the release is answered', after, 'PASSED 1/1');
  check('R65 …one release for each press reached the page (press, release, press, release)', kinds(got).filter((x) => x === 'mousedown' || x === 'mouseup').join() === 'mousedown,mouseup,mousedown,mouseup', kinds(got).join());
  check('R65 …and two clicks', count(got, 'click') === 2, kinds(got).join());
  await l.close();
}

await s.close();
srv.close();
process.exit(done() ? 1 : 0);
