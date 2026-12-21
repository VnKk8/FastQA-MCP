// What a step says is what happened: a dialog's fate, a selector that cannot be parsed, text over a line break, the value
// of a control that is not a text field, a target found only by a loose match, the right mouse button, a value a step
// does not use, a goto to the page that is already open, a line of text in pieces, expect_text with no value, targets
// written as a regex, a listing line or an element name, a label under its own checkbox. End to end over MCP; the
// exported spec is run as well.
import http from 'node:http';
import { writeFileSync } from 'node:fs';
import { exec } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';
import { connect, suite } from './lib.mjs';

const { has, lacks, check, done } = suite('steps-truth');

const html = (title, body, script = '', style = '') => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title><style>body{margin:0;padding:20px}${style}</style></head><body>${body}<p role="status" id="st"></p><script>const st = document.getElementById('st'); const say = (t) => { st.textContent = t; };${script}</script></body></html>`;

const pages = {
  // native dialogs: a prompt and a confirm
  '/dialogs': () => html('Dialogs', `<button type="button" onclick="const v = prompt('Enter a value'); say(v === null ? 'no value' : 'got ' + v.length + ' chars')">Ask value</button>
<button type="button" onclick="say(confirm('Remove this row?') ? 'removed' : 'kept')">Remove row</button>`),
  // a few elements for selectors to look for
  '/plain': () => html('Plain', '<div class="b">Box</div><label>Name <input name="n"></label><section class="card"><button type="button">Go</button></section>'),
  // text over a line break, non-breaking spaces and a tab
  '/text': () => html('Text', `<div class="cart">Shopping cart<br>(1)</div>
<p class="price">Total:&nbsp;&nbsp;10&nbsp;EUR</p>
<pre class="qty">Qty:\t2</pre>
<section class="box"><h2>Basket</h2><p>Shopping cart<br>(1)</p></section>`),
  // controls whose value is not text: checkbox, radio, switches, a progress bar that fills up, progress, meter; a field
  // and a select; an element that is no field at all
  '/value': () => html('Value', `<label><input type="checkbox" id="agree" checked> Agree</label>
<label><input type="radio" name="plan" value="a"> Plan A</label>
<button type="button" role="switch" aria-checked="false" aria-label="Dark mode" onclick="this.setAttribute('aria-checked', this.getAttribute('aria-checked') === 'true' ? 'false' : 'true')">Dark</button>
<div role="switch" aria-checked="true" tabindex="0">Night mode</div>
<div role="progressbar" id="bar" aria-label="Upload" aria-valuemin="0" aria-valuemax="100" aria-valuenow="40" style="width:200px;height:10px;background:#ccc"></div>
<label for="pg">Download</label><progress id="pg" value="70" max="100"></progress>
<meter id="disk" aria-label="Disk" value="0.6">60%</meter>
<label>Size <select><option>S</option><option selected>M</option></select></label>
<label>Name <input value="Ann"></label>
<div contenteditable="true" aria-label="Notes">Call back<br>tomorrow</div>
<p class="total">Total: 10</p>
<div class="cart">Shopping cart<br>(1)</div>
<div id="row" oncontextmenu="event.preventDefault(); say('menu for row')">Row 3</div>`,
  "setTimeout(() => document.getElementById('bar').setAttribute('aria-valuenow', '100'), 400);"),
  // targets that only a loose match finds
  // a word that is the whole text of one element in another letter case (a filter option the page shows capitalised),
  // beside controls whose names only contain it, one of them inside a longer word and first in the document
  '/near': () => html('Near', `<p><button type="button" onclick="say('whiteboard added')">Add "Whiteboard" to basket</button> <a href="#desk" onclick="say('desk opened'); return false">Desk, white, 70 cm</a></p>
<ul><li><label class="opt"><input type="checkbox" class="vh" onchange="say('filter white ' + this.checked)"><span class="cap">white</span> <span>51</span></label></li>
<li><label class="opt"><input type="checkbox" class="vh" onchange="say('filter green ' + this.checked)"><span class="cap">green</span> <span>17</span></label></li></ul>
<p><button type="button" onclick="say('now')">Add to basket now</button> <button type="button" onclick="say('plain')">Add to basket</button></p>
<p><label>Confirm email <input name="c"></label> <label>Email <input name="e"></label></p>
<p><button type="button" onclick="say('chalk added')">Add Chalkboard to basket</button> <a href="#chalk" onclick="say('chalk page'); return false">Board with chalk</a></p>
<p><button type="button" onclick="say('taste gedrückt')">Türöffnende Taste</button> <a href="#tuer" onclick="say('tür offen'); return false">Tür öffnen</a></p>`,
  '', '.cap{text-transform:capitalize}.vh{position:absolute;opacity:0;width:1px;height:1px}.opt{display:inline-block;padding:4px}'),
  // lines of a page: a heading after a menu, a line in pieces, a line that starts with a word a check must not miss
  '/lines': () => html('Lines', '<nav><a href="#home">Home</a> <a href="#deals">Deals</a></nav><h1>12 items for "desk"</h1><p>Total: <b>$</b>46</p><div id="box"><div>Error: card declined</div><p>Status <span>ready</span></p></div><ul><li>First</li><li>Second</li></ul>'),
  // kinds of control: a select and a field without a name, several buttons, one of them in a card
  '/kinds': () => html('Kinds', '<p><select onchange="say(\'sorted \' + this.value)"><option>Default order</option><option>Price low to high</option></select></p><p><button type="button" onclick="say(\'apply done\')">Apply</button> <button type="button" onclick="say(\'reset done\')">Reset</button></p><p><input name="q" oninput="say(\'typed \' + this.value)"></p><section class="card"><h2>Alpha</h2><button type="button" onclick="say(\'alpha go\')">Go</button></section>'),
  // …where a control has the word as its name, and where only a control named so in another letter case does
  '/kinds-named': () => html('Kinds named', '<p><button type="button" onclick="say(\'named pressed\')">button</button> <button type="button" onclick="say(\'other pressed\')">Other</button></p><p><span role="switch" aria-checked="false" tabindex="0" aria-label="Wifi">off</span> <span role="switch" aria-checked="true" tabindex="0" aria-label="Sound">on</span> <button type="button" onclick="say(\'switch pressed\')">Switch</button></p>'),
  '/loose': () => html('Loose', '<button type="button" aria-label="Open chat" onclick="say(\'chat open\')">…</button> <button type="button" onclick="say(\'saved\')">Save</button> <label>Email address <input name="mail"></label>'),
  // the right mouse button: a row with a menu of its own, plain text, a button that only listens, one that asks first,
  // and a bobbing one with a menu of its own
  '/menu': () => html('Menu', `<div id="row" oncontextmenu="event.preventDefault(); say('menu for row')">Row 3</div>
<p>Plain text</p>
<button type="button" onclick="say('left click')" oncontextmenu="say('context seen')">Item</button>
<button type="button" onclick="say('left click')" oncontextmenu="event.preventDefault(); say(confirm('Delete row?') ? 'deleted' : 'not deleted')">Danger</button>
<p><button type="button" class="lift" oncontextmenu="event.preventDefault(); say('moving menu')">Moving item</button></p>
<label><input type="checkbox" onchange="say('checked ' + this.checked)"> Remember me</label>`, '',
  '@keyframes lift{from{transform:translateY(0)}to{transform:translateY(-5px)}}.lift{display:inline-block;animation:lift .4s ease-in-out infinite alternate}'),
  // A1: one line in pieces (inline elements, neighbouring text nodes) and blocks side by side, a shadow root with a slot
  '/reading': () => html('Reading', `<p id="cart">Shopping Cart (<span>3</span>)</p>
<p class="total">Total: <b>$</b><span>46</span>.00</p>
<p><b>S</b>aved</p>
<p id="price"></p>
<div class="blocks"><div>alpha</div><div>beta</div></div>
<p>gamma<br>delta</p>
<table><tr><td>epsilon</td><td>zeta</td></tr><tr><td><div>upper</div><div>lower</div></td><td>omega</td></tr></table>
<ul><li>eta</li><li>theta</li></ul>
<div style="display:flex"><span>iota</span><span>kappa</span></div>
<div style="display:grid"><span>lambda</span><span>mu</span></div>
<div class="pair">Size<div>small</div><div>large</div></div>
<p style="opacity:0">faded words here</p>
<label>Note <input value="typed words here"></label>
<price-tag>9.99</price-tag>`,
  `document.getElementById('price').append('$', '12.50');
document.querySelector('price-tag').attachShadow({ mode: 'open' }).innerHTML = 'Price: <b>€</b><slot></slot>';`),
  // A4: a regular expression, a line copied from the listing, a bare element name
  '/targets': () => html('Targets', `<label>Kind <select><option>desk</option><option>lamp</option></select></label>
<button type="button" onclick="say('lamp clicked')">Lamp 40W</button>
<label>E-mail address <input name="mail"></label>
<ul><li>Desk <button type="button">Remove desk</button></li><li>Lamp <button type="button">Remove lamp</button></li></ul>
<nav><button type="button" aria-expanded="true" onclick="say('products open')">Products</button> <a href="#help" onclick="say('help link')">Help</a></nav>
<button type="button" onclick="say('literal')">link "Help"</button>
<main><h1>Catalogue</h1><p>Desks and lamps.</p></main>
<some-widget style="display:block;width:200px;height:40px;background:#eee">widget</some-widget>
<p style="margin-top:1500px"><a href="#store">Main street store</a></p>`),
  // A5: a filter list whose checkboxes are transparent and lie over their labels, in both label forms; a tile whose
  // overlay belongs to it; and a label that something foreign lies over
  '/filters': () => html('Filters', `<ul class="filters">
<li><label class="f"><input type="checkbox" name="green" onchange="say('green ' + this.checked)"><span>green</span> <span>(12)</span></label></li>
<li><span class="f"><input type="checkbox" id="blue" name="blue" onchange="say('blue ' + this.checked)"><label for="blue"><span>blue</span> <span>(4)</span></label></span></li>
<li><div class="tile" onclick="say('tile clicked')"><span>orange</span></div></li>
<li><span class="f"><label><span>red</span> <span>(2)</span></label><span class="promo">Sale</span></span></li>
<li><span class="g"><input type="checkbox" id="grey" onchange="say('grey ' + this.checked)"><label for="grey">grey</label></span></li>
</ul>`, '', '.f{position:relative;display:inline-block;padding:6px 12px}.f input{position:absolute;inset:0;width:100%;height:100%;margin:0;opacity:0;cursor:pointer}' +
  '.g{position:relative;display:inline-block;padding:6px 12px}.g label{position:absolute;inset:0}' +
  '.tile{position:relative;display:inline-block;padding:6px 12px}.tile::after{content:"";position:absolute;inset:0}.promo{position:absolute;inset:0;background:rgba(255,255,255,.01)}'),
  // B3, B4: a tall page with a fixed header that a scroll listener moves off the screen while the page goes down and
  // brings back when it goes up, a list and a strip that scroll on their own, and a wheel listener of the page
  '/scrolling': () => html('Scrolling', `<header id="top" style="position:fixed;top:0;left:0;right:0;height:50px;background:#fff"><button type="button" onclick="say('search opened')">Search</button></header>
<div style="height:60px"></div>
<div id="panel" aria-label="Messages" style="height:200px;width:300px;overflow:auto">${Array.from({ length: 50 }, (_, i) => `<p>Message ${i + 1}</p>`).join('')}</div>
<div id="strip" aria-label="Strip" style="width:300px;overflow-x:auto;white-space:nowrap">${'<span style="display:inline-block;width:200px">tile</span>'.repeat(10)}</div>
<div style="height:3000px">long part</div>`,
  `let last = scrollY; const hdr = document.getElementById('top');
addEventListener('scroll', () => { const y = scrollY; if (y > last && y > 50) hdr.style.transform = 'translateY(-150%)'; else if (y < last) hdr.style.transform = 'none'; last = y; });
addEventListener('wheel', () => { document.body.dataset.wheel = 'seen'; say('wheel seen'); }, { passive: true });`),
  // an app that routes by the part after #, with a state that a fresh load forgets, and a load counter
  '/spa': () => html('App',`<p id="view"></p><button type="button" onclick="window.state = 'filtered'; render()">Apply filter</button>`,
    `const loads = Number(sessionStorage.loads || 0) + 1; sessionStorage.loads = loads; window.state = 'fresh';
function render() { document.getElementById('view').textContent = 'route ' + (location.hash || 'none') + ' state ' + window.state + ' load ' + loads; }
addEventListener('hashchange', render); render();`),
};

const app = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  const body = pages[u.pathname]?.();
  res.writeHead(body ? 200 : 404, { 'content-type': 'text/html', 'content-length': Buffer.byteLength(body ?? '') });
  res.end(body ?? '');
});
await new Promise((r) => app.listen(0, '127.0.0.1', r));
app.keepAliveTimeout = 120_000; // some steps here wait over 5 s; see bench/motion.mjs
const base = `http://127.0.0.1:${app.address().port}`;

const s = await connect({ prefix: 'fq-truth-' });
const act = (steps, extra = {}) => s.call('act', { steps, ...extra });
/** the result and how long the call took */
const timed = async (steps) => { const t = Date.now(); const out = await act(steps); return { out, ms: Date.now() - t }; };
let out;

// ---------------------------------------------------------------- 1. a dialog's fate, said once and truthfully
{
  await s.call('open', { url: `${base}/dialogs` });
  out = await act([{ do: 'dialog', value: 'accept:Quokka-42' }, { do: 'click', target: 'Ask value' }, { do: 'expect_text', value: 'got 9 chars' }]);
  has('dialog: an accepted prompt is said to be accepted, apart from its message', out, /^PASSED 3\/3/, '↳ prompt "Enter a value" was accepted as armed');
  lacks('dialog: an accepted prompt is never called dismissed, and the answer never shows', out, 'was dismissed', '(accepted as armed)', 'Quokka-42');

  out = await act([{ do: 'dialog', value: 'dismiss' }, { do: 'click', target: 'Remove row' }, { do: 'expect_text', value: 'kept' }]);
  has('dialog: a dismissed armed confirm says so', out, /^PASSED 3\/3/, '↳ confirm "Remove this row?" was dismissed as armed');
  lacks('dialog: its message is the page\'s alone', out, '(dismissed as armed)');

  out = await act([{ do: 'click', target: 'Remove row' }, { do: 'expect_text', value: 'kept' }]);
  has('dialog: an unarmed confirm is dismissed, as before', out, /^PASSED 2\/2/, /↳ confirm "Remove this row\?" was dismissed(\n|$| ·)/);

  out = await act([{ do: 'dialog', value: 'accept', target: 'Delete everything' }, { do: 'click', target: 'Remove row' }]);
  has('dialog: another dialog than the armed one is dismissed, and the line says why', out, /^FAILED at step 2\/2/, '↳ confirm "Remove this row?" was dismissed: not the expected dialog');
  lacks('dialog: FastQA\'s words are not inside the page\'s message', out, '(dismissed: not the expected dialog)');
}

// ---------------------------------------------------------------- 2. a selector that cannot be parsed fails at once
{
  await s.call('open', { url: `${base}/plain` });
  const cases = [
    ['click', [{ do: 'click', target: "css=[data-x='a'], css=.b" }]],
    ['fill', [{ do: 'fill', target: 'css=input[', value: 'x' }]],
    ['expect_visible', [{ do: 'expect_visible', target: 'xpath=//*[' }]],
    ['expect_text with a target', [{ do: 'expect_text', target: 'css=div[', value: 'Box' }]],
    ['within of a click', [{ do: 'click', target: 'Go', within: 'css=section[' }]],
    ['within of expect_text', [{ do: 'expect_text', value: 'Go', within: 'css=section[' }]],
    ['expect_count', [{ do: 'expect_count', target: 'css=div[', value: '1' }]],
  ];
  for (const [name, steps] of cases) {
    const r = await timed(steps);
    has(`invalid selector: ${name} says the selector is invalid`, r.out, /^FAILED at step 1\/1/, /invalid selector/);
    lacks(`invalid selector: ${name} is not reported as "no element matches"`, r.out, 'No visible element matches', 'no container shows', 'count is');
    check(`invalid selector: ${name} fails at once, not after the timeout`, r.ms < 2500, `${r.ms}ms\n${r.out}`);
  }
  const r = await timed([{ do: 'click', target: "css=[data-x='a'], css=.b" }]);
  has('invalid selector: the parser\'s reason is given in a few words', r.out, /invalid selector "css=\[data-x='a'\], css=\.b": [^\n]{3,90}\n/);
  const within = await timed([{ do: 'click', target: 'Go', within: 'css=section[' }]);
  has('invalid selector: a bad within is named as the within', within.out, /invalid selector in within "css=section\["/);
  const none = await timed([{ do: 'expect_visible', target: 'css=.nothing', timeout: 800 }]);
  has('a valid selector that matches nothing still waits and says so', none.out, /^FAILED at step 1\/1/, 'No visible element matches "css=.nothing"');
  check('…after its timeout', none.ms >= 800, `${none.ms}ms`);
}

// ---------------------------------------------------------------- 3. text over a line break, a tab, non-breaking spaces
{
  await s.call('open', { url: `${base}/text` });
  out = await act([
    { do: 'expect_text', target: 'css=.cart', value: 'Shopping cart (1)' },
    { do: 'expect_text', value: 'Shopping cart (1)' },
    { do: 'expect_text', within: 'css=.box', value: 'Shopping cart (1)' },
    { do: 'expect_text', target: 'css=.price', value: 'Total: 10 EUR' },
    { do: 'expect_text', value: 'Total: 10 EUR' },
    { do: 'expect_text', target: 'css=.qty', value: 'Qty: 2' },
    { do: 'expect_text', target: 'css=.cart', value: 'Shopping  cart\n(1)' },
    { do: 'expect_text', target: 'css=.cart', value: '/cart \\(1\\)/' },
    { do: 'expect_text', target: 'css=.cart', value: '/^\\(1\\)$/m' },
  ], { keep_going: true });
  has('text: white space of any kind counts as one space, in all three forms of expect_text', out, /^PASSED 9\/9/);
  out = await act([{ do: 'expect_no_text', target: 'css=.cart', value: 'Shopping cart (1)', timeout: 500 }]);
  has('text: expect_no_text on a target finds the text over a line break (no false pass)', out, /^FAILED at step 1\/1/, 'is still present');
  out = await act([{ do: 'expect_no_text', within: 'css=.box', value: 'Shopping cart (1)', timeout: 500 }]);
  has('text: expect_no_text within a container finds it too', out, /^FAILED at step 1\/1/, 'is still present');
  out = await act([{ do: 'expect_no_text', target: 'css=.cart', value: '/^\\(1\\)$/m', timeout: 500 }]);
  has('text: a regex still sees the page\'s own lines (no false pass for a line anchor)', out, /^FAILED at step 1\/1/, 'is still present');
  out = await act([{ do: 'expect_no_text', value: 'Shopping cart (2)', timeout: 300 }]);
  has('text: text that is not there still passes expect_no_text', out, /^PASSED 1\/1/);
}

// ---------------------------------------------------------------- 4. expect_value on something that is not a text field
{
  await s.call('open', { url: `${base}/value` });
  out = await act([
    { do: 'expect_value', target: 'Agree', value: 'checked' },
    { do: 'expect_value', target: 'Plan A', value: 'unchecked' },
    { do: 'expect_value', target: 'Dark mode', value: 'unchecked' },
    { do: 'click', target: 'Dark mode' },
    { do: 'expect_value', target: 'Dark mode', value: 'checked' },
    { do: 'expect_value', target: 'Night mode', value: 'checked' },
    { do: 'expect_value', target: 'css=#bar', value: '/^\\d+$/' },
    { do: 'expect_value', target: 'Upload', value: '100' },
    { do: 'expect_value', target: 'Download', value: '70' },
    { do: 'expect_value', target: 'Disk', value: '0.6' },
    { do: 'expect_value', target: 'Size', value: 'M' },
    { do: 'expect_value', target: 'Name', value: 'Ann' },
    { do: 'expect_value', target: 'Notes', value: 'Call back tomorrow' },
  ]);
  has('value: a checkbox, a radio, switches, a progress bar, progress, meter, select, a field and an editable element each give the value a person sees', out, /^PASSED 13\/13/);
  let r = await timed([{ do: 'expect_value', target: 'Agree', value: 'on' }]);
  has('value: a checkbox asked for another value says which two it has', r.out, /^FAILED at step 1\/1/, /"Agree" is a checkbox: its value is "checked" or "unchecked"/);
  check('value: …at once', r.ms < 2500, `${r.ms}ms`);
  r = await timed([{ do: 'expect_value', target: 'Agree', value: 'unchecked', timeout: 600 }]);
  has('value: a checkbox in the other state fails with its state', r.out, /^FAILED at step 1\/1/, 'value is "checked", expected "unchecked"');
  r = await timed([{ do: 'expect_value', target: 'css=.total', value: '10' }]);
  has('value: an element that is no field says so and names expect_text', r.out, /^FAILED at step 1\/1/, 'is not a field and has no value', 'expect_text');
  check('value: …at once', r.ms < 2500, `${r.ms}ms`);
}

// ---------------------------------------------------------------- 5. a target found only by a loose match
{
  await s.call('open', { url: `${base}/loose` });
  out = await act([{ do: 'expect_visible', target: 'EN' }]);
  has('loose: an assertion says what it took when no exact match was found', out, /^PASSED 1\/1/, '✓ expect_visible "EN" → button "Open chat" (not an exact match)');
  out = await act([{ do: 'click', target: 'save' }, { do: 'expect_text', value: 'saved' }]);
  has('loose: so does an action (a name in another letter case)', out, /^PASSED 2\/2/, '✓ click "save" → button "Save" (not an exact match)');
  out = await act([{ do: 'fill', target: 'Email', value: 'a@example.test' }]);
  has('loose: and a field found by part of its label', out, /^PASSED 1\/1/, '✓ fill "Email" "a@example.test" → textbox "Email address" (not an exact match)');
  out = await act([{ do: 'click', target: 'Save' }, { do: 'expect_visible', target: 'Open chat' }]);
  lacks('loose: an exact match adds nothing to the line', out, '→', 'not an exact match');
  // the whole name in another letter case comes before a name that only contains the target; a word before a part of one
  await s.call('open', { url: `${base}/near` });
  out = await act([{ do: 'click', target: 'White' }, { do: 'expect_text', value: 'filter white true' }]);
  has('near: the element whose whole text is the target in another letter case is taken, not a button that contains the word', out, /^PASSED 2\/2/, '(not an exact match)');
  lacks('near: …the button was not clicked', out, 'whiteboard added', 'Whiteboard');
  out = await act([{ do: 'click', target: 'GREEN' }, { do: 'expect_text', value: 'filter green true' }]);
  has('near: …whatever the letter case written', out, /^PASSED 2\/2/);
  out = await act([{ do: 'click', target: 'add to basket' }, { do: 'expect_text', value: 'plain' }]);
  has('near: a control whose whole name it is comes before one whose name starts with it', out, /^PASSED 2\/2/, '→ button "Add to basket" (not an exact match)');
  out = await act([{ do: 'fill', target: 'email', value: 'a@example.test' }, { do: 'expect_value', target: 'css=[name=e]', value: 'a@example.test' }]);
  has('near: a field whose whole label it is comes before one whose label contains it', out, /^PASSED 2\/2/, '→ textbox "Email" (not an exact match)');
  out = await act([{ do: 'click', target: 'chalk' }, { do: 'expect_text', value: 'chalk page' }]);
  has('near: a name that has the target as a word comes before one that has it inside a longer word', out, /^PASSED 2\/2/, '→ link "Board with chalk" (not an exact match)');
  out = await act([{ do: 'click', target: 'Öffnen' }, { do: 'expect_text', value: 'tür offen' }]);
  has('near: …in any script, not only between ASCII letters', out, /^PASSED 2\/2/, '→ link "Tür öffnen" (not an exact match)');
}

// ---------------------------------------------------------------- 6. the right mouse button, and a value a step does not use
{
  await s.call('open', { url: `${base}/menu` });
  out = await act([{ do: 'rightclick', target: 'Row 3' }, { do: 'expect_text', value: 'menu for row' }]);
  has('rightclick: a page that handles it itself is said', out, /^PASSED 2\/2/, /✓ rightclick "Row 3" — the page handled it itself/);
  out = await act([{ do: 'rightclick', target: 'Plain text' }]);
  has('rightclick: a page that does not handle it: the browser\'s own menu', out, /^PASSED 1\/1/, /✓ rightclick "Plain text" — the page did not handle it: a person gets the browser's own menu/);
  out = await act([{ do: 'rightclick', target: 'Item' }, { do: 'expect_text', value: 'context seen' }]);
  has('rightclick: a page that only listens does not handle it either', out, /^PASSED 2\/2/, 'the page did not handle it');
  lacks('rightclick: and it is no left click', out, 'left click');
  out = await act([{ do: 'dialog', value: 'accept' }, { do: 'rightclick', target: 'Danger' }, { do: 'expect_text', value: 'deleted' }]);
  has('rightclick: a dialog it opens goes through the armed dialog step', out, /^PASSED 3\/3/, 'confirm "Delete row?" was accepted as armed');
  out = await act([{ do: 'rightclick', target: 'Moving item' }, { do: 'expect_text', value: 'moving menu' }]);
  has('rightclick: a moving control is right-clicked as it moves', out, /^PASSED 2\/2/, '↳ right-clicked while it was moving');

  let r = await timed([{ do: 'click', target: 'Item', value: 'right' }]);
  has('value: a click with value "right" is refused and names rightclick', r.out, /^FAILED at step 1\/1/, /✗ click "Item" "right" — [^\n]*rightclick/);
  lacks('value: …and nothing was clicked', r.out, 'left click');
  check('value: …at once', r.ms < 2500, `${r.ms}ms`);
  for (const [kind, target] of [['dblclick', 'Item'], ['rightclick', 'Row 3'], ['hover', 'Item'], ['check', 'Remember me'], ['uncheck', 'Remember me']]) {
    r = await timed([{ do: kind, target, value: 'yes' }]);
    has(`value: ${kind} with a value is refused`, r.out, /^FAILED at step 1\/1/, `"${kind}" takes no value`);
  }
  out = await act([{ do: 'check', target: 'Remember me', value: '' }, { do: 'expect_text', value: 'checked true' }]);
  has('value: an empty value is still accepted', out, /^PASSED 2\/2/);
}

// ---------------------------------------------------------------- 7. goto to the page that is already open
{
  await s.call('open', { url: `${base}/spa#/` });
  out = await act([{ do: 'click', target: 'Apply filter' }, { do: 'expect_text', value: 'state filtered' }, { do: 'goto', value: `${base}/spa#/` }, { do: 'expect_text', value: 'state fresh' }]);
  has('goto: the open address with a # loads the page again', out, /^PASSED 4\/4/);
  out = await act([{ do: 'click', target: 'Apply filter' }, { do: 'goto', value: `${base}/spa#/cart` }, { do: 'expect_text', value: 'route #/cart state filtered' }]);
  has('goto: an address that differs only after the # stays in the page, and says so', out, /^PASSED 3\/3/, /✓ goto "[^"]+#\/cart" — [^\n]*not loaded again/);
  out = await act([{ do: 'goto', value: `${base}/spa` }, { do: 'click', target: 'Apply filter' }, { do: 'goto', value: `${base}/spa` }, { do: 'expect_text', value: 'route none state fresh' }]);
  has('goto: the open address without a # loads the page again, as before', out, /^PASSED 4\/4/);
  lacks('goto: a load says nothing more', out, 'not loaded again');
  await act([{ do: 'goto', value: `${base}/spa#/` }, { do: 'click', target: 'Apply filter' }]);
  out = await s.call('open', { url: `${base}/spa#/` });
  has('open: the open address with a # is loaded again too', out, 'state fresh');
}

// ---------------------------------------------------------------- 9. text is read as a person reads the line (A1)
{
  out = await s.call('open', { url: `${base}/reading` });
  has('reading: the text lines join the pieces of one line without added spaces', out, 'Shopping Cart (3)', 'Total: $46.00', '$12.50');
  lacks('reading: …and never as pieces', out, 'Shopping Cart ( 3 )', 'Total: $ 46 .00', '$ 12.50');
  lacks('reading: a text line never runs two blocks together', out, 'Sizesmall', 'smalllarge', 'upperlower');
  out = await act([
    { do: 'expect_text', value: 'Shopping Cart (3)' },
    { do: 'expect_text', value: 'Total: $46.00' },
    { do: 'expect_text', value: 'Saved' },
    { do: 'expect_text', value: '$12.50' },
    { do: 'expect_text', value: 'Price: €9.99' },
    { do: 'expect_text', value: 'alpha beta' },
    { do: 'expect_text', value: 'gamma delta' },
    { do: 'expect_text', value: 'epsilon zeta' },
    { do: 'expect_text', value: 'eta theta' },
    { do: 'expect_text', value: 'iota kappa' },
    { do: 'expect_text', value: 'lambda mu' },
    { do: 'expect_text', within: 'css=.blocks', value: 'alpha beta' },
    { do: 'expect_text', within: 'css=#cart', value: 'Shopping Cart (3)' },
  ], { keep_going: true });
  has('reading: pieces of one line are found as one text, blocks with a space between them', out, /^PASSED 13\/13/);
  out = await act([{ do: 'expect_no_text', value: 'Shopping Cart (3)', timeout: 300 }]);
  has('reading: expect_no_text finds a line in pieces (no false pass)', out, /^FAILED at step 1\/1/, 'is still present');
  for (const glued of ['alphabeta', 'gammadelta', 'epsilonzeta', 'etatheta', 'iotakappa', 'lambdamu', 'upperlower', 'Sizesmall']) {
    out = await act([{ do: 'expect_no_text', value: glued, timeout: 200 }]);
    has(`reading: two blocks never read as one word ("${glued}")`, out, /^PASSED 1\/1/);
  }
  out = await act([{ do: 'expect_no_text', within: 'css=.blocks', value: 'alphabeta', timeout: 200 }]);
  has('reading: …within a container neither', out, /^PASSED 1\/1/);
  out = await act([{ do: 'expect_no_text', value: 'faded words here', timeout: 200 }, { do: 'expect_no_text', value: 'typed words here', timeout: 200 }]);
  has('reading: text that cannot be seen and the value of a field are not page text, as before', out, /^PASSED 2\/2/);
}

// ---------------------------------------------------------------- 10. expect_text with a target and no value (A2)
{
  await s.call('open', { url: `${base}/reading` });
  out = await act([{ do: 'expect_text', target: 'Shopping Cart (3)' }, { do: 'expect_no_text', target: 'Nothing like this here', timeout: 200 }]);
  has('no value: a plain target is read as the text to look for, and the line says so', out, /^PASSED 2\/2/,
    /✓ expect_text "Shopping Cart \(3\)" — no value given: read as the text to look for \(\d+ms\)/, /✓ expect_no_text "Nothing like this here" — no value given: read as the text to look for/);
  let r = await timed([{ do: 'expect_no_text', target: 'Shopping Cart (3)', timeout: 300 }]);
  has('no value: …and fails as such when the text is there', r.out, /^FAILED at step 1\/1/, 'is still present', 'no value given: read as the text to look for');
  r = await timed([{ do: 'expect_text', target: 'css=#cart' }]);
  has('no value: a selector target still needs a value, and the error says what is missing', r.out, /^FAILED at step 1\/1/, '"expect_text" needs "value": the text to look for in "css=#cart"');
  check('no value: …at once', r.ms < 2500, `${r.ms}ms`);
  const ref = /(e\d+) textbox "Note"/.exec(await s.call('snapshot'))?.[1];
  r = await timed([{ do: 'expect_no_text', target: ref }]);
  has('no value: so does a ref', r.out, /^FAILED at step 1\/1/, `"expect_no_text" needs "value": the text to look for in "${ref}"`);
}

// ---------------------------------------------------------------- 11. targets agents write: a regex, a listing line, an element name (A4)
{
  await s.call('open', { url: `${base}/targets` });
  out = await act([{ do: 'expect_visible', target: '/lamp 40w/i' }, { do: 'click', target: '/^Lamp \\d+W$/' }, { do: 'expect_text', value: 'lamp clicked' },
    { do: 'fill', target: '/e-?mail/i', value: 'a@example.test' }, { do: 'expect_value', target: 'E-mail address', value: 'a@example.test' }]);
  has('regex: a target written /…/flags is matched as a regular expression', out, /^PASSED 5\/5/);
  lacks('regex: …as asked, not as a loose match', out, 'not an exact match');
  let r = await timed([{ do: 'click', target: '/^Remove/' }]);
  has('regex: several matches follow the same rules (a destructive label is not guessed)', r.out, /^FAILED at step 1\/1/, 'Not executed');
  r = await timed([{ do: 'expect_visible', target: '/lamp(/' }]);
  has('regex: a pattern that is not valid fails and says so', r.out, /^FAILED at step 1\/1/, /not a valid regular expression/);
  check('regex: …at once', r.ms < 2500, `${r.ms}ms`);
  r = await timed([{ do: 'expect_hidden', target: '/lamp(/' }]);
  has('regex: …also where it would pass by not being found', r.out, /^FAILED at step 1\/1/, /not a valid regular expression/);

  out = await act([{ do: 'click', target: 'button "Products"' }, { do: 'expect_text', value: 'products open' },
    { do: 'click', target: 'e999 button "Products" [expanded]' }, { do: 'expect_visible', target: 'h1 "Catalogue"' }]);
  has('listing line: a line copied from the listing finds that control by role and name', out, /^PASSED 4\/4/);
  lacks('listing line: …as an exact match', out, 'not an exact match');
  out = await act([{ do: 'click', target: 'link "Help"' }, { do: 'expect_text', value: 'literal' }]);
  has('listing line: an element whose own name is the whole string wins', out, /^PASSED 2\/2/);

  out = await act([{ do: 'expect_visible', target: 'main' }]);
  has('element name: a structural tag that nothing has as its name is taken as that element, and the line says so', out, /^PASSED 1\/1/,
    '✓ expect_visible "main" (taken as the <main> element: nothing has that name)');
  lacks('element name: …before a loose match far down the page', out, 'Main street store');
  out = await act([{ do: 'expect_visible', target: 'some-widget' }]);
  has('element name: a custom element name too', out, /^PASSED 1\/1/, '(taken as the <some-widget> element: nothing has that name)');
  const shot = await s.raw('screenshot', { target: 'some-widget' });
  check('element name: a screenshot of a custom element is taken', shot.content.some((c) => c.type === 'image'), JSON.stringify(shot.content.filter((c) => c.type === 'text')));
  has('element name: …and says what it took', shot.content.filter((c) => c.type === 'text').map((c) => c.text).join('\n'), 'taken as the <some-widget> element: nothing has that name');
  out = await act([{ do: 'swipe', target: 'main', value: 'up 50' }]);
  has('element name: a swipe on "main" takes the <main> element', out, /^PASSED 1\/1/, '(taken as the <main> element: nothing has that name)');
  out = await act([{ do: 'expect_visible', target: 'desk' }]);
  lacks('element name: a word that is no element name is matched as before', out, 'taken as');
}

// ---------------------------------------------------------------- 12. a click on a label whose own control lies over it (A5)
{
  await s.call('open', { url: `${base}/filters` });
  let r = await timed([{ do: 'click', target: 'green' }, { do: 'expect_text', value: 'green true' }]);
  has('label: a click on a label whose checkbox lies over it ticks the box, and says so', r.out, /^PASSED 2\/2/, /✓ click "green" \(\d+ms\)\n\s*↳ clicked the checkbox that lies over its label/);
  check('label: …without waiting out the timeout', r.ms < 2500, `${r.ms}ms`);
  r = await timed([{ do: 'click', target: 'blue' }, { do: 'expect_text', value: 'blue true' }]);
  has('label: the same for a label joined by for=', r.out, /^PASSED 2\/2/, '↳ clicked the checkbox that lies over its label');
  check('label: …at once too', r.ms < 2500, `${r.ms}ms`);
  r = await timed([{ do: 'click', target: 'orange' }, { do: 'expect_text', value: 'tile clicked' }]);
  has('label: an element around the target that lies over it takes the click, and the line says where the click went', r.out, /^PASSED 2\/2/, /↳ the click went to the element around it \(<div class="tile">\), which lies over it/);
  check('label: …at once', r.ms < 2500, `${r.ms}ms`);
  r = await timed([{ do: 'click', target: 'red', timeout: 800 }]);
  has('label: something foreign on top is still a failure that names it', r.out, /^FAILED at step 1\/1/, '"red" is covered by <span class="promo"');
  // the other steps that go by pointer, and the other way round: a label that lies over its own control
  r = await timed([{ do: 'uncheck', target: 'green' }, { do: 'expect_text', value: 'green false' }, { do: 'check', target: 'green' }, { do: 'expect_text', value: 'green true' }]);
  has('label: uncheck and check go to the checkbox over the label too', r.out, /^PASSED 4\/4/, '↳ unchecked the checkbox that lies over its label', '↳ checked the checkbox that lies over its label');
  check('label: …at once', r.ms < 2500, `${r.ms}ms`);
  r = await timed([{ do: 'hover', target: 'blue' }]);
  has('label: a hover goes there as well', r.out, /^PASSED/, '↳ hovered the checkbox that lies over its label');
  r = await timed([{ do: 'click', target: 'css=#grey' }, { do: 'expect_text', value: 'grey true' }]);
  has('label: a checkbox under its own label is ticked by a click on it', r.out, /^PASSED 2\/2/);
  check('label: …at once', r.ms < 2500, `${r.ms}ms`);
}

// ---------------------------------------------------------------- 13. a scroll step: the mouse wheel, over the page or a target (B3)
{
  await s.call('open', { url: `${base}/scrolling` });
  out = await act([{ do: 'scroll', value: 'down 600' }, { do: 'expect_text', value: 'wheel seen' }]);
  has('scroll: the wheel moves the page, and the line says how far it went', out, /^PASSED 2\/2/, /✓ scroll "down 600" \(\d+ms\)\n\s*↳ scrolled 600px down by wheel: page y 0 → 600\n/);
  has('scroll: …by the wheel, so the page\'s own wheel listener ran', out, '✓ expect_text "wheel seen"');

  // B4: the header went off the screen with the scroll; a click on its button cannot reach it and says why
  const r = await timed([{ do: 'click', target: 'Search', timeout: 1500 }]);
  has('outside: a click that cannot reach its control says it stays outside the screen, where and how far', r.out, /^FAILED at step 1\/1/,
    /↳ "Search" stays outside the screen, \d+px above it; scrolling to it did not bring it in\./);
  has('outside: …that it is inside a fixed element, named briefly', r.out, 'It is inside <header id="top">, which has position: fixed.');
  has('outside: …and that a scroll step moves the page as a wheel does', r.out, 'A scroll step moves the page as a wheel does');
  check('outside: …after the wait it was given, no longer', r.ms < 4500, `${r.ms}ms`);

  out = await act([{ do: 'scroll', value: 'up 50%' }, { do: 'click', target: 'Search' }, { do: 'expect_text', value: 'search opened' }]);
  has('scroll: up by a share of the screen brings the header back, and the click works', out, /^PASSED 3\/3/, '↳ scrolled 400px up by wheel: page y 600 → 200');
  out = await act([{ do: 'scroll', value: 'bottom' }]);
  has('scroll: to the bottom', out, /^PASSED 1\/1/, /↳ scrolled to the bottom by wheel: page y 200 → \d{4}\n/);
  out = await act([{ do: 'scroll', value: 'top' }]);
  has('scroll: to the top', out, /^PASSED 1\/1/, /↳ scrolled to the top by wheel: page y \d{4} → 0\n/);
  out = await act([{ do: 'scroll', value: 'up' }]);
  has('scroll: nothing moved is said with the swipe\'s sentence', out, /^PASSED 1\/1/, '↳ wheel turned 400px up: nothing scrolled: the scroll positions are as before the scroll (checked the page)');
  out = await act([{ do: 'scroll', value: 'down 100' }, { do: 'scroll', value: 'up 300' }]);
  has('scroll: an end reached before the distance says how far it went', out, /^PASSED 2\/2/, '↳ wheel turned 300px up, scrolled 100px: page y 100 → 0');
  out = await act([{ do: 'scroll', target: 'Messages', value: 'down 300' }]);
  has('scroll: with a target the wheel turns over it, and the line names what scrolled', out, /^PASSED 1\/1/, '↳ scrolled 300px down by wheel: "Messages" y 0 → 300');
  lacks('scroll: …the page did not move', out, 'page y');
  out = await act([{ do: 'scroll', target: 'Strip', value: 'right 200' }]);
  has('scroll: sideways too', out, /^PASSED 1\/1/, '↳ scrolled 200px right by wheel: "Strip" x 0 → 200');
  const bad = await timed([{ do: 'scroll', value: 'sideways' }]);
  has('scroll: a value it cannot read is refused and says the forms', bad.out, /^FAILED at step 1\/1/, /✗ scroll "sideways" — scroll needs/);
  check('scroll: …at once', bad.ms < 2500, `${bad.ms}ms`);

  // recorded, replayed and exported (the spec is run with the others at the end)
  await s.call('open', { url: `${base}/scrolling` });
  out = await act([{ do: 'scroll', value: 'down 600' }, { do: 'scroll', target: 'Messages', value: 'down 100' }, { do: 'scroll', value: 'up 100' },
    { do: 'click', target: 'Search' }, { do: 'expect_text', value: 'search opened' }]);
  has('scroll flow: the journey passes', out, /^PASSED 5\/5/);
  await s.call('flow', { action: 'save', name: 'scrolling' });
  has('scroll flow: a replay does the same', await s.call('flow', { action: 'run', name: 'scrolling' }), '1/1 flows passed');
  const spec = await s.call('flow', { action: 'export', name: 'scrolling' });
  has('scroll flow: the export turns the wheel', spec, 'await page.mouse.wheel(0, 600);', 'await page.mouse.wheel(0, -100);');
  lacks('scroll flow: no step is left out', spec, 'fastqa:unsupported step');

  // a touch session scrolls the same way
  await s.call('open', { url: `${base}/scrolling`, device: 'iPhone 13' });
  out = await act([{ do: 'scroll', value: 'down 300' }]);
  has('scroll: a touch session turns the wheel the same way', out, /^PASSED 1\/1/, /↳ scrolled 300px down by wheel: page y 0 → 300/);
  await s.call('open', { url: `${base}/plain`, device: '' });
}

// ---------------------------------------------------------------- 14. a goto that does not reach the site (C1-C3)
{
  // a server of its own: a page, a page that links to a port where nothing listens, a call whose connection is reset, a
  // document that never answers and a page whose script never answers. Connections of the last two are held open.
  const held = [];
  const hits = {};
  const dead = await new Promise((r) => { const t = http.createServer(); t.listen(0, '127.0.0.1', () => { const p = t.address().port; t.close(() => r(p)); }); });
  const deadUrl = `http://127.0.0.1:${dead}/`;
  const nav = http.createServer((req, res) => {
    const p = new URL(req.url, 'http://x').pathname;
    hits[p] = (hits[p] ?? 0) + 1;
    if (p === '/drop') return req.socket.resetAndDestroy();
    if (p === '/hold-doc' || p === '/hang.js') { held.push(res); return; }
    const send = (code, body) => { res.writeHead(code, { 'content-type': 'text/html', 'content-length': Buffer.byteLength(body) }); res.end(body); };
    if (p === '/ok') return send(200, html('Welcome', '<h1>Welcome</h1>', "say('ready');"));
    if (p === '/links') return send(200, html('Links', `<a href="${deadUrl}">Old shop</a> <button type="button" onclick="fetch('/drop').then(() => say('synced'), () => say('sync failed'))">Sync</button>`));
    if (p === '/hold-script') return send(200, '<!doctype html><html><head><title>Slow</title><script src="/hang.js"></script></head><body><h1>Slow</h1></body></html>');
    if (p === '/broken') return send(500, html('Error', '<h1>Server error</h1>'));
    send(404, 'not found');
  });
  await new Promise((r) => nav.listen(0, '127.0.0.1', r));
  nav.keepAliveTimeout = 120_000;
  const navBase = `http://127.0.0.1:${nav.address().port}`;
  // a server that resets every connection, and counts them
  let resets = 0;
  const net = await import('node:net');
  const rst = net.createServer((sock) => { resets++; sock.resetAndDestroy(); });
  await new Promise((r) => rst.listen(0, '127.0.0.1', r));
  const rstHost = `127.0.0.1:${rst.address().port}`;

  const n = await connect({ prefix: 'fq-nav-' });
  // C3: the request for the page never answers, on a tab that shows nothing yet
  let t = Date.now();
  out = await n.call('open', { url: `${navBase}/hold-doc` });
  const heldMs = Date.now() - t;
  has('timeout: a document that never answers says the request for the page waited, that it was stopped and that no page is shown', out,
    /✗ goto "[^"]+\/hold-doc" — no answer in 15000ms: the request for the page was still waiting and was stopped, no page is shown/);
  lacks('timeout: …not Playwright\'s bare timeout', out, 'Timeout 15000ms exceeded', 'page.goto:');
  has('timeout: the QA line agrees: nothing left pending, no finding, not clean', out, /^QA: no findings · 1 request observed$/m);
  check('timeout: never tried again', hits['/hold-doc'] === 1 && heldMs < 25_000, `${hits['/hold-doc']} requests, ${heldMs}ms`);
  out = await n.call('open', { url: `${navBase}/ok` });
  has('timeout: the next open works', out, 'Welcome');
  t = Date.now();
  out = await n.call('act', { steps: [{ do: 'goto', value: `${navBase}/hold-doc` }] });
  has('timeout: from a page that is open, that page is said to be still shown, and the result can read it', out, /^FAILED at step 1\/1/, 'Welcome',
    /no answer in 15000ms: the request for the page was still waiting and was stopped, the page before it is still shown \(http:\/\/127\.0\.0\.1:\d+\/ok\)/);
  check('timeout: …within the wait and a little more', Date.now() - t < 25_000, `${Date.now() - t}ms`);
  // C3: the document answered, a script it waits for never does
  out = await n.call('open', { url: `${navBase}/hold-script` });
  has('timeout: a page that answered but was not ready says so and what was still pending', out,
    /✗ goto "[^"]+\/hold-script" — the page is there but was not ready in 15000ms: 1 request still pending \(script \/hang\.js\)/);
  lacks('timeout: …and does not claim the page is missing', out, 'still waiting', 'Timeout 15000ms exceeded');
  await n.call('open', { url: `${navBase}/ok` });
  out = await n.call('act', { steps: [{ do: 'goto', value: `${navBase}/hold-script` }] });
  has('timeout: in act, a page with no body yet is said to be not readable, and the step\'s line is kept', out, /^FAILED at step 1\/1/,
    'the page is there but was not ready in 15000ms', '--- page now ---\nnot read, the page is not ready:', /^QA: no findings/m);
  for (const r of held.splice(0)) r.destroy();

  // C1 and C2: a name that never resolves (the reserved .invalid domain), tried twice
  out = await n.call('open', { url: 'http://shop.invalid/' });
  has('name: the step says in plain words that the name did not resolve, that it was tried twice, and that nothing was learned', out,
    '✗ goto "http://shop.invalid/" — the name shop.invalid did not resolve (ERR_NAME_NOT_RESOLVED, tried twice): a wrong address, or a name lookup that failed on this computer. Nothing was learned about the page.');
  lacks('name: the failed navigation is no finding about the site', out, 'NET-FAIL', 'candidate finding', 'page.goto:');
  out = await n.call('act', { steps: [{ do: 'goto', value: 'http://shop.invalid/cart' }] });
  has('name: a goto in act says the same', out, /^FAILED at step 1\/1/, '(ERR_NAME_NOT_RESOLVED, tried twice)', 'Nothing was learned about the page.');
  lacks('name: …and is no finding either', out, 'NET-FAIL');
  // C1: a refused and a reset connection; neither is tried again
  out = await n.call('act', { steps: [{ do: 'goto', value: deadUrl }] });
  has('refused: the step says the connection was refused', out, /^FAILED at step 1\/1/, `the connection to 127.0.0.1:${dead} was refused (ERR_CONNECTION_REFUSED). Nothing was learned about the page.`);
  lacks('refused: not tried again, and no finding', out, 'tried twice', 'NET-FAIL');
  out = await n.call('act', { steps: [{ do: 'goto', value: `http://${rstHost}/` }] });
  // the browser names the drop "reset", or (now and then, when it had reused a connection) by another code of the same kind
  has('reset: the step says the connection was reset', out, /^FAILED at step 1\/1/, new RegExp(`the connection to ${rstHost} was (reset \\(ERR_CONNECTION_RESET\\)|closed before an answer came \\(ERR_(SOCKET_NOT_CONNECTED|CONNECTION_CLOSED|CONNECTION_ABORTED)\\))\\. Nothing was learned about the page\\.`));
  lacks('reset: no finding', out, 'tried twice', 'NET-FAIL');
  const resetsAfterGoto = resets;
  out = await n.call('open', { url: `${navBase}/ok` });
  has('no lead is carried: the next result is clean', out, /^QA: clean/m);
  lacks('…with no earlier candidate still open', out, 'earlier candidate');
  has('the session holds no finding at all', await n.call('evidence', { view: 'findings', status: 'all' }), /^No findings in session/);
  // everything else stays a finding: a call the page makes, a navigation a click on the page starts, an error status
  await n.call('open', { url: `${navBase}/links` });
  out = await n.call('act', { steps: [{ do: 'click', target: 'Sync' }, { do: 'expect_text', value: 'sync failed' }] });
  has('a call of the page whose connection is reset is still a NET-FAIL finding', out, /NET-FAIL GET \/drop failed: ERR_/);
  await n.call('open', { url: `${navBase}/links` });
  out = await n.call('act', { steps: [{ do: 'click', target: 'Old shop' }, { do: 'wait', value: '500' }] });
  // (the port may have been taken by another program since: then its answer fails in another way, still a finding)
  has('a link on the page to a port where nothing listens is still a NET-FAIL finding', out, /NET-FAIL GET \/ failed: ERR_[A-Z_]+ — A-\d+ click "Old shop"/);
  out = await n.call('open', { url: `${navBase}/broken` });
  has('a document that answers with an error status is still a finding', out, /NET-5XX GET \/broken returned 500/);
  await n.close();
  check('reset: the goto was not tried again (one connection)', resetsAfterGoto === 1, `${resetsAfterGoto} connections`);

  // C2: a name lookup that fails once (a test-only hook ends the first try of every goto with that error), then works
  const h = await connect({ prefix: 'fq-nav-once-', env: { FASTQA_TEST_GOTO_FAIL_ONCE: 'namenotresolved' } });
  out = await h.call('open', { url: `${navBase}/ok` });
  has('once: a name lookup that failed once is tried again at once, and open says so', out, '\n↳ reached on the second try: the first ended in ERR_NAME_NOT_RESOLVED\n', 'Welcome');
  has('once: the first try is no finding, the result is clean', out, /^QA: clean/m);
  lacks('once: …no NET-FAIL', out, 'NET-FAIL');
  out = await h.call('act', { steps: [{ do: 'goto', value: `${navBase}/links` }, { do: 'expect_visible', target: 'Old shop' }] });
  has('once: a goto in act says it on its line', out, /^PASSED 2\/2/, /✓ goto "[^"]+\/links" — reached on the second try: the first ended in ERR_NAME_NOT_RESOLVED \(\d+ms\)/);
  await h.call('flow', { action: 'save', name: 'retried' });
  has('once: a replayed flow the same', await h.call('flow', { action: 'run', name: 'retried' }), '1/1 flows passed');
  const spec = await h.call('flow', { action: 'export', name: 'retried' });
  has('once: the recorded code stays a plain page.goto', spec, `await page.goto("${navBase}/links");`);
  has('once: the session holds no finding', await h.call('evidence', { view: 'findings', status: 'all' }), /^No findings in session/);
  await h.close();
  // C2: no other error is tried again
  const r = await connect({ prefix: 'fq-nav-refused-', env: { FASTQA_TEST_GOTO_FAIL_ONCE: 'connectionrefused' } });
  out = await r.call('open', { url: `${navBase}/ok` });
  has('once: a refused connection is not tried again', out, /✗ goto "[^"]+\/ok" — the connection to 127\.0\.0\.1:\d+ was refused \(ERR_CONNECTION_REFUSED\)\. Nothing was learned about the page\./);
  lacks('once: …and is no finding', out, 'NET-FAIL', 'second try');
  await r.close();
  nav.closeAllConnections?.(); nav.close(); rst.close();
}

// ---------------------------------------------------------------- 15. ^ and $ in a text check are the start and the end of a line
{
  await s.call('open', { url: `${base}/lines` });
  out = await act([{ do: 'expect_text', value: '/^\\d+ items for "desk"$/' }, { do: 'expect_text', value: '/^Total: \\$46$/' }, { do: 'expect_text', value: '/^Second$/' }], { keep_going: true });
  has('anchors: ^ and $ match a line of the page, also one the markup holds in pieces', out, /^PASSED 3\/3/);
  out = await act([{ do: 'expect_no_text', value: '/^Error/', timeout: 600 }]);
  has('anchors: expect_no_text does not pass on a line that starts so', out, /^FAILED at step 1\/1/, 'is still present');
  out = await act([{ do: 'expect_text', value: '/^ready$/', timeout: 600 }]);
  has('anchors: a line is a block of text, not a piece of one', out, /^FAILED at step 1\/1/, 'not found');
  out = await act([{ do: 'expect_text', value: '/^Total: \\$46$/m' }, { do: 'expect_text', value: '/desk" Total/' }, { do: 'expect_text', value: '/^Home Deals 12 items/' }], { keep_going: true });
  has('anchors: the m flag, a pattern across two lines and the start of the page work as before', out, /^PASSED 3\/3/);
  out = await act([{ do: 'expect_text', within: 'css=#box', value: '/^Status ready$/' }, { do: 'expect_no_text', within: 'css=#box', value: '/^card/', timeout: 600 }], { keep_going: true });
  has('anchors: within a container the same', out, /^PASSED 2\/2/);
  out = await act([{ do: 'expect_no_text', within: 'css=#box', value: '/^Error/', timeout: 600 }]);
  has('anchors: …and a line that starts so is found there', out, /^FAILED at step 1\/1/, 'is still present');
  out = await act([{ do: 'expect_text', target: 'css=#box', value: '/^Status ready$/' }, { do: 'expect_no_text', target: 'css=#box', value: '/^card/', timeout: 600 }], { keep_going: true });
  has('anchors: on a target the same', out, /^PASSED 2\/2/);
}

// ---------------------------------------------------------------- 16. a kind of control as the target: the only one shown
{
  await s.call('open', { url: `${base}/kinds` });
  let r = await timed([{ do: 'select', target: 'combobox', value: 'Price low to high' }, { do: 'expect_text', value: 'sorted Price low to high' }, { do: 'expect_value', target: 'combobox', value: 'Price low to high' }]);
  has('kind: a role word alone is the only control of that kind shown, and the line says so', r.out, /^PASSED 3\/3/, '(taken as the only combobox shown: nothing has that name)');
  check('kind: …without a wait', r.ms < 2500, `${r.ms}ms`);
  out = await act([{ do: 'type', target: 'textbox', value: 'lamp' }, { do: 'expect_text', value: 'typed lamp' }]);
  has('kind: a field without a name is typed into the same way', out, /^PASSED 2\/2/);
  r = await timed([{ do: 'click', target: 'button' }]);
  has('kind: several of that kind are never guessed: the step is refused with their refs', r.out, /^FAILED at step 1\/1/, 'is a kind of control', '3 are shown', /e\d+ button "Apply"/);
  check('kind: …at once', r.ms < 2500, `${r.ms}ms`);
  lacks('kind: …and nothing was clicked', r.out, 'apply done', 'reset done', 'alpha go');
  out = await act([{ do: 'click', target: 'button', within: 'Alpha' }, { do: 'expect_text', value: 'alpha go' }]);
  has('kind: within a container, the only one in it', out, /^PASSED 2\/2/);
  out = await act([{ do: 'expect_hidden', target: 'checkbox' }, { do: 'expect_hidden', target: 'combobox', timeout: 600 }], { keep_going: true });
  has('kind: expect_hidden of a kind passes when none is shown, and fails when one is', out, '✓ expect_hidden "checkbox"', /✗ expect_hidden "combobox"/);
  await s.call('open', { url: `${base}/kinds-named` });
  out = await act([{ do: 'click', target: 'button' }, { do: 'expect_text', value: 'named pressed' }]);
  has('kind: a control that has the word as its name wins', out, /^PASSED 2\/2/);
  lacks('kind: …and nothing is said of a kind', out, 'taken as');
  out = await act([{ do: 'click', target: 'switch' }, { do: 'expect_text', value: 'switch pressed' }]);
  has('kind: several of the kind and a control named so in another letter case: that one, said as a loose match', out, /^PASSED 2\/2/, '→ button "Switch" (not an exact match)');
}

// ---------------------------------------------------------------- 17. what the page said to a step that a later step left behind
{
  // A profile whose settings form posts to its own address and answers with an error notice, a booking form that refuses
  // a value (its field message has no role) and goes to the new booking once it is right, a draft saved in place by a
  // call, and a plain page. The page text of a result is read when the batch ends, so a message on a page that a later
  // step left reached the agent only when its step carried it.
  const doc = (title, body, script = '') => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title></head><body><nav><a href="/other">Other page</a></nav>${body}<script>${script}</script></body></html>`;
  const form = '<form method="post" action="/settings"><label><input type="checkbox" name="mail" checked> Mail notices</label><button type="submit">Save settings</button></form>';
  const booking = (note) => `<form method="post" action="/booking/new"><label for="who">Name</label><input id="who" name="who" value="Ann"><label for="n">Persons</label><input id="n" name="n" value="2">${note ? `<div class="invalid-feedback">${note}</div>` : ''}<button type="submit">Book</button></form>`;
  const said = http.createServer(async (req, res) => {
    const p = new URL(req.url, 'http://x').pathname;
    let body = ''; for await (const c of req) body += c;
    const send = (code, html, head = {}) => { res.writeHead(code, { 'content-type': 'text/html', ...head }); res.end(html); };
    if (p === '/settings') return send(200, doc('Settings', `${req.method === 'POST' ? '<div class="alert alert-danger" role="alert">Could not store your preferences, please retry.</div>' : ''}<h1>Settings</h1>${form}`));
    if (p === '/booking/new') {
      const n = Number(new URLSearchParams(body).get('n') ?? '2');
      if (req.method === 'POST' && n > 12) return send(422, doc('New booking', `<h1>New booking</h1>${booking('At most 12 persons per table.')}`));
      if (req.method === 'POST') { res.writeHead(303, { location: '/booking/7' }); return res.end(); }
      return send(200, doc('New booking', `<h1>New booking</h1>${booking('')}`));
    }
    if (p === '/booking/7') return send(200, doc('Booking 7', '<div role="status">Booking stored.</div><h1>Booking 7</h1>'));
    if (p === '/api/draft') { res.writeHead(200, { 'content-type': 'application/json' }); return res.end('{"ok":true}'); }
    if (p === '/draft') return send(200, doc('Draft', '<h1>Draft</h1><button type="button" id="save">Save draft</button><p id="out"></p>',
      "document.getElementById('save').onclick = async () => { await fetch('/api/draft', { method: 'POST', body: 'x' }); const m = document.createElement('div'); m.setAttribute('role', 'status'); m.textContent = 'Draft kept for 7 days.'; document.getElementById('out').append(m); };"));
    if (p === '/other') return send(200, doc('Other', '<h1>Other page</h1><p>Nothing here.</p>'));
    send(404, 'not found');
  });
  await new Promise((r) => said.listen(0, '127.0.0.1', r));
  said.keepAliveTimeout = 120_000;
  const sb = `http://127.0.0.1:${said.address().port}`;
  const m = await connect({ prefix: 'fq-said-' });
  const mact = (steps, extra = {}) => m.call('act', { steps, ...extra });
  const line = (label, text) => new RegExp(`✓ ${label} \\(\\d+ms\\)\\n(?:  ↳ [^\\n]*\\n)*  ↳ shown after this step, gone when the batch ended: ${text}\\n`);

  await m.call('open', { url: `${sb}/settings` });
  out = await mact([{ do: 'uncheck', target: 'Mail notices' }, { do: 'click', target: 'Save settings' }, { do: 'goto', value: `${sb}/settings` }, { do: 'expect_text', value: 'Settings' }], { snapshot: 'none' });
  has('said: a message on the page a form post loaded is carried by its step when a later goto leaves that page', out,
    /✓ click "Save settings" \(\d+ms\)\n  ↳ shown after this step, gone when the batch ended: alert "Could not store your preferences, please retry\."\n✓ goto/);
  check('said: …once, and on no other step', (out.match(/gone when the batch ended/g) ?? []).length === 1, out);
  out = await mact([{ do: 'click', target: 'Save settings' }], { snapshot: 'none' });
  lacks('said: the same click as the last step: the message is still on the page, nothing more is said', out, 'gone when the batch ended');
  has('said: …and the page text says it, as before', out, 'Could not store your preferences, please retry.');

  // a refusal on the form's own page, then a click that posts again and goes to another page
  await m.call('open', { url: `${sb}/booking/new` });
  out = await mact([{ do: 'fill', target: 'Persons', value: '13' }, { do: 'click', target: 'Book' }, { do: 'fill', target: 'Persons', value: '4' }, { do: 'click', target: 'Book' }, { do: 'expect_text', value: 'Booking 7' }], { snapshot: 'none' });
  has('said: a field message of a refused form (no role, a class) is carried by the click when a later click loads another page', out, line('click "Book"', '"At most 12 persons per table\\."'));
  // the refusal is a page answer of 422 to a form that was sent: the lead speaks of the refused call and its inputs
  has('a form the server refused with a page: the lead speaks of the call that was refused', out, /NET-4XX POST \S+ returned 422/, 'the server refused POST', 'what the endpoint accepts');
  lacks('…not of a page that does not exist or of a link that led there', out, 'has no page at', 'that link is the defect');
  check('said: …the second click, whose message is still shown, says nothing of it', (out.match(/gone when the batch ended/g) ?? []).length === 1, out);
  has('said: …and its message is in the page text', out, 'Booking stored.');

  // a message shown in place, then back, then a link
  await m.call('open', { url: `${sb}/other` });
  out = await mact([{ do: 'goto', value: `${sb}/draft` }, { do: 'click', target: 'Save draft' }, { do: 'back' }, { do: 'expect_text', value: 'Other page' }], { snapshot: 'none' });
  has('said: a message shown in place without a navigation, then back: carried by its step', out, line('click "Save draft"', 'status "Draft kept for 7 days\\."'));
  out = await mact([{ do: 'goto', value: `${sb}/draft` }, { do: 'click', target: 'Save draft' }, { do: 'click', target: 'Other page' }, { do: 'expect_text', value: 'Nothing here' }], { snapshot: 'none' });
  has('said: …and when the next step is a click that loads another page', out, line('click "Save draft"', 'status "Draft kept for 7 days\\."'));
  lacks('said: the link that was clicked said nothing: no line for it', out.split('click "Other page"')[1] ?? '', 'gone when the batch ended');

  // ordinary batches: nothing lost, nothing more
  out = await mact([{ do: 'goto', value: `${sb}/draft` }, { do: 'click', target: 'Save draft' }, { do: 'expect_text', value: 'Draft kept' }], { snapshot: 'none' });
  lacks('said: a message still on the page at the end adds no line', out, 'gone when the batch ended');
  has('said: …it is in the page text instead', out, /↳ text now on the page: "Draft kept for 7 days\."|↳ text new on this page: [^\n]*"Draft kept for 7 days\."/);
  out = await mact([{ do: 'click', target: 'Other page' }, { do: 'goto', value: `${sb}/draft` }, { do: 'expect_text', value: 'Draft' }], { snapshot: 'none' });
  lacks('said: a step the page said nothing to, then a goto: no line', out, 'gone when the batch ended');
  check('said: …and the result has no line that the batch before this fix did not have', !/↳ (shown|the page said)/.test(out), out);
  await m.close();
  said.close();
}

// ---------------------------------------------------------------- 8. the description says the dialog values and the new step
{
  const { tools } = await s.c.listTools();
  const actTool = tools.find((t) => t.name === 'act');
  const step = actTool.inputSchema.properties.steps.items;
  check('description: rightclick is a step', step.properties.do.enum.includes('rightclick'), step.properties.do.enum.join(' '));
  check('description: scroll is a step', step.properties.do.enum.includes('scroll'), step.properties.do.enum.join(' '));
  has('description: act says what scroll does', actTool.description, 'scroll');
  has('description: the dialog values are described', step.properties.value.description, 'dialog: "accept", "dismiss" or "accept:<answer>"');
}

// ---------------------------------------------------------------- recorded, replayed and exported alike
{
  await s.call('open', { url: `${base}/spa#/` });
  await act([{ do: 'click', target: 'Apply filter' }, { do: 'goto', value: `${base}/spa#/` }, { do: 'expect_text', value: 'state fresh' },
    { do: 'goto', value: `${base}/spa#/cart` }, { do: 'expect_text', value: 'route #/cart' }]);
  out = await act([{ do: 'goto', value: `${base}/value` },
    { do: 'expect_value', target: 'Agree', value: 'checked' }, { do: 'expect_value', target: 'Plan A', value: 'unchecked' },
    { do: 'click', target: 'Dark mode' }, { do: 'expect_value', target: 'Dark mode', value: 'checked' },
    { do: 'expect_value', target: 'Upload', value: '100' }, { do: 'expect_value', target: 'Download', value: '70' },
    { do: 'expect_value', target: 'Disk', value: '0.6' }, { do: 'expect_value', target: 'Size', value: 'M' },
    { do: 'expect_value', target: 'Notes', value: 'Call back' },
    { do: 'expect_text', value: 'Shopping cart (1)' }, { do: 'expect_text', target: 'css=.cart', value: 'Shopping cart (1)' },
    { do: 'rightclick', target: 'Row 3' }, { do: 'expect_text', value: 'menu for row' },
    { do: 'goto', value: `${base}/reading` }, { do: 'expect_text', value: 'Shopping Cart (3)' }, { do: 'expect_text', value: '$12.50' },
    { do: 'expect_text', target: 'Saved' },
    { do: 'goto', value: `${base}/targets` }, { do: 'click', target: '/^Lamp \\d+W$/' }, { do: 'expect_text', value: 'lamp clicked' },
    { do: 'click', target: 'button "Products"' }, { do: 'expect_text', value: 'products open' }, { do: 'expect_visible', target: 'main' },
    { do: 'goto', value: `${base}/filters` }, { do: 'click', target: 'green' }, { do: 'expect_text', value: 'green true' }]);
  has('flow: the journey passes', out, /^PASSED 27\/27/);
  has('flow: saved', await s.call('flow', { action: 'save', name: 'truth' }), 'Saved');
  has('flow: a replay does the same', await s.call('flow', { action: 'run', name: 'truth' }), '1/1 flows passed');
  const spec = await s.call('flow', { action: 'export', name: 'truth' });
  has('export: a checked control is asserted as checked, an unchecked one as not checked', spec, '.toBeChecked();', '.not.toBeChecked();');
  has('export: a progress bar by its attribute, a progress or meter by its property', spec, "toHaveAttribute('aria-valuenow', \"100\")", "toHaveJSProperty('value', 70)", "toHaveJSProperty('value', 0.6)");
  has('export: a right-click is a click with the right button', spec, ".click({ button: 'right' })");
  has('export: an editable element that is no input is asserted by its text', spec, '.toHaveText(new RegExp("Call\\\\s*back"))');
  has('export: a goto to the open address with a # loads it again', spec, 'page.reload()');
  lacks('export: no step is left out', spec, 'fastqa:unsupported step');
  has('export: a regex target is a RegExp in the spec', spec, '{ name: /^Lamp \\d+W$/ }');
  has('export: a listing line is its role and name, an element name its tag', spec, `getByRole('button', { name: "Products", exact: true })`, 'page.locator("main")');
  has('export: a target with no value is the text to look for', spec, 'getByText("Saved")');
  has('export: a label under its own checkbox is clicked as fastqa clicks it', spec, /await fq\.act\(page\.getByText\("green", \{ exact: true \}\)[^\n]*"click"/);
  writeFileSync(path.join(s.dir, 'playwright.config.mjs'), `export default { testDir: './tests', reporter: 'line', use: { launchOptions: { executablePath: ${JSON.stringify(process.env.FASTQA_CHROME || '')} || undefined } } };`);
  const run = await promisify(exec)(`node "${path.resolve('node_modules/@playwright/test/cli.js')}" test -c "${s.dir}/playwright.config.mjs"`, { cwd: s.dir, env: { ...process.env, NODE_PATH: path.resolve('node_modules') } })
    .then((x) => ({ ok: true, text: x.stdout }), (e) => ({ ok: false, text: `${e.stdout}${e.stderr}` }));
  check('export: the exported spec passes against the same pages', run.ok, run.text);
}

await s.close();
app.close();
process.exit(done() ? 1 : 0);
