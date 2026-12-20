// Controls as sites build them, and what a result says about them: a list drawn in the page's own style (its native
// select transparent over the label), a container with a button role around a search field, a combobox wrapper around
// its field, a checkbox the page replaces when it changes, a list with no option of that name, typing into the field
// that has focus, what a passing pattern matched, a long page in an automatic listing, a seek under a root that is not
// there, an image that gets its source later, a block of lines that went away. End to end over MCP.
import http from 'node:http';
import { writeFileSync } from 'node:fs';
import { exec } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';
import { connect, suite } from './lib.mjs';

const { has, lacks, check, done } = suite('site-patterns');

const html = (title, body, script = '', style = '') => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title><style>body{margin:0;padding:20px}${style}</style></head><body>${body}<p role="status" id="st"></p><script>const st = document.getElementById('st'); const say = (t) => { st.textContent = t; };${script}</script></body></html>`;
const PIXEL = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';

const pages = {
  // a sort list in the page's own style: the native select is transparent and lies over its label. The same form for a
  // checkbox; and what no person can use: a transparent text field (a trap for robots), a transparent list that takes
  // no pointer, and one of a single pixel
  '/styled': () => html('Styled', `<div class="sel"><span class="lbl">Popularity</span><select class="native" onchange="say('sorted ' + this.value); this.previousElementSibling.textContent = this.value"><option>Popularity</option><option>Price: low to high</option><option>Price: high to low</option><option>Best rated first</option></select></div>
<ul><li><span class="f"><input type="checkbox" id="green" onchange="say('green ' + this.checked)"><label for="green">green (12)</label></span></li></ul>
<p><input type="text" name="website" class="trap" tabindex="-1" autocomplete="off"></p>
<div class="sel"><span>Decoy</span><select class="native off"><option>One</option><option>Two</option></select></div>
<select class="dot"><option>Tiny</option></select>`, '',
  '.sel{position:relative;display:inline-block;padding:10px 40px;border:1px solid #999}.native{position:absolute;inset:0;width:100%;height:100%;opacity:0;cursor:pointer}.off{pointer-events:none}' +
  '.f{position:relative;display:inline-block;padding:6px 12px}.f input{position:absolute;inset:0;width:100%;height:100%;margin:0;opacity:0}.trap{opacity:0}.dot{position:absolute;opacity:0;width:1px;height:1px}'),
  // a search dialog whose whole container has a button role (a click on the backdrop closes it): its field, its reset
  // button and its results are inside that "button"
  '/modal': () => html('Modal', `<p><button type="button" id="open" onclick="document.getElementById('m').hidden = false; setTimeout(() => document.getElementById('q').focus(), 700)">Open search</button> <button type="button" id="other">Other</button></p>
<div id="m" class="box" role="button" tabindex="0" aria-expanded="true" aria-haspopup="listbox" aria-labelledby="lbl" hidden onclick="if (event.target === this) this.hidden = true">
<div class="inner"><form onsubmit="return false"><label id="lbl" for="q">Search</label> <input id="q" type="search" placeholder="Search docs" oninput="find(this.value)"> <button type="reset">Clear</button></form><ul id="res" role="listbox"></ul></div></div>`,
  `function find(v) { document.getElementById('res').innerHTML = v ? '<li role="option"><a href="#ref">' + v + ' reference</a></li><li><p>Guide to ' + v + '</p></li>' : ''; }`,
  '.box{position:fixed;inset:0;background:rgba(0,0,0,.4)}.box[hidden]{display:none}.inner{margin:60px auto;width:400px;background:#fff;padding:20px}'),
  // a combobox as a wrapper with the role around the real field, and a wrapper around two fields
  '/combo': () => html('Combo', `<div role="combobox" aria-expanded="false" aria-haspopup="listbox" id="cb"><input type="text" aria-autocomplete="list" oninput="say('typed ' + this.value)"></div>
<div role="button" tabindex="0" id="two"><input aria-label="From"> <input aria-label="To"></div>
<div role="combobox" tabindex="0" id="none" aria-label="Country">Choose a country</div>`),
  // a filter list that is drawn again when a box changes: the box that was clicked is no longer in the document, and
  // the one in its place has another count in its name. And a box that refuses the click.
  // A box drawn again unchecked by its own click (a counter says how often it was clicked), and a box drawn again under
  // a label that lies over it
  '/facets': () => html('Facets', '<div id="f"></div><p id="n"></p><p><label><input type="checkbox" onclick="event.preventDefault()"> stubborn</label></p><p><span id="g"></span> <span id="hits">hits 0</span></p><div id="h"></div>',
  `const on = { texts: false, audio: false }; const count = { texts: [2445, 2438], audio: [4634, 12] };
function draw() {
  document.getElementById('f').innerHTML = Object.keys(on).map((k) => '<label><input type="checkbox" ' + (on[k] ? 'checked' : '') + ' onchange="flip(\\'' + k + '\\')"> ' + k + ' ' + count[k][on.texts ? 1 : 0] + '</label>').join(' ');
  document.getElementById('n').textContent = (on.texts ? '2,438' : '12,274') + ' Results';
}
function flip(k) { on[k] = !on[k]; history.replaceState(null, '', on.texts ? '?and=texts' : location.pathname); draw(); }
draw();
let hits = 0;
function drawG() { document.getElementById('g').innerHTML = '<label><input type="checkbox" onclick="hits++; document.getElementById(\\'hits\\').textContent = \\'hits \\' + hits; drawG()"> sticky</label>'; }
drawG();
let on2 = false;
function drawH() { document.getElementById('h').innerHTML = '<span style="position:relative;display:inline-block;padding:4px 30px"><input type="checkbox" id="x2" ' + (on2 ? 'checked' : '') + ' onchange="on2 = !on2; drawH()"><label for="x2" style="position:absolute;inset:0">Item ' + (on2 ? 1 : 0) + '</label></span>'; }
drawH();`),
  // a filter box whose change loads the page again with the filter in its address: the new page shows it checked; and
  // one whose click is refused and loads a page that shows it unchecked
  '/nav-box': (u) => html('Nav box', `<p><label><input type="checkbox" ${u.searchParams.has('f') ? 'checked' : ''} onchange="location.replace('/nav-box?f=1')"> In stock only</label></p>
<p><label><input type="checkbox" onclick="event.preventDefault(); location.replace('/nav-box?again')"> On sale only</label></p>`),
  // lists: one with its options, and one whose options come after a request
  '/options': () => html('Options', `<p><label>Sort <select onchange="say('sorted ' + this.value)"><option value="pop">Popularity</option><option value="asc">Price: low to high</option><option value="desc">Price: high to low</option></select></label></p>
<p><button type="button" onclick="setTimeout(cities, 900)">Load cities</button> <label>City <select id="city" onchange="say('city ' + this.value)"><option value="">Choose…</option></select></label></p>
<p id="count">12,274 Results</p><div id="cart"><p>Total: 3 items in the basket of <b>Ann</b></p></div>
<p>${'A long line of words that goes on and on before it comes to the point. '.repeat(3)}Order 4711 confirmed today.</p>
<p><label>Address <select onchange="say('address ' + this.value)"><option value="a1">Home</option><option value="a17">Delivery to the office building at 1234 Long Street Name, Floor 4, Springfield 62704, United States</option></select></label></p>
<p><label>Category <select onchange="say('category ' + this.value)"><option value="1">Top</option><option value="7">&nbsp;&nbsp;&nbsp;Child</option></select></label></p>
<p><button type="button" onclick="colour()">Colour two</button></p><fieldset id="fs"><label>Size <select id="size" onchange="say('size ' + this.value)"><option value="">Choose…</option><option>S</option><option>M</option><option>L</option><option>XL</option></select></label></fieldset>
<p><button type="button" onclick="setTimeout(towns, 800)">Region two</button> <label>Town <select id="town" disabled onchange="say('town ' + this.value)"><option value="">Choose…</option><option>Leeds</option><option>York</option></select></label></p>`,
  `function cities() { const c = document.getElementById('city'); for (const n of ['Leeds', 'York']) c.add(new Option(n, n)); }
function colour() { const f = document.getElementById('fs'); f.disabled = true; setTimeout(() => { document.getElementById('size').innerHTML = '<option value="">Choose…</option><option>M</option><option>L</option><option>XL</option>'; f.disabled = false; }, 1800); }
function towns() { const t = document.getElementById('town'); t.innerHTML = '<option value="">Choose…</option><option>Austin</option><option>Boston</option>'; t.disabled = false; }`),
  // long pages: 130 rows and 90 rows, a button each; a row far down answers a click with a new button beside it
  '/long': () => html('Long', `<h1>Items</h1>${Array.from({ length: 130 }, (_, i) => `<p class="row"><button type="button" onclick="pick(this, ${i + 1})">Item ${i + 1}</button></p>`).join('')}`,
  `function pick(b, n) { say('picked ' + n); if (!b.nextElementSibling) b.insertAdjacentHTML('afterend', ' <button type="button">Undo ' + n + '</button>'); }`, '.row{margin:0;height:30px}'),
  '/short': () => html('Short', `<h1>Items</h1>${Array.from({ length: 90 }, (_, i) => `<p class="row"><button type="button">Item ${i + 1}</button></p>`).join('')}`, '', '.row{margin:0;height:30px}'),
  // a screen that alone holds more lines than the automatic listing gives: 160 small cells on the screen, 30 rows far
  // below it; and the same with a dialog at the end of the document that lies over the screen
  '/dense': () => html('Dense', `<h1>Board</h1><p>${Array.from({ length: 160 }, (_, i) => `<button type="button" class="cell">C${i + 1}</button>`).join('')}</p>
<div style="height:1500px"></div><h2>Archive</h2>${Array.from({ length: 30 }, (_, i) => `<p><button type="button">Below ${i + 1}</button></p>`).join('')}`, '', '.cell{width:56px;height:22px;padding:0;margin:1px}'),
  '/dense-dialog': () => html('Dense dialog', `<h1>Board</h1><p>${Array.from({ length: 160 }, (_, i) => `<button type="button" class="cell">C${i + 1}</button>`).join('')}</p>
<div style="height:1500px"></div><p><button type="button">Below 1</button></p>
<div role="dialog" aria-label="Your choices" style="position:fixed;left:200px;top:120px;width:400px;background:#fff;border:1px solid #000;padding:12px"><p>We ask before we store anything.</p><button type="button">Refuse all</button> <button type="button">Choose</button></div>`, '', '.cell{width:56px;height:22px;padding:0;margin:1px}'),
  // images with an empty src: one on the screen, one far down that stays empty, and one far down that a script gives
  // its source when it comes into view
  '/lazy': () => html('Lazy', `<p><img src="" alt="Near logo" style="display:block;width:100px;height:50px"></p><div style="height:2000px"></div>
<p><img src="" alt="Far banner" style="display:block;width:200px;height:100px"></p><p><img src="" alt="Late photo" id="late" style="display:block;width:200px;height:100px"></p><p><button type="button" onclick="say('at the end')">End</button></p>`,
  `new IntersectionObserver((es, o) => { for (const e of es) if (e.isIntersecting) { e.target.src = '${PIXEL}'; o.disconnect(); } }).observe(document.getElementById('late'));`),
  // hundreds of hidden images with an empty src (a second picture per card, shown on hover), and a button that puts an
  // image with an empty src on the screen
  '/many-empty': () => html('Many empty', `<p><button type="button" onclick="qv()">Quick view</button></p><div id="qv"></div>${Array.from({ length: 210 }, () => '<img src="" class="alt" style="display:none">').join('')}`,
  `function qv() { document.getElementById('qv').innerHTML = '<img src="" alt="Desk lamp" style="display:block;width:120px;height:80px">'; say('quick view'); }`),
  // what a page keeps outside its own edges, where no scrolling shows it: a closed menu moved above the top (its box
  // has a control's role, its entries are hidden), a closed drawer moved left of the left edge (its links are not
  // hidden), a skip link above the top. And what only looks so: a native checkbox parked far left that its label
  // works, and the first slide of a strip that was scrolled on
  '/offpage': () => html('Off page', `<a class="skip" href="#main">Skip to content</a>
<p><button type="button" onclick="document.getElementById('menu').classList.toggle('open'); say('menu toggled')">Sections</button>
<button type="button" onclick="document.getElementById('drawer').classList.toggle('open'); say('drawer toggled')">My account</button></p>
<div id="menu" class="menu" role="button" tabindex="-1"><div class="in"><a href="/business">Business</a> <a href="/science">Science</a></div></div>
<div id="drawer" class="drawer"><a href="/orders">Orders</a> <a href="/addresses">Addresses</a></div>
<p id="main"><label for="news">Newsletter</label><input type="checkbox" id="news" class="parked" onchange="say('newsletter ' + this.checked)"> <a href="/lamp">Blue lamp <button type="button">Compare</button></a></p>
<div class="strip" id="strip">${['One', 'Two', 'Three'].map((n) => `<div class="slide"><button type="button">Slide ${n}</button></div>`).join('')}</div>`,
  `document.getElementById('strip').scrollLeft = 600;`,
  `.skip{position:absolute;top:-60px;left:0}.menu{position:absolute;left:0;top:0;width:100%;height:100px;background:#eee;transform:translateY(-100%)}.menu .in{visibility:hidden}.menu.open{transform:none}.menu.open .in{visibility:visible}
p{margin:0}p:first-of-type{margin-top:110px}.drawer{position:absolute;left:0;top:320px;width:240px;height:200px;background:#ddd;transform:translateX(-100%)}.drawer.open{transform:none}.parked{position:absolute;left:-9999px}
.strip{display:flex;overflow-x:auto;width:600px;margin-left:-20px}.slide{flex:0 0 600px;height:80px}`),
  // a fixed bar, and a fixed menu kept above the screen; a drawer copy of a link left of the page, and the same link in
  // the footer far down
  '/offpage-fixed': () => html('Fixed', `<header class="bar"><button type="button" onclick="say('topics')">Topics</button></header>
<nav class="nav"><a href="/world">World</a> <a href="/sport">Sport</a></nav>
<div class="drawer"><a href="/contact">Contact</a></div>
<div style="height:2400px"></div>
<footer><a href="/contact">Contact</a> <button type="button" onclick="say('at the foot')">Foot</button></footer>`, '',
  '.bar{position:fixed;top:0;left:0;right:0;height:40px;background:#fff}.nav{position:fixed;top:0;left:0;width:100%;height:40px;background:#eee;transform:translateY(-100%)}.drawer{position:absolute;left:0;top:200px;width:240px;transform:translateX(-100%)}'),
  // a sticky bar with a visible list in it, over the links that scroll under it
  '/sticky': () => html('Sticky', `<header class="hd"><select aria-label="Sort by" onchange="say('sorted')"><option>Sort by</option><option>Price</option></select> <button type="button" onclick="window.scrollTo(0, 600)">Jump</button></header>
${Array.from({ length: 40 }, (_, i) => `<p class="pr"><a href="#p${i + 1}" onclick="say('opened ${i + 1}')">Product ${i + 1}</a></p>`).join('')}`, '',
  '.hd{position:sticky;top:0;height:40px;background:#fff;z-index:1}.hd select{width:300px;height:40px}.pr{height:50px;margin:0}'),
  // a page longer than the 250-line cut, with a menu that opens above its rows, a row that can be removed, a dialog put
  // at the end of the document and one that was there, closed; and a filter that leaves five rows and a new button
  '/tall': () => html('Tall', `<p><button type="button" onclick="menu()">Menu</button> <button type="button" onclick="document.getElementById('r3').remove(); say('row 3 removed')">Remove row 3</button> <button type="button" onclick="ask()">Ask</button> <button type="button" onclick="document.getElementById('hd').showModal(); say('help open')">Help</button> <button type="button" onclick="filter()">Filter</button></p><div id="m"></div>
<div id="rows">${Array.from({ length: 260 }, (_, i) => `<p${i === 2 ? ' id="r3"' : ''}><button type="button">Row ${i + 1}</button></p>`).join('')}</div>
<dialog id="hd"><p>How to use the list.</p><button type="button" onclick="document.getElementById('hd').close(); say('help closed')">Close help</button> <a href="/guide">Guide</a></dialog>`,
  `function menu() { const m = document.getElementById('m'); if (m.firstChild) { m.innerHTML = ''; say('menu closed'); return; } m.innerHTML = Array.from({ length: 20 }, (_, i) => '<a href="/s' + i + '">Section ' + (i + 1) + '</a>').join(' '); say('menu open'); }
function ask() { document.body.insertAdjacentHTML('beforeend', '<div id="ask" role="dialog" aria-label="Confirm"><button type="button" onclick="document.getElementById(\\'ask\\').remove(); say(\\'answered\\')">Yes</button> <button type="button">No</button></div>'); say('asked'); }
function filter() { const rows = document.getElementById('rows'); while (rows.children.length > 5) rows.lastElementChild.remove(); rows.insertAdjacentHTML('beforeend', '<p><button type="button">Clear filter</button></p>'); say('filtered'); }`, 'p{margin:0}'),
  // a map whose tiles are images: a layer that loads, one whose tiles answer 404, one drawn beside a data call that fails;
  // and an event sent as a beacon
  '/tiles': () => html('Tiles', `<p><button type="button" onclick="tiles('cyc')">Cycle map</button> <button type="button" onclick="tiles('gone')">Old map</button> <button type="button" onclick="fetch('/data/list.json'); tiles('data')">Both</button> <button type="button" onclick="navigator.sendBeacon('/collect/ev', 'x'); say('sent')">Send event</button></p><div id="map"></div>`,
  `function tiles(dir) { document.getElementById('map').innerHTML = [1, 2, 3].map((i) => '<img alt="" width="20" height="20" src="/' + dir + '/' + i + '.gif">').join(''); say('drawn ' + dir); }`),
  // a header fixed to the screen that the page hides while it is scrolled down, and shows again at the top
  '/headroom': () => html('Headroom', `<header class="hr"><a href="#home">Home</a> <a href="#help">Help</a></header><div style="height:2200px"></div><p><button type="button" onclick="say('saved')">Save</button></p><div style="height:600px"></div>`,
  `addEventListener('scroll', () => { document.querySelector('.hr').style.transform = scrollY > 100 ? 'translateY(-100%)' : ''; });`,
  '.hr{position:fixed;top:0;left:0;right:0;height:40px;background:#fff}'),
  // a drawer that locks the page while it is open: the body is fixed and moved up by the scroll position
  '/locked': () => html('Locked', `${Array.from({ length: 40 }, (_, i) => `<p class="lr"><button type="button">Item ${i + 1}</button></p>`).join('')}<p><button type="button" onclick="lock()">Filters</button></p><div id="dr" class="dr" hidden><button type="button" onclick="unlock()">Close filters</button></div>`,
  `let y = 0; function lock() { y = scrollY; document.getElementById('dr').hidden = false; document.body.style.cssText = 'position:fixed;top:-' + y + 'px;left:0;right:0'; say('filters open'); }
function unlock() { document.getElementById('dr').hidden = true; document.body.style.cssText = ''; scrollTo(0, y); say('filters closed'); }`,
  '.lr{height:50px;margin:0}.dr{position:fixed;right:0;top:0;width:220px;height:100%;background:#eee}'),
  // a notice fixed above the screen that never slides in, and is taken out a moment later
  '/notice': () => html('Notice', `<p><button type="button" onclick="note()">Notify</button></p>`,
  `function note() { document.body.insertAdjacentHTML('beforeend', '<div id="nt" style="position:fixed;top:-60px;left:0;height:40px">Stored</div>'); setTimeout(() => document.getElementById('nt').remove(), 700); }`),
  // a notice above the screen that is taken out and put back all the time: at any moment it is there or it is not
  '/flicker': () => html('Flicker', '<p>Saving</p>', `setInterval(() => { const n = document.getElementById('nt'); if (n) n.remove(); else document.body.insertAdjacentHTML('beforeend', '<div id="nt" style="position:fixed;top:-60px;left:0;height:40px">Stored</div>'); }, 3);`),
  // a list whose rows each hold a quantity widget named like a spinner, and an add button that calls the server
  '/qty': () => html('Quantity', Array.from({ length: 30 }, (_, i) => `<p class="q"><span class="qty-spinner">1</span> <button type="button" id="add${i + 1}" onclick="fetch('/collect/ev', { method: 'POST' }).then(() => say('added ${i + 1}'))">Add ${i + 1}</button></p>`).join(''), '', '.q{height:60px;margin:0}'),
  // a page longer than the cut: a control hidden after the rows that a filter shows, a payment frame that comes in when
  // the rows go, and a hidden file input near the cut that a block above it pushes past
  '/tall2': () => html('Tall two', `<p><button type="button" onclick="narrow()">Narrow</button> <button type="button" onclick="pay()">Checkout</button> <button type="button" onclick="more()">More</button></p><div id="m2"></div>
<div id="rows2">${Array.from({ length: 235 }, (_, i) => `<p><button type="button">Line ${i + 1}</button></p>`).join('')}<p><label for="cv">Upload CV</label><input type="file" id="cv" hidden></p>${Array.from({ length: 25 }, (_, i) => `<p><button type="button">Line ${i + 236}</button></p>`).join('')}</div><p><button type="button" id="sa" hidden>Show all</button></p>`,
  `function narrow() { [...document.querySelectorAll('#rows2 > p')].forEach((p, i) => { if (i >= 5) p.hidden = true; }); document.getElementById('sa').hidden = false; say('narrowed'); }
function pay() { document.getElementById('rows2').innerHTML = ''; document.body.insertAdjacentHTML('beforeend', '<iframe src="/card" title="Card" style="width:300px;height:80px"></iframe>'); say('paying'); }
function more() { document.getElementById('m2').innerHTML = Array.from({ length: 12 }, (_, i) => '<a href="/m' + i + '">Topic ' + (i + 1) + '</a>').join(' '); say('more shown'); }`, 'p{margin:0}'),
  '/card': () => html('Card', '<p><input aria-label="Card number"></p>'),
  // choices drawn as cards: a label laid over each radio fills its card, and a part inside the label (a badge) is what
  // lies on top. And a label over a checkbox that holds a link: a click there follows the link, not the label
  '/cards': () => html('Cards', `<div><span class="card"><input type="radio" name="layer" id="l1" checked onchange="say('layer standard')"><label for="l1" class="cover"><span class="badge">Standard</span></label></span><span class="card"><input type="radio" name="layer" id="l2" onchange="say('layer cycle')"><label for="l2" class="cover"><span class="badge">Cycle</span></label></span><span class="card"><input type="checkbox" id="terms" onchange="say('terms ' + this.checked)"><label for="terms" class="cover"><a href="#read-terms" class="badge">Read the terms</a></label></span></div>`,
  `addEventListener('hashchange', () => say('followed'));`, '.card{position:relative;display:inline-block;width:140px;height:60px;margin:4px}.cover{position:absolute;inset:0}.badge{display:block;width:100%;height:100%}'),
  // a header with a menu, and a part of the page that shows no such word: "header" is the element
  '/hdr': () => html('Header', `<header><a href="#home">Home</a> <button type="button" onclick="document.getElementById('menu').hidden = false; say('menu open')">Menu</button><nav id="menu" hidden><a href="#docs">Docs</a></nav></header><main><section><h2>Guides</h2><p><a href="#docs2">Docs</a> <a href="#more">Read more</a></p></section></main>`),
  // a part of the page that shows the word: it is read as that text, as before
  '/hdr-text': () => html('Header text', `<header><a href="#home">Home</a></header><section><p>Header colours</p><button type="button" onclick="say('reset')">Reset</button></section>`),
  // a picture link whose name is its alt text, and a button named by its label: names, not text on the page
  '/named': () => html('Named', `<p><a href="#m"><img alt="The Milkmaid" src="${PIXEL}" width="40" height="40"></a> <button type="button" aria-label="Close panel">×</button></p><p>Works by the painter</p>`),
  // an error thrown in a script of another site (an advertisement), and one in the page's own script
  '/third-js': (u) => html('Third', '<p>Front page</p>', `const sc = document.createElement('script'); sc.src = 'http://localhost:' + location.port + '/ads.js'; document.head.append(sc);`),
  '/own-js': () => html('Own', '<p>Front page</p><script src="/own.js"></script>'),
  // a consent form in a frame, in a box of the page
  '/consent': () => html('Consent', '<main><p>Recipes of the week</p></main><div id="cmp"><iframe id="cmpf" title="Consent" src="/cmp" style="width:300px;height:120px"></iframe></div>'),
  '/cmp': () => html('Choices', '<p>We use cookies</p><button type="button">Accept all</button> <button type="button">Reject all</button>'),
  // fields a pointer cannot get to: under a dialog that does not hold them, under a plain layer, in a box fixed below
  // the screen. And fields it can: under their own label, under an icon that covers a part, under a layer that takes no
  // pointer, inside the dialog that is open
  '/reach': (u) => html('Reach', `<p><label>Search <input id="q" oninput="say('typed ' + this.value)"></label> <label>Order <select id="o" onchange="say('order ' + this.value)"><option>Newest</option><option>Oldest</option></select></label></p>
<p class="fl"><input id="city" placeholder=" " oninput="say('city ' + this.value)"><label for="city" class="float">City</label></p>
<p class="ic"><span class="icon">?</span><input id="code" aria-label="Code" oninput="say('code ' + this.value)"></p>
<p class="pn"><input id="note" aria-label="Note" oninput="say('note ' + this.value)"><span class="glass"></span></p>
<div class="low"><input id="late" aria-label="Late field" oninput="say('late ' + this.value)"></div>
${u.searchParams.get('on') === 'dialog' ? '<div class="wall" role="dialog" aria-modal="true" aria-label="Privacy choices"><p>We value your privacy</p><button type="button">Accept all</button><p><input id="mail" aria-label="Mail" oninput="say(\'mail \' + this.value)"></p></div>' : ''}
${u.searchParams.get('on') === 'layer' ? '<div class="veil"></div>' : ''}`, '',
  '.fl,.ic,.pn{position:relative;height:40px}.fl input,.ic input,.pn input{width:200px;height:30px}.float{position:absolute;left:0;top:0;width:200px;height:30px}.icon{position:absolute;left:0;top:0;width:40px;height:30px;background:#ccc}.glass{position:absolute;left:0;top:0;width:200px;height:30px;pointer-events:none}.low{position:fixed;left:20px;top:150vh}.wall{position:fixed;left:0;top:0;right:0;bottom:60%;background:#fff;border:1px solid}.veil{position:fixed;inset:0;background:rgba(0,0,0,.2)}'),
  // the page of one work, with other works listed under it: a year stands in several lines
  '/works': () => html('Works', `<h1>The Milkmaid</h1><p>Johannes Vermeer, c. 1660</p><h2>More by this painter</h2><ul><li>The Little Street, c. 1658</li><li>Woman Reading a Letter, c. 1663</li><li>The Love Letter, c. 1669</li><li>View of Delft, c. 1661</li></ul><p>Room 2.30</p>`),
  // two fields of one name, one of them disabled; the same link at the top and at the foot; a button there once
  '/twins': () => html('Twins', `<div><label>From <input id="a" oninput="say('from ' + this.value)"></label> <label>From <input id="b" disabled></label></div><p><a href="#top" onclick="say('home top')">Home</a> <button type="button" onclick="say('saved')">Save</button></p><p><a href="#foot" onclick="say('home foot')">Home</a></p>`),
  // a call that fails once and works when the page sends it again; one that fails both times; one sent once
  '/retry': () => html('Retry', `<p><button type="button" onclick="load('/api/flaky?k=' + Date.now(), 2)">Load details</button> <button type="button" onclick="load('/api/down', 2)">Load prices</button> <button type="button" onclick="load('/api/down-once', 1)">Load notes</button></p>`,
  `function load(u, tries) { fetch(u).then((r) => (r.ok ? say('loaded') : tries > 1 ? load(u, tries - 1) : say('gave up'))); }`),
  // a call to another site (a map's tiles, a payment service) made by a click, one that fails, and a button that calls nothing
  '/cross': () => html('Cross', `<p><button type="button" onclick="tiles('/far/1.json')">Load map</button> <button type="button" onclick="tiles('/far-bad/1.json')">Load bad map</button> <button type="button" onclick="say('nothing called')">Other</button></p>`,
  `function tiles(p) { fetch('http://localhost:' + location.port + p).then((r) => say('tiles ' + r.status)); }`),
  // radio buttons and boxes drawn by their labels: the inputs are transparent and lie together at the start of the
  // group, under the first label. One inside its own label lies there too. And the same group under a layer
  '/radios': (u) => html('Radios', `<div class="seg"><input type="radio" name="t" id="dep" checked onchange="say('type dep')"><input type="radio" name="t" id="arr" onchange="say('type arr')"><label for="dep">Departures</label><label for="arr">Arrivals</label></div>
<div class="seg"><input type="checkbox" id="news" onchange="say('news ' + this.checked)"><input type="checkbox" id="terms" onchange="say('terms ' + this.checked)"><label for="news">Newsletter</label><label for="terms">Terms</label></div>
<div class="seg"><input type="checkbox" id="gift" onchange="say('gift ' + this.checked)"><span class="tag">New</span><label for="gift" style="margin-left:60px">Gift wrap</label></div>
<p><button type="button" id="plain" onclick="say('plain')">Plain</button><span class="lid"></span></p>
${u.searchParams.get('on') === 'layer' ? '<div class="veil"></div>' : ''}`, '',
  '.seg{position:relative;height:40px}.seg input{position:absolute;left:0;top:0;width:20px;height:20px;margin:0;opacity:0}.seg label{position:relative;display:inline-block;width:140px;height:30px}p{position:relative}.lid{position:absolute;left:0;top:0;width:100px;height:30px}.tag{position:absolute;left:0;top:0;width:40px;height:30px}.veil{position:fixed;inset:0;background:rgba(0,0,0,.2)}'),
  // a tall and wide page: a heading at the top, a note far below, one far to the right
  '/high': () => html('High', '<h1>Top of the page</h1><p><a href="#foot">To the foot</a></p><div style="height:3000px"></div><p id="foot">Footer note</p><p id="side" style="position:absolute;left:3000px;top:10px;width:120px">Side note</p>'),
  // choices that show which one is chosen: options of a list box, tabs, radio buttons
  '/sorts': () => html('Sorts', `<div role="listbox" aria-label="Sort by"><div role="option" aria-selected="true" tabindex="0" onclick="say('picked newest')">Newest</div><div role="option" aria-selected="false" tabindex="0" onclick="say('picked oldest')">Oldest</div></div>
<div role="tablist"><button role="tab" aria-selected="true" onclick="say('tab talks')">Talks</button><button role="tab" aria-selected="false" onclick="say('tab lists')">Playlists</button></div>
<p><label><input type="radio" name="r" checked onclick="say('daily')"> Daily</label> <label><input type="radio" name="r" onclick="say('weekly')"> Weekly</label></p>
<p><button type="button" aria-pressed="true" onclick="say('bold')">Bold</button></p>`),
  // the same link in two lists
  '/langs': () => html('Languages', `<ul><li><a href="#de1">Deutsch</a></li><li><a href="#en1">English</a></li></ul><ul><li><a href="#de2">Deutsch (Schweiz)</a></li></ul>`),
  // a dialog with many controls that closes
  '/panel': () => html('Panel', `<p><button type="button" onclick="document.getElementById('d').remove(); say('closed')">Close panel</button></p>
<div id="d" role="dialog" aria-label="Purposes">${Array.from({ length: 40 }, (_, i) => `<button type="button">Purpose ${i + 1}</button>`).join(' ')}</div>`),
};

let loads = 0;
const flaky = new Set();
const app = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  if (u.pathname === '/nav-box') loads++;
  if (/^\/(cyc|data)\/\d\.gif$/.test(u.pathname)) { const gif = Buffer.from(PIXEL.split(',')[1], 'base64'); res.writeHead(200, { 'content-type': 'image/gif', 'content-length': gif.length }); return res.end(gif); }
  if (u.pathname === '/data/list.json') { res.writeHead(500, { 'content-type': 'application/json', 'content-length': 2 }); return res.end('{}'); }
  if (u.pathname === '/collect/ev') { res.writeHead(204); return res.end(); }
  if (u.pathname === '/api/flaky' || u.pathname === '/api/down' || u.pathname === '/api/down-once') {
    const k = u.searchParams.get('k') ?? '';
    const ok = u.pathname === '/api/flaky' && flaky.has(k);
    flaky.add(k);
    res.writeHead(ok ? 200 : 503, { 'content-type': 'application/json', 'content-length': 2 });
    return res.end('{}');
  }
  if (u.pathname.startsWith('/far')) { const bad = u.pathname.startsWith('/far-bad'); res.writeHead(bad ? 500 : 200, { 'content-type': 'application/json', 'content-length': 2, 'access-control-allow-origin': '*' }); return res.end('{}'); }
  if (u.pathname === '/ads.js' || u.pathname === '/own.js') { const js = `throw new Error('No slots found in ${u.pathname}')`; res.writeHead(200, { 'content-type': 'text/javascript', 'content-length': js.length }); return res.end(js); }
  // a bot check page of a protection service: one that lets the browser on after a moment, and one that never does
  if (u.pathname === '/guard' || u.pathname === '/guard-stuck') {
    const passed = u.pathname === '/guard' && /(^|; )pass=1/.test(req.headers.cookie ?? '');
    const body = passed ? html('Questions', '<h1>Newest questions</h1><p><a href="#q1">How to wait for a list</a></p>')
      : `<!doctype html><html><head><title>Just a moment...</title></head><body><h1>example.test</h1><p>Performing security verification</p>${u.pathname === '/guard' ? "<script>setTimeout(() => { document.cookie = 'pass=1; path=/'; location.reload(); }, 1200)</script>" : ''}</body></html>`;
    res.writeHead(passed ? 200 : 403, { 'content-type': 'text/html', 'content-length': Buffer.byteLength(body) });
    return res.end(body);
  }
  const body = pages[u.pathname]?.(u);
  res.writeHead(body ? 200 : 404, { 'content-type': 'text/html', 'content-length': Buffer.byteLength(body ?? '') });
  res.end(body ?? '');
});
await new Promise((r) => app.listen(0, '127.0.0.1', r));
app.keepAliveTimeout = 120_000; // some steps here wait over 5 s; see bench/motion.mjs
const base = `http://127.0.0.1:${app.address().port}`;

const s = await connect({ prefix: 'fq-patterns-' });
const act = (steps, extra = {}) => s.call('act', { steps, ...extra });
/** the result and how long the call took */
const timed = async (steps, extra) => { const t = Date.now(); const out = await act(steps, extra); return { out, ms: Date.now() - t }; };
const timedCall = async (tool, args) => { const t = Date.now(); const out = await s.call(tool, args); return { out, ms: Date.now() - t }; };
const refOf = (out, re) => re.exec(out)?.[1] ?? 'no-ref';
let out; let r;

// ---------------------------------------------------------------- 1. a native control that is transparent over its label
{
  out = await s.call('open', { url: `${base}/styled` });
  has('styled: a transparent list over its label is listed, with its value and options', out, /e\d+ combobox ="Popularity" options:Popularity\|Price: low to high\|Price: high to low\|Best rated first/);
  lacks('styled: …and its options are not taken for its name', out, 'combobox "Popularity Price');
  has('styled: a transparent checkbox over its label is listed', out, /e\d+ checkbox "green \(12\)"/);
  lacks('styled: a transparent text field, a list that takes no pointer and one of a single pixel are not', out, 'textbox', 'options:One|Two', 'Tiny');
  const list = refOf(out, /(e\d+) combobox ="Popularity"/); const box = refOf(out, /(e\d+) checkbox "green/);
  r = await timed([{ do: 'click', target: 'Popularity' }]);
  has('styled: a click on the label under the list is refused with the step that works', r.out, /^FAILED at step 1\/1/, 'a list (<select>) lies over it', `{"do":"select","target":"${list}"`, '"Price: low to high"');
  lacks('styled: …with no timeout', r.out, 'Timeout');
  check('styled: …at once', r.ms < 2500, `${r.ms}ms`);
  out = await act([{ do: 'select', target: list, value: 'Price: low to high' }, { do: 'expect_text', value: 'sorted Price: low to high' }]);
  has('styled: the select step chooses from it', out, /^PASSED 2\/2/);
  out = await act([{ do: 'check', target: box }, { do: 'expect_text', value: 'green true' }, { do: 'expect_value', target: box, value: 'checked' }]);
  has('styled: the transparent checkbox is checked by its ref', out, /^PASSED 3\/3/);
  // a list that a person sees, in a bar that stays on top while the page scrolls: a link under it is not refused
  await s.call('open', { url: `${base}/sticky` });
  out = await act([{ do: 'click', target: 'Jump' }, { do: 'click', target: 'Product 12' }, { do: 'expect_text', value: 'opened 12' }]);
  has('sticky: a link partly under a bar that holds a visible list is clicked (Playwright scrolls it out from under the bar)', out, /^PASSED 3\/3/);
  lacks('sticky: …and not refused as a list drawn in the page\'s own style', out, 'lies over it');
}

// ---------------------------------------------------------------- 2. a container with a button role around a field
{
  await s.call('open', { url: `${base}/modal` });
  out = await act([{ do: 'click', target: 'Open search' }]);
  has('modal: the field inside a container with a button role is listed', out, /\+ e\d+ searchbox "Search"/);
  has('modal: …and so is a button inside it, and the container itself', out, /\+ e\d+ button "Clear"/, /\+ e\d+ button "Search" \[expanded\]/);
  out = await act([{ do: 'type', value: 'useEffect' }, { do: 'expect_text', value: 'Guide to useEffect' }]);
  has('type: without a target, into the field that has focus, which the line names', out, /^PASSED 2\/2/, /✓ type "useEffect" — into searchbox "Search", which has focus/);
  check('type: …also when the dialog gives its field the focus a moment after it opens', /searchbox "Search" ="useEffect"/.test(out), out);
  has('modal: a result that appears inside the container is listed', out, /\+ e\d+ option "useEffect reference"/);
  out = await s.call('snapshot', { mode: 'full', seek: '/Guide to/' });
  has('modal: a seek finds the text inside it', out, '· "Guide to useEffect"');
  out = await s.call('snapshot', { mode: 'full' });
  has('modal: a full listing has the text inside it', out, '· "Guide to useEffect"', /e\d+ searchbox "Search" ="useEffect"/);
  await s.call('open', { url: `${base}/options` });
  r = await timed([{ do: 'type', value: 'hello' }]);
  has('type: without a target and with nothing in focus, it says so', r.out, /^FAILED at step 1\/1/, 'no element has focus');
  check('type: …after a second at most', r.ms < 2500, `${r.ms}ms`);
  out = await act([{ do: 'press', target: 'css=p > button', value: 'Shift' }, { do: 'type', value: 'hello' }]);
  has('type: with the focus on a button, the keys are not sent to it: the line says where the focus is', out, /^FAILED at step 2\/2/, 'none has it now (the focus is on button "Load cities")');
}

// ---------------------------------------------------------------- 3. a wrapper with a field role around the real field
{
  out = await s.call('open', { url: `${base}/combo` });
  has('combo: the field inside a combobox wrapper is listed', out, /e\d+ textbox/);
  const wrap = refOf(out, /(e\d+) combobox\n/);
  out = await act([{ do: 'fill', target: wrap, value: 'solar' }, { do: 'expect_text', value: 'typed solar' }]);
  has('combo: a fill on the wrapper fills the one field inside it, and says so', out, /^PASSED 2\/2/, 'filled the field inside it');
  r = await timed([{ do: 'fill', target: 'css=#two', value: 'x' }]);
  has('combo: a wrapper around two fields is not guessed', r.out, /^FAILED at step 1\/1/, 'holds 2 fields');
  check('combo: …at once', r.ms < 2500, `${r.ms}ms`);
  out = await act([{ do: 'fill', target: 'css=#none', value: 'x' }]);
  has('combo: a combobox with no field in it fails as before', out, /^FAILED at step 1\/1/, 'not an <input>');
}

// ---------------------------------------------------------------- 4. a checkbox the page replaces when it changes
{
  out = await s.call('open', { url: `${base}/facets` });
  const texts = refOf(out, /(e\d+) checkbox "texts 2445"/);
  r = await timed([{ do: 'check', target: texts }, { do: 'expect_url', value: '/and=texts/' }, { do: 'expect_text', value: '2,438 Results' }, { do: 'expect_value', target: 'texts 2438', value: 'checked' }]);
  has('replaced: a check whose box the page replaces passes, and says its state was not read back', r.out, /^PASSED 4\/4/, /✓ check "e\d+"/, 'its state was not read back');
  lacks('replaced: …with no timeout', r.out, 'Timeout');
  check('replaced: …without the wait for the old box', r.ms < 2500, `${r.ms}ms`);
  r = await timed([{ do: 'uncheck', target: 'texts 2438' }, { do: 'expect_text', value: '12,274 Results' }]);
  has('replaced: the same for uncheck, by name', r.out, /^PASSED 2\/2/, 'its state was not read back');
  check('replaced: …without the wait', r.ms < 2500, `${r.ms}ms`);
  out = await act([{ do: 'check', target: 'stubborn', timeout: 1500 }]);
  has('replaced: a box that stays and does not change still fails', out, /^FAILED at step 1\/1/);
  lacks('replaced: …and is not said to have left the page', out, 'not read back');
  // after the step, nothing is left that looks the box up again and clicks it
  out = await act([{ do: 'check', target: 'sticky' }, { do: 'wait', value: '1500' }, { do: 'expect_text', value: '/\\bhits 1\\b/' }]);
  has('replaced: a box drawn again unchecked by its click is clicked once, not again behind the later steps', out, /^PASSED 3\/3/, 'its state was not read back');
  out = await act([{ do: 'check', target: 'texts 2445' }, { do: 'expect_text', value: '2,438 Results' }, { do: 'uncheck', target: 'texts 2438' }, { do: 'wait', value: '4500' }, { do: 'expect_text', value: '12,274 Results' }]);
  has('replaced: by name, a check does not click the box again once a later step changed it', out, /^PASSED 5\/5/);
  out = await act([{ do: 'check', target: 'Item 0' }]);
  has('replaced: a box checked through the label over it says so', out, /^PASSED 1\/1/, 'checked the label that lies over its checkbox', 'its state was not read back');
  await s.call('flow', { action: 'save', name: 'replaced-label' });
  out = await s.call('flow', { action: 'export', name: 'replaced-label' });
  has('replaced: …and its export clicks as a person does, through that label', out, /await fq\.act\([^\n]*Item 0[^\n]*"click"\);/);
  // a box whose click loads another document: what the new page shows decides, and the box is never clicked again there
  await s.call('open', { url: `${base}/nav-box` });
  loads = 0;
  out = await act([{ do: 'check', target: 'In stock only' }, { do: 'expect_url', value: '/f=1/' }, { do: 'expect_value', target: 'In stock only', value: 'checked' }]);
  has('navigated: a check whose change loads the page again, which shows the box checked, passes', out, /^PASSED 3\/3/);
  check('navigated: …with one load', loads === 1, `${loads} loads`);
  loads = 0;
  out = await act([{ do: 'check', target: 'On sale only', timeout: 3000 }]);
  has('navigated: a check whose click loads a page that shows the box unchecked fails', out, /^FAILED at step 1\/1/);
  check('navigated: …and the box on the new page is not clicked again', loads === 1, `${loads} loads`);
}

// ---------------------------------------------------------------- 4b. a request that is not a call or a page
{
  await s.call('open', { url: `${base}/tiles` });
  out = await act([{ do: 'click', target: 'Cycle map' }, { do: 'expect_request', target: '/\\/cyc\\//', value: '2xx' }]);
  has('request: map tiles loaded as images are judged when no call or page matches, and the line says so', out, /^PASSED 2\/2/, 'image request');
  has('request: …and the QA line counts them: every request is watched for failures', out, /^QA: .*· 3 requests observed/m);
  await s.call('flow', { action: 'save', name: 'tiles' });
  out = await s.call('flow', { action: 'run', name: 'tiles' });
  has('request: …and a run of the saved flow judges them the same way', out, /1\/1 flows? passed/);
  out = await s.call('flow', { action: 'export', name: 'tiles' });
  has('request: the saved flow holds the check', out, 'fq.expectRequest(');
  writeFileSync(path.join(s.dir, 'pw.config.mjs'), `export default { testDir: './tests', reporter: 'line', use: { launchOptions: { executablePath: ${JSON.stringify(process.env.FASTQA_CHROME || '')} || undefined } } };`);
  const spec = await promisify(exec)(`node "${path.resolve('node_modules/@playwright/test/cli.js')}" test tiles -c "${s.dir}/pw.config.mjs"`, { cwd: s.dir, env: { ...process.env, NODE_PATH: path.resolve('node_modules') } }).then((r) => r.stdout, (e) => `EXPORTED SPEC FAILED ${e.stdout}${e.stderr}`);
  has('request: …and so does its exported spec', spec, /1 passed/);
  out = await act([{ do: 'click', target: 'Old map' }, { do: 'expect_request', target: '/gone/', value: '2xx', timeout: 1500 }]);
  has('request: tiles that answer 404 fail, and the failure names them', out, /^FAILED at step 2\/2/, 'not 2xx', '404');
  out = await act([{ do: 'click', target: 'Both' }, { do: 'expect_request', target: '/data/', value: '2xx', timeout: 1500 }]);
  has('request: a call that matches decides over images that match', out, /^FAILED at step 2\/2/, '500');
  out = await act([{ do: 'click', target: 'Send event' }, { do: 'expect_request', target: 'POST /collect/ev', value: '2xx' }]);
  has('request: an event sent as a beacon is judged', out, /^PASSED 2\/2/);
}

// ---------------------------------------------------------------- 5. a list and the option that is asked for
{
  await s.call('open', { url: `${base}/options` });
  r = await timed([{ do: 'select', target: 'Sort', value: 'Lowest price' }]);
  has('option: a name the list does not have fails with the options it has', r.out, /^FAILED at step 1\/1/, 'no option "Lowest price"', '"Popularity" | "Price: low to high" | "Price: high to low"');
  lacks('option: …and not as a timeout', r.out, 'Timeout');
  check('option: …in about a second, not six', r.ms < 3000, `${r.ms}ms`);
  out = await act([{ do: 'select', target: 'Sort', value: '/low to high/' }, { do: 'expect_text', value: 'sorted asc' }]);
  has('option: a pattern that one option matches chooses it', out, /^PASSED 2\/2/);
  r = await timed([{ do: 'select', target: 'Sort', value: '/Price/' }]);
  has('option: a pattern that two options match is refused with their names', r.out, /^FAILED at step 1\/1/, 'matches 2 options', '"Price: low to high" | "Price: high to low"');
  lacks('option: …and nothing was chosen', r.out, 'sorted desc');
  check('option: …at once', r.ms < 2500, `${r.ms}ms`);
  out = await act([{ do: 'select', target: 'Sort', value: 'desc' }, { do: 'expect_text', value: 'sorted desc' }, { do: 'select', target: 'Sort', value: 'Popularity' }, { do: 'expect_text', value: 'sorted pop' }]);
  has('option: by value and by label as before', out, /^PASSED 4\/4/);
  out = await act([{ do: 'click', target: 'Load cities' }, { do: 'select', target: 'City', value: 'York' }, { do: 'expect_text', value: 'city York' }]);
  has('option: a list that is still empty is waited for', out, /^PASSED 3\/3/);
  out = await act([{ do: 'select', target: 'Address', value: 'Delivery to the office building at 1234 Long Street Name, Floor 4, Springfield 62704, United States' }, { do: 'expect_text', value: 'address a17' },
    { do: 'select', target: 'Address', value: 'Home' }, { do: 'select', target: 'Address', value: '/62704, United States/' }, { do: 'expect_text', value: 'address a17' }]);
  has('option: a label of more than 80 characters is chosen by its whole label, and by a pattern of its end', out, /^PASSED 5\/5/);
  r = await timed([{ do: 'click', target: 'Region two' }, { do: 'select', target: 'Town', value: 'York' }]);
  has('option: a list disabled while it is drawn again is read once it is enabled: an option it no longer has is not chosen', r.out, /^FAILED at step 2\/2/, 'no option "York"', '"Austin" | "Boston"');
  lacks('option: …and no other option was chosen in its place', r.out, 'town Boston');
}

// ---------------------------------------------------------------- 6. what a passing pattern matched
{
  out = await act([{ do: 'expect_text', value: '/[0-9,]+ Results/' }, { do: 'expect_text', value: '/^Total: \\d+ items/' }, { do: 'expect_text', value: 'Results' }, { do: 'expect_no_text', value: '/No results/', timeout: 300 }], { keep_going: true });
  has('matched: a pattern that passes says what it matched, with its line', out, /^PASSED 4\/4/, '✓ expect_text "/[0-9,]+ Results/" — matched "12,274 Results"', '— matched "Total: 3 items in the basket of Ann"');
  lacks('matched: plain text and expect_no_text say nothing more', out, /expect_text "Results" — matched/, /expect_no_text[^\n]*matched/);
  out = await act([{ do: 'expect_text', value: '/Order \\d+ confirmed/' }, { do: 'expect_text', target: 'css=#count', value: '/\\d Results/' }, { do: 'expect_text', within: 'css=#cart', value: '/\\d+ items/' }], { keep_going: true });
  has('matched: a long line is cut around the match', out, /matched "…[^"\n]{0,60}Order 4711 confirmed today\."/);
  check('matched: …to at most 100 characters', (/matched ("…[^\n]*Order 4711[^\n]*") \(/.exec(out)?.[1].length ?? 999) <= 100, out);
  has('matched: on a target and within a container the same', out, '— matched "12,274 Results"', '— matched "Total: 3 items in the basket of Ann"');
  // a text check that fails names the lines of the page nearest to what was asked for: a count that differs by a
  // few, another wording. One call less than reading the page again.
  out = await act([{ do: 'expect_text', value: '/^12,270 Results/', timeout: 300 }, { do: 'expect_text', value: '12,270 Results found', timeout: 300 }, { do: 'expect_text', value: 'Order 4712 confirmed', timeout: 300 }, { do: 'expect_text', value: 'zzqq xxyy', timeout: 300 }], { keep_going: true });
  has('near: a pattern that is not found names the nearest line', out, /expect_text "\/\^12,270 Results\/" — text "\/\^12,270 Results\/" not found\. Nearest on the page: "12,274 Results"/);
  has('near: plain text the same', out, /text "12,270 Results found" not found\. Nearest on the page: "12,274 Results"/);
  has('near: a long line is cut around the words', out, /text "Order 4712 confirmed" not found\. Nearest on the page: "…[^"\n]{0,70}Order 4711 confirmed today\."/);
  check('near: …and the page\'s first 300 characters are not given beside it', !/Nearest on the page[^\n]*Visible text starts/.test(out), out);
  has('near: a text that shares no word with the page gets the start of the page, as before', out, /text "zzqq xxyy" not found\. Visible text starts: "/);
  out = await act([{ do: 'expect_text', target: 'css=#count', value: '12,270 Results', timeout: 300 }, { do: 'expect_no_text', value: '12,274 Results', timeout: 300 }], { keep_going: true });
  has('near: on a target the element\'s own text is given, as before', out, 'not found. Visible text starts: "12,274 Results"');
  lacks('near: expect_no_text is as before', out, /is still present[^\n]*Nearest/);
}

// ---------------------------------------------------------------- 7. a long page in an automatic listing
{
  out = await s.call('open', { url: `${base}/long` });
  has('long: a page of more than 100 lines is listed by what is on the screen', out, 'button "Item 1"', /… 1\d\d more lines outside the screen/);
  lacks('long: …and not by its first 100 or 250 lines', out, 'button "Item 60"', 'button "Item 120"');
  out = await act([{ do: 'click', target: 'Item 120' }, { do: 'expect_text', value: 'picked 120' }]);
  has('long: a change far down the page is still in the changes', out, /^PASSED 2\/2/, /\+ e\d+ button "Undo 120"/);
  out = await s.call('snapshot', {});
  has('long: snapshot lists the page', out, 'button "Item 60"', 'button "Item 130"');
  out = await s.call('snapshot', { seek: 'Item 77', root: 'main' });
  has('seek: under a root that matches nothing, the whole page is searched and the line says so', out, /e\d+ button "Item 77"/, 'root "main" matches nothing on this page: the whole page was searched');
  out = await s.call('snapshot', { seek: 'Item 77', root: 'main[' });
  has('seek: an invalid root is still an error', out, 'is not a valid CSS selector');
  out = await s.call('open', { url: `${base}/short` });
  has('long: a page of up to 100 lines is listed in full', out, 'button "Item 90"');
  lacks('long: …with no cut', out, 'outside the screen');
  // the screen alone holds more than 100 lines: its first 100, and a count of the rest of it and of what lies outside
  out = await s.call('open', { url: `${base}/dense` });
  has('dense: a screen of more than 100 lines is listed by its first 100', out, 'button "C1"', 'button "C99"', /… 61 more lines on the screen and 31 outside it, under "Board", "Archive": snapshot \{seek:"text"\} finds one line; snapshot lists the page/);
  lacks('dense: …not by the 250 lines of the document', out, 'button "C100"', 'button "Below 1"', 'truncated');
  out = await act([{ do: 'click', target: 'C150' }, { do: 'click', target: 'Below 7' }]);
  has('dense: a control of the screen that is not listed, and one outside it, are still found by name', out, /^PASSED 2\/2/);
  out = await s.call('open', { url: `${base}/dense-dialog` });
  has('dense: a dialog that lies over such a screen is listed after the cut', out, 'button "C99"', /e\d+ button "Refuse all"/, /e\d+ button "Choose"/, /… 61 more lines on the screen and 1 outside it, under "Board": the dialog on top is listed; snapshot \{seek:"text"\}/);
  lacks('dense: …and the cells after the first 100 are not', out, 'button "C100"', 'button "C160"');
}

// ---------------------------------------------------------------- 8. an image that gets its source later
{
  await s.call('open', { url: `${base}/lazy` });
  out = await s.call('evidence', { view: 'findings' });
  has('lazy: an image with an empty src on the screen is a finding', out, 'image "Near logo" has an empty src');
  lacks('lazy: one outside the screen is not, while no person has seen it', out, 'Far banner', 'Late photo');
  out = await act([{ do: 'scroll', value: 'bottom' }, { do: 'click', target: 'End' }, { do: 'expect_text', value: 'at the end' }]);
  has('lazy: the page is scrolled to its end and used there', out, /^PASSED 3\/3/);
  out = await s.call('evidence', { view: 'findings' });
  has('lazy: one that comes onto the screen and is still empty is a finding then', out, 'image "Far banner" has an empty src');
  lacks('lazy: one that got its source when it came into view never is', out, 'Late photo');
  await s.call('open', { url: `${base}/many-empty` });
  out = await act([{ do: 'click', target: 'Quick view' }, { do: 'expect_text', value: 'quick view' }]);
  has('lazy: a page with hundreds of hidden images without a source is used', out, /^PASSED 2\/2/);
  out = await s.call('evidence', { view: 'findings' });
  has('lazy: …and an image with an empty src that comes onto its screen is still a finding', out, 'image "Desk lamp" has an empty src');
}

// ---------------------------------------------------------------- 9. a block of lines that went away
{
  await s.call('open', { url: `${base}/panel` });
  out = await act([{ do: 'click', target: 'Close panel' }, { do: 'expect_text', value: 'closed' }]);
  has('gone: a block that went away is said in its first lines and a count', out, /^PASSED 2\/2/, /- dialog "Purpose 1 /, /- e\d+ button "Purpose 1"/, /- … \d+ more lines are gone/);
  check('gone: …in at most 21 lines', out.split('\n').filter((l) => l.startsWith('- ')).length <= 21, out);
}

// ---------------------------------------------------------------- 5b. a list read as Playwright reads it
{
  await s.call('open', { url: `${base}/options` });
  out = await act([{ do: 'click', target: 'Colour two' }, { do: 'select', target: 'Size', value: 'L' }, { do: 'expect_text', value: 'size L' }]);
  has('option: a list disabled by its fieldset is read once it is enabled, so the option asked for is chosen', out, /^PASSED 3\/3/);
  await s.call('open', { url: `${base}/options` });
  out = await act([{ do: 'select', target: 'Category', value: 'Child' }, { do: 'expect_text', value: 'category 7' }]);
  has('option: a label with leading no-break spaces is chosen by the label a person reads', out, /^PASSED 2\/2/);
  await s.call('flow', { action: 'save', name: 'category' });
  out = await s.call('flow', { action: 'export', name: 'category' });
  has('option: …and exported so that Playwright finds it', out, /selectOption\((?:"7"|\{ label: "\u00a0\u00a0\u00a0Child" \}|\{ value: "7" \})\)/);
  const spec = await promisify(exec)(`node "${path.resolve('node_modules/@playwright/test/cli.js')}" test category -c "${s.dir}/pw.config.mjs"`, { cwd: s.dir, env: { ...process.env, NODE_PATH: path.resolve('node_modules') } }).then((x) => x.stdout, (e) => `EXPORTED SPEC FAILED ${e.stdout}${e.stderr}`);
  has('option: …and its exported spec passes', spec, /1 passed/);
}

// ---------------------------------------------------------------- 10. what lies outside the page's own edges
{
  out = await s.call('open', { url: `${base}/offpage` });
  has('offpage: the page is listed with what a person can reach', out, 'button "Sections"', 'button "My account"', /e\d+ checkbox "Newsletter"/, 'button "Slide One"');
  lacks('offpage: a closed menu above the top of the page is not listed as a control', out, /button "Business ?Science"/, 'link "Business"');
  lacks('offpage: nor the links of a drawer left of the page, nor a skip link above it', out, 'link "Orders"', 'link "Addresses"', 'Skip to content');
  out = await act([{ do: 'expect_hidden', target: 'css=#menu' }, { do: 'expect_hidden', target: 'Orders' }, { do: 'expect_hidden', target: 'Skip to content' }, { do: 'expect_visible', target: 'Slide One' }, { do: 'expect_visible', target: 'css=#news' }], { keep_going: true });
  has('offpage: what no scrolling shows is hidden; a slide scrolled away and a parked native field are not', out, /^PASSED 5\/5/);
  out = await act([{ do: 'expect_visible', target: 'Orders', timeout: 300 }, { do: 'expect_visible', target: 'css=#menu', timeout: 300 }], { keep_going: true });
  has('offpage: expect_visible fails on them and says where they are', out, /^FAILED 2 of 2/,
    /✗ expect_visible "Orders" — it is in the page but lies left of the page's left edge \(by \d+px\), where no scrolling brings it onto the screen/,
    /✗ expect_visible "css=#menu" — it is in the page but lies above the top of the page \(by \d+px\), where no scrolling brings it onto the screen/);
  out = await act([{ do: 'click', target: 'My account' }, { do: 'expect_visible', target: 'Orders' }, { do: 'click', target: 'Sections' }, { do: 'expect_visible', target: 'Business' }, { do: 'click', target: 'css=label[for=news]' }, { do: 'expect_text', value: 'newsletter true' }]);
  has('offpage: opened, they are visible and listed', out, /^PASSED 6\/6/, /\+ e\d+ link "Orders"/, /\+ e\d+ link "Business"/);
  has('shell: a box with a button\'s role around several links is listed with its links', out, /\+ e\d+ button "Business Science"/, /\+ e\d+ link "Science"/);
  out = await s.call('snapshot', {});
  has('shell: a link around one button stays one line', out, /e\d+ link "Blue lamp Compare"/);
  lacks('shell: …and its button gets no line of its own', out, 'button "Compare"');
  out = await act([{ do: 'click', target: 'My account' }, { do: 'expect_hidden', target: 'Orders' }, { do: 'click', target: 'Sections' }, { do: 'expect_hidden', target: 'Business' }]);
  has('offpage: closed again, they are hidden and said to be gone', out, /^PASSED 4\/4/, /- e\d+ link "Orders"/);
  // fixed to the screen above its top: the same at every scroll position
  out = await s.call('open', { url: `${base}/offpage-fixed` });
  // a box fixed above the screen is listed: the page may bring it back when it is scrolled (a header it hides while it
  // is scrolled down), and a listing that dropped it would say its lines are gone; expect_hidden judges it by the screen
  has('fixed: a fixed menu kept above the screen is listed (the page may show it when scrolled)', out, 'link "World"');
  has('fixed: the link a person reaches by scrolling is', out, /e\d+ link "Contact"/);
  out = await act([{ do: 'scroll', value: 'down 600' }]);
  has('fixed: the page is scrolled', out, /^PASSED 1\/1/);
  lacks('fixed: …and the fixed menu above the screen does not come into the listing then', out, /\+ e\d+ link "World"/, /\+ e\d+ link "Sport"/);
  out = await act([{ do: 'expect_hidden', target: 'World', timeout: 300 }, { do: 'expect_visible', target: 'Contact', timeout: 300 }], { keep_going: true });
  has('fixed: it is hidden while the page is scrolled; of two links of one name, the one a person reaches is visible', out, /^PASSED 2\/2/);
  r = await timed([{ do: 'expect_visible', target: 'css=a[href="/contact"]', timeout: 1000 }]);
  has('fixed: a selector whose first match lies outside the page and another on it is visible', r.out, /^PASSED 1\/1/);
  // a header the page hides while it is scrolled down is still on the page: never said to be gone, nor new when it is back
  await s.call('open', { url: `${base}/headroom` });
  out = await act([{ do: 'click', target: 'Save' }, { do: 'expect_text', value: 'saved' }]);
  has('headroom: the page is scrolled to the button', out, /^PASSED 2\/2/);
  lacks('headroom: the header it hid is not said to be gone', out, /^- e\d+ link "Home"/m, /^- e\d+ link "Help"/m);
  out = await act([{ do: 'scroll', value: 'top' }]);
  lacks('headroom: …nor new when it shows again', out, /^\+ e\d+ link "Home"/m);
  // a drawer that locks the page (the body fixed, moved up): the page above the old scroll position is not gone
  await s.call('open', { url: `${base}/locked` });
  out = await act([{ do: 'click', target: 'Filters' }, { do: 'expect_text', value: 'filters open' }]);
  has('locked: the drawer opens', out, /^PASSED 2\/2/, /\+ e\d+ button "Close filters"/);
  lacks('locked: the lines above the old scroll position are not said to be gone', out, /^- e\d+ button "Item 1"/m, 'more lines are gone');
  out = await act([{ do: 'click', target: 'Close filters' }, { do: 'expect_text', value: 'filters closed' }]);
  lacks('locked: …nor new when it closes', out, /^\+ e\d+ button "Item 1"/m);
  // a notice fixed above the screen that is taken out while expect_visible waits: no pass, and within the time asked
  await s.call('open', { url: `${base}/notice` });
  r = await timed([{ do: 'click', target: 'Notify' }, { do: 'expect_visible', target: 'Stored', timeout: 2000 }]);
  has('notice: a target outside the screen that leaves the page is not visible', r.out, /^FAILED at step 2\/2/);
  check('notice: …and the step keeps to its time', r.ms < 4000, `${r.ms}ms`);
  // …and one that leaves between two looks at it is never read as being on the page (five tries: the moment is short)
  await s.call('open', { url: `${base}/flicker` });
  let wrong = '';
  for (let i = 0; i < 5 && !wrong; i++) { out = await act([{ do: 'expect_visible', target: 'css=#nt', timeout: 800 }]); if (!/^FAILED at step 1\/1/.test(out)) wrong = out; }
  check('notice: a target above the screen that is taken out and put back is never visible', !wrong, wrong.slice(0, 300));
  // quantity widgets named like spinners, all there before the click: none is the action's loading indicator
  await s.call('open', { url: `${base}/qty` });
  out = await act([{ do: 'click', target: 'css=#add26' }, { do: 'expect_text', value: 'added 26' }]);
  has('qty: the add is clicked', out, /^PASSED 2\/2/);
  lacks('qty: widgets that were on the page before the click are not a stuck loading indicator', out, 'STUCK-LOADING');
}

// ---------------------------------------------------------------- 11b. what comes within the cut and was not there
{
  await s.call('open', { url: `${base}/tall2` });
  out = await act([{ do: 'click', target: 'Narrow' }, { do: 'expect_text', value: 'narrowed' }]);
  has('cut: a control hidden past the cut that a filter shows is new, with its ref', out, /^PASSED 2\/2/, /\+ e\d+ button "Show all"/);
  await s.call('open', { url: `${base}/tall2` });
  out = await act([{ do: 'click', target: 'Checkout' }, { do: 'expect_text', value: 'paying' }]);
  has('cut: the lines of a frame that came in are new, with refs', out, /^PASSED 2\/2/, /\+ +e\d+ textbox "Card number"/);
  has('cut: …the frame too', out, /\+ frame "Card"/);
  lacks('cut: …and they are not counted as come back', out, /lines came back within/);
  await s.call('open', { url: `${base}/tall2` });
  out = await act([{ do: 'click', target: 'More' }, { do: 'expect_text', value: 'more shown' }]);
  has('cut: a block above pushes lines past the cut', out, /^PASSED 2\/2/, /now stand past the 250-line cut, still on the page/);
  lacks('cut: …and a hidden file input among them is not said to be gone', out, /^- e\d+ .*Upload CV/m);
}

// ---------------------------------------------------------------- 11. lines pushed past the cut are not gone
{
  await s.call('open', { url: `${base}/tall` });
  out = await act([{ do: 'click', target: 'Menu' }, { do: 'expect_text', value: 'menu open' }]);
  has('cut: a menu that opens above the rows is said', out, /^PASSED 2\/2/, /\+ e\d+ link "Section 1"/, /\+ e\d+ link "Section 20"/);
  lacks('cut: the rows it pushed past the cut are not said to be gone', out, /^- e\d+ button "Row/m, 'more lines are gone');
  has('cut: …but that they stand past the cut now, still on the page', out, /… 20 lines of the previous listing now stand past the 250-line cut, still on the page/);
  out = await act([{ do: 'click', target: 'Menu' }, { do: 'expect_text', value: 'menu closed' }]);
  has('cut: the menu that closed is gone', out, /^PASSED 2\/2/, /- e\d+ link "Section 1"/);
  lacks('cut: the rows that came back within the cut are not said to be new', out, /^\+ e\d+ button "Row/m);
  has('cut: …but that they came back within it', out, /… 20 lines came back within the 250-line cut/);
  out = await act([{ do: 'click', target: 'Remove row 3' }, { do: 'expect_text', value: 'row 3 removed' }]);
  has('cut: a row taken out before the cut is still gone', out, /^PASSED 2\/2/, /- e\d+ button "Row 3"/);
  // what lies on top is listed after the cut: it comes and goes as lines, not as a count
  out = await act([{ do: 'click', target: 'Ask' }, { do: 'expect_text', value: 'asked' }]);
  has('cut: a dialog put at the end of a cut page is said, with refs', out, /^PASSED 2\/2/, /\+ e\d+ button "Yes"/, /\+ e\d+ button "No"/);
  lacks('cut: …and not counted as lines that came back', out, 'came back within');
  out = await act([{ do: 'click', target: 'Yes' }, { do: 'expect_text', value: 'answered' }]);
  has('cut: when it closes, it is gone', out, /^PASSED 2\/2/, /- e\d+ button "Yes"/);
  lacks('cut: …and not counted as lines past the cut', out, /stands? past the/);
  out = await act([{ do: 'click', target: 'Help' }, { do: 'expect_text', value: 'help open' }]);
  has('cut: a dialog of the page that opens is said', out, /^PASSED 2\/2/, /\+ e\d+ button "Close help"/, /\+ e\d+ link "Guide"/);
  lacks('cut: …though it was in the page, closed, past the cut', out, 'came back within');
  out = await act([{ do: 'click', target: 'Close help' }, { do: 'expect_text', value: 'help closed' }]);
  has('cut: …and that closes is gone', out, /^PASSED 2\/2/, /- e\d+ button "Close help"/);
  // a filter that leaves a few rows and adds a control after them: the new control is new, not "came back"
  out = await act([{ do: 'click', target: 'Filter' }, { do: 'expect_text', value: 'filtered' }]);
  has('cut: a control a filter put after the rows it left is said to be new', out, /^PASSED 2\/2/, /\+ e\d+ button "Clear filter"/);
  // the status line at the end of the page lay past the cut, with another text: counted, not said to be new
  has('cut: …and only the status line, which lay past the cut, is counted', out, /… 1 line came back within the 250-line cut/);
}

// ---------------------------------------------------------------- 13. a part of a label over its radio button
{
  out = await s.call('open', { url: `${base}/cards` });
  const cyc = refOf(out, /(e\d+) radio "Cycle"/);
  r = await timed([{ do: 'check', target: cyc }, { do: 'expect_text', value: 'layer cycle' }]);
  has('cards: check on a radio under a part of its own label goes through the label', r.out, /^PASSED 2\/2/, 'checked the label that lies over its radio button');
  check('cards: …at once, with no wait for the radio to be uncovered', r.ms < 2500, `${r.ms}ms`);
  r = await timed([{ do: 'check', target: 'css=#terms', timeout: 1500 }]);
  has('cards: a link inside the label over a checkbox is not followed: the step fails', r.out, /^FAILED at step 1\/1/);
  lacks('cards: …and does not say it went through the label', r.out, 'the label that lies over');
  out = await act([{ do: 'expect_no_text', value: 'followed' }, { do: 'expect_no_text', value: 'terms true' }]);
  has('cards: …and nothing was followed or checked', out, /^PASSED 2\/2/);
}

// ---------------------------------------------------------------- 14. a within that names an element
{
  await s.call('open', { url: `${base}/hdr` });
  out = await act([{ do: 'click', target: 'Menu', within: 'header' }, { do: 'expect_visible', target: 'Docs', within: 'header' }, { do: 'expect_text', value: 'Home', within: 'header' }]);
  has('within: "header" that no part of the page shows is the <header> element', out, /^PASSED 3\/3/, 'taken as the <header> element');
  await s.call('flow', { action: 'save', name: 'hdr' });
  out = await s.call('flow', { action: 'export', name: 'hdr' });
  has('within: …recorded as the element', out, /locator\(["']header["']\)/);
  lacks('within: …not as the text', out, /hasText: ["']header["']/);
  out = await act([{ do: 'click', target: 'Home', within: 'Guides', timeout: 800 }]);
  has('within: a miss says how the container was read and what lies outside it', out, /^FAILED at step 1\/1/, /read as the row, card or section that shows that text: \d+ shown/, /1 visible match outside it/);
  out = await act([{ do: 'click', target: 'Docs', within: 'Nowhere at all', timeout: 800 }]);
  has('within: …and when nothing shows the text, it says so', out, /^FAILED at step 1\/1/, 'nothing shows that text');
  await s.call('open', { url: `${base}/hdr-text` });
  out = await act([{ do: 'click', target: 'Reset', within: 'header' }, { do: 'expect_text', value: 'reset' }]);
  has('within: a part of the page that shows the word is read as the text, as before', out, /^PASSED 2\/2/);
  lacks('within: …and not as the element', out, 'taken as the <header>');
}

// ---------------------------------------------------------------- 16. a bot check page that finishes by itself
{
  r = { t: Date.now() };
  out = await s.call('open', { url: `${base}/guard` });
  has('guard: a bot check page that lets the browser on is waited for, and the site\'s page is listed', out, 'title: Questions', 'How to wait for a list', /bot check page \("Just a moment\.\.\."\) was shown and finished by itself after \d+(\.\d)?s: nothing on it was touched/);
  lacks('guard: …and it is not called the page', out, 'this is not the site\'s own page');
  out = await s.call('open', { url: `${base}/guard-stuck` });
  has('guard: one that stays is said to stay, after a bounded wait', out, 'this is not the site\'s own page', /still shown after 8s of waiting/);
  has('guard: …with the browser the session runs in, and the one a site may treat differently', out, 'This session runs in the bundled Chromium', 'FASTQA_CHROME=chrome');
  r = await timedCall('open', { url: `${base}/guard-stuck`, cookies: 'reject' });
  has('guard: a cookie banner is not looked for on a bot check page, and the line says why', r.out, /cookies "reject" — not looked for: the page is a bot check page/);
  lacks('guard: …so it is not said that the site has none', r.out, 'no cookie banner found');
  check('guard: …and its wait is not spent', r.ms < 9500, `${r.ms}ms`);
  r = await timed([{ do: 'goto', value: `${base}/named` }]);
  check('guard: a page that is no bot check is not waited for', r.ms < 2500, `${r.ms}ms`);
}

// ---------------------------------------------------------------- 17. a text that is only a name
{
  await s.call('open', { url: `${base}/named` });
  out = await act([{ do: 'expect_text', value: 'The Milkmaid', timeout: 800 }]);
  has('named: a text that is only the name of a picture link fails, and says whose name it is', out, /^FAILED at step 1\/1/, 'not shown as text', /link "The Milkmaid" \(e\d+\)/, 'expect_visible');
  out = await act([{ do: 'expect_text', value: 'Close panel', timeout: 800 }]);
  has('named: …and a button named by its label', out, /^FAILED at step 1\/1/, /button "Close panel" \(e\d+\)/);
  out = await act([{ do: 'expect_text', value: 'Nothing like it', timeout: 800 }]);
  lacks('named: a text that is nowhere is not said to be a name', out, 'not shown as text');
}

// ---------------------------------------------------------------- 18. an error thrown in another site's script
{
  out = await s.call('open', { url: `${base}/third-js` });
  has('script error: one thrown in another site\'s script names that site', out, /LOW JS-EXCEPTION Uncaught exception: No slots found in \/ads\.js \(in a script of another site: localhost:\d+\)/);
  out = await s.call('open', { url: `${base}/own-js` });
  has('script error: one thrown in the site\'s own script', out, /MEDIUM JS-EXCEPTION Uncaught exception: No slots found in \/own\.js/);
  lacks('script error: …says no other site', out, 'another site');
}

// ---------------------------------------------------------------- 19. a snapshot whose root is a frame
{
  await s.call('open', { url: `${base}/consent` });
  out = await s.call('snapshot', { root: 'iframe#cmpf' });
  has('frame root: a root that is a frame lists the frame', out, /e\d+ button "Reject all"/, /e\d+ button "Accept all"/);
  out = await s.call('snapshot', { root: '#cmp' });
  has('frame root: …and so does a root that holds it', out, /e\d+ button "Reject all"/);
  out = await s.call('snapshot', { root: 'main' });
  lacks('frame root: a root without it does not', out, 'Reject all');
  const reject = refOf(await s.call('snapshot', { root: 'iframe#cmpf' }), /(e\d+) button "Reject all"/);
  out = await act([{ do: 'click', target: reject }]);
  has('frame root: …and its refs work', out, /^PASSED 1\/1/);
}

// ---------------------------------------------------------------- 20. a field the pointer cannot get to
{
  const REACH = 'the pointer could not have reached it';
  await s.call('open', { url: `${base}/reach?on=dialog` });
  out = await act([{ do: 'fill', target: 'css=#q', value: 'lamp' }, { do: 'expect_text', value: 'typed lamp' }]);
  has('reach: a field under a dialog that does not hold it is filled, and the step says the pointer could not get there', out, /^PASSED 2\/2/, REACH, 'under the dialog "Privacy choices"', 'set without a click');
  out = await act([{ do: 'select', target: 'css=#o', value: 'Oldest' }, { do: 'expect_text', value: 'order Oldest' }]);
  has('reach: …and so does a choice from a list there', out, /^PASSED 2\/2/, REACH, 'chosen without a click');
  out = await act([{ do: 'fill', target: 'css=#mail', value: 'a@b.test' }, { do: 'expect_text', value: 'mail a@b.test' }]);
  has('reach: a field inside the open dialog is filled', out, /^PASSED 2\/2/);
  lacks('reach: …with nothing said', out, REACH);
  await s.call('open', { url: `${base}/reach?on=layer` });
  out = await act([{ do: 'fill', target: 'css=#q', value: 'desk' }, { do: 'expect_text', value: 'typed desk' }]);
  has('reach: a field under a plain layer names the layer', out, /^PASSED 2\/2/, REACH, '<div class="veil">');
  await s.call('open', { url: `${base}/reach` });
  out = await act([{ do: 'fill', target: 'css=#late', value: 'x' }, { do: 'expect_text', value: 'late x' }]);
  has('reach: a field in a box fixed below the screen says where it is', out, /^PASSED 2\/2/, REACH, /outside the screen/);
  out = await act([{ do: 'fill', target: 'css=#q', value: 'a' }, { do: 'fill', target: 'css=#city', value: 'Leeds' }, { do: 'fill', target: 'css=#code', value: '12' }, { do: 'fill', target: 'css=#note', value: 'n' }, { do: 'select', target: 'css=#o', value: 'Oldest' }, { do: 'expect_text', value: 'order Oldest' }]);
  has('reach: a plain field, one under its own label, one partly under an icon, one under a layer that takes no pointer, a list', out, /^PASSED 6\/6/);
  lacks('reach: …say nothing', out, REACH);
}

// ---------------------------------------------------------------- 21. a match that is one of several
{
  await s.call('open', { url: `${base}/works` });
  out = await act([{ do: 'expect_text', value: '/c\\. 16[56]\\d/' }]);
  has('witness: a pattern that several lines match says so, and names the next ones', out, /^PASSED 1\/1/, 'matched "Johannes Vermeer, c. 1660" (the first of 5 lines that match; also "The Little Street, c. 1658", "Woman Reading a Letter, c. 1663", …)');
  out = await act([{ do: 'expect_text', value: '/Room \\d/' }, { do: 'expect_text', value: '/c\\. 16\\d\\d/', within: 'The Love Letter' }, { do: 'expect_text', value: '/c\\. 16\\d\\d/', target: 'css=h1 + p' }]);
  has('witness: a pattern that one line matches, on the page, in a container or in a target, says only that', out, /^PASSED 3\/3/, 'matched "Room 2.30"', 'matched "The Love Letter, c. 1669"', 'matched "Johannes Vermeer, c. 1660"');
  lacks('witness: …and nothing of others', out, 'lines that match');
  out = await act([{ do: 'expect_text', value: 'c. 16' }, { do: 'expect_text', value: 'Room 2.30' }]);
  has('witness: a plain text shown in several places says how many', out, /^PASSED 2\/2/, /✓ expect_text "c\. 16" — shown 5 times on the page/);
  lacks('witness: …and one shown once says nothing', out, /"Room 2\.30" — /);
}

// ---------------------------------------------------------------- 22. the first of several matches
{
  await s.call('open', { url: `${base}/twins` });
  out = await act([{ do: 'expect_enabled', target: 'From' }]);
  has('several: a check on the first of two fields of one name says so, and that the other is disabled', out, /^PASSED 1\/1/, /✓ expect_enabled "From" \(the first of 2 matches, enabled; e\d+ is disabled\)/);
  out = await act([{ do: 'fill', target: 'From', value: 'Leeds' }, { do: 'expect_text', value: 'from Leeds' }]);
  has('several: …and so does a fill', out, /^PASSED 2\/2/, /✓ fill "From" "Leeds" \(the first of 2 matches, enabled; e\d+ is disabled\)/);
  out = await act([{ do: 'click', target: 'Home' }, { do: 'expect_text', value: 'home top' }]);
  has('several: a click on the first of two links of one name says so', out, /^PASSED 2\/2/, /✓ click "Home" \(the first of 2 matches; the other: e\d+\)/);
  out = await act([{ do: 'click', target: 'Save' }, { do: 'expect_visible', target: 'css=#a' }]);
  has('several: a target that is there once says nothing', out, /^PASSED 2\/2/);
  lacks('several: …of matches', out, 'matches');
}

// ---------------------------------------------------------------- 23. a failed call that the page sent again
{
  await s.call('open', { url: `${base}/retry` });
  out = await act([{ do: 'click', target: 'Load details' }, { do: 'expect_text', value: 'loaded' }]);
  has('sent again: a call that failed and was answered when the page sent it again says so in its finding', out, /NET-5XX GET \/api\/flaky[^\n]* · sent again \d+(ms|(\.\d)?s) later and answered 200/);
  out = await act([{ do: 'click', target: 'Load prices' }, { do: 'expect_text', value: 'gave up' }]);
  has('sent again: one that failed again says that', out, /NET-5XX GET \/api\/down [^\n]* · sent again \d+(ms|(\.\d)?s) later and answered 503/);
  out = await act([{ do: 'click', target: 'Load notes' }, { do: 'expect_text', value: 'gave up' }]);
  has('sent again: one the page sent once', out, /NET-5XX GET \/api\/down-once/);
  lacks('sent again: …says nothing of another try', out, /down-once[^\n]*sent again/);
}

// ---------------------------------------------------------------- 24. a network check on a call to another site
{
  await s.call('open', { url: `${base}/cross` });
  out = await act([{ do: 'click', target: 'Load map' }, { do: 'expect_text', value: 'tiles 200' }, { do: 'expect_request', target: '/far/', value: '2xx' }]);
  has('cross: a call to another site that the click made and that was answered 200 passes a 2xx check', out, /^PASSED 3\/3/);
  out = await act([{ do: 'click', target: 'Load bad map' }, { do: 'expect_text', value: 'tiles 500' }, { do: 'expect_request', target: 'GET /far-bad/', value: '500' }]);
  has('cross: …one answered 500 passes a check for 500', out, /^PASSED 3\/3/);
  out = await act([{ do: 'click', target: 'Load bad map' }, { do: 'expect_text', value: 'tiles 500' }, { do: 'expect_request', target: '/far-bad/', value: '2xx', timeout: 1000 }]);
  has('cross: …and fails a 2xx check, with its status', out, /^FAILED at step 3\/3/, /status not 2xx: 500 GET/);
  out = await act([{ do: 'click', target: 'Load map' }, { do: 'expect_text', value: 'tiles 200' }, { do: 'click', target: 'Other' }, { do: 'expect_text', value: 'nothing called' }, { do: 'expect_request', target: '/far/', value: '2xx', timeout: 1000 }]);
  has('cross: a call of an earlier step is not counted for the latest one, and the failure says that', out, /^FAILED at step 5\/5/, /seen, but before the latest action \(click "Other"\)/, '200 GET');
  lacks('cross: …not that its status was wrong', out, 'status not 2xx');
  out = await act([{ do: 'click', target: 'Load map' }, { do: 'expect_text', value: 'tiles 200' }, { do: 'click', target: 'Other' }, { do: 'expect_request', target: '/far/', value: '2xx', scope: 'batch' }]);
  has('cross: …and scope batch counts it', out, /^PASSED 4\/4/);
}

// ---------------------------------------------------------------- 25. a radio button or box drawn by its label, under something else
{
  await s.call('open', { url: `${base}/radios` });
  r = await timed([{ do: 'click', target: 'css=#arr' }, { do: 'expect_text', value: 'type arr' }]);
  has('own label: a radio button that lies under the label of another one is clicked through its own label, and the step says so', r.out, /^PASSED 2\/2/, /clicked its label "Arrivals": the radio button itself lies under <label for="dep">/);
  check('own label: …without waiting for it to be uncovered', r.ms < 2500, `${r.ms}ms`);
  out = await act([{ do: 'check', target: 'css=#terms' }, { do: 'expect_text', value: 'terms true' }, { do: 'uncheck', target: 'css=#terms' }, { do: 'expect_text', value: 'terms false' }]);
  has('own label: a box is checked and unchecked the same way', out, /^PASSED 4\/4/, /checked its label "Terms": the checkbox itself lies under <label for="news">/, /unchecked its label "Terms"/);
  out = await act([{ do: 'check', target: 'css=#gift' }, { do: 'expect_text', value: 'gift true' }]);
  has('own label: a box under something that is no label, with its label beside it', out, /^PASSED 2\/2/, /checked its label "Gift wrap": the checkbox itself lies under <span class="tag">/);
  out = await act([{ do: 'click', target: 'css=#dep' }, { do: 'expect_text', value: 'type dep' }]);
  has('own label: one under its own label is clicked as before', out, /^PASSED 2\/2/, 'clicked the label that lies over its radio button');
  lacks('own label: …with nothing said of another label', out, 'itself lies under');
  out = await act([{ do: 'click', target: 'css=#plain', timeout: 1000 }]);
  has('own label: a button under something else has no label to take the click, and fails as covered', out, /^FAILED at step 1\/1/, 'is covered by <span class="lid">');
  await s.call('open', { url: `${base}/radios?on=layer` });
  out = await act([{ do: 'click', target: 'css=#arr', timeout: 1000 }]);
  has('own label: a radio button whose label is covered too is not clicked', out, /^FAILED at step 1\/1/, /is covered by <div class="veil">/);
  lacks('own label: …and nothing is said of a label', out, 'clicked its label');
}

// ---------------------------------------------------------------- 26. a visible element says where it is
{
  await s.call('open', { url: `${base}/high` });
  out = await act([{ do: 'expect_visible', target: 'css=h1' }, { do: 'expect_visible', target: 'css=#foot' }, { do: 'expect_visible', target: 'css=#side' }], { keep_going: true });
  has('where: a visible element on the screen says so', out, /^PASSED 3\/3/, /✓ expect_visible "css=h1" — on the screen/);
  has('where: one further down says how far below the screen it is', out, /✓ expect_visible "css=#foot" — \d+px below the screen: a person scrolls to see it/);
  has('where: one to the right says that', out, /✓ expect_visible "css=#side" — \d+px right of the screen: a person scrolls to see it/);
  out = await act([{ do: 'click', target: 'To the foot' }, { do: 'expect_visible', target: 'css=h1' }, { do: 'expect_visible', target: 'css=#foot' }]);
  has('where: after the page is scrolled, the one at the top is above the screen and the one at the foot is on it', out, /^PASSED 3\/3/, /✓ expect_visible "css=h1" — \d+px above the screen/, /✓ expect_visible "css=#foot" — on the screen/);
}

// ---------------------------------------------------------------- 27. a click on a choice that was chosen already
{
  const WAS = 'it was already selected before the click';
  await s.call('open', { url: `${base}/sorts` });
  out = await act([{ do: 'click', target: 'role=option[name="Newest"]' }, { do: 'expect_text', value: 'picked newest' }]);
  has('chosen: a click on the option that is selected says it was', out, /^PASSED 2\/2/, WAS);
  out = await act([{ do: 'click', target: 'role=tab[name="Talks"]' }, { do: 'click', target: 'Daily' }, { do: 'expect_text', value: 'daily' }]);
  check('chosen: …and so does one on the selected tab and on the checked radio button', out.split(WAS).length === 3, out.slice(0, 400));
  out = await act([{ do: 'click', target: 'role=option[name="Oldest"]' }, { do: 'click', target: 'role=tab[name="Playlists"]' }, { do: 'click', target: 'Weekly' }, { do: 'click', target: 'Bold' }, { do: 'expect_text', value: 'bold' }]);
  has('chosen: one that was not selected, and a button that is pressed (a click releases it)', out, /^PASSED 5\/5/);
  lacks('chosen: …say nothing', out, WAS);
}

// ---------------------------------------------------------------- 15. a role= selector in two rows, on a live step
{
  await s.call('open', { url: `${base}/langs` });
  out = await act([{ do: 'click', target: 'role=link[name=/^Deutsch/]' }]);
  has('role rows: a live step is refused with the refs to choose from', out, /^FAILED at step 1\/1/, 'different rows or cards', /e\d+/, 'Use within or a ref');
  lacks('role rows: …and is not told to re-record what it never recorded', out, 'Re-record');
}

await s.close();

// ---------------------------------------------------------------- 12. FASTQA_AUTO_LINES=off: as before
{
  const old = await connect({ prefix: 'fq-patterns-off-', env: { FASTQA_AUTO_LINES: 'off' } });
  out = await old.call('open', { url: `${base}/long` });
  has('long: with FASTQA_AUTO_LINES=off a page under 250 lines is listed in full', out, 'button "Item 120"');
  lacks('long: …with no cut', out, 'outside the screen');
  await old.close();
}

app.close();
process.exit(done() ? 1 : 0);
