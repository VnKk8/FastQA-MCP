// What the listing shows is what is on the page: a control without a native role or tag, a short value that repeats, a
// list whose order changed, lines that came back after an act, what lies on top of a long page; and the first clean QA
// line says what "clean" covers. End to end over MCP; the recorded flow is replayed and exported as well.
import http from 'node:http';
import { connect, suite } from './lib.mjs';

const { has, lacks, check, done } = suite('listing-truth');

const html = (title, body, script = '', style = '') => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title><style>body{margin:0;padding:20px}${style}</style></head><body>${body}<p role="status" id="st"></p><script>const st = document.getElementById('st'); const say = (t) => { st.textContent = t; };${script}</script></body></html>`;

const PRODUCTS = [['Apron', 30], ['Bowl', 10], ['Cup', 20], ['Dish', 15], ['Ewer', 25], ['Fork', 12], ['Gourd', 40], ['Hob', 35]];
const many = (n, word) => Array.from({ length: n }, (_, i) => `<button type="button">${word} ${i + 1}</button>`).join('');
const SHOP_HEAD = '<header><nav><a href="#home">Home</a> <a href="#deals">Deals</a> <a href="#cart">Cart</a></nav><label>Search <input name="q" value="oak desk"></label></header>';
const SHOP_FOOT = '<footer><h2>Help</h2><a href="#contact" onclick="say(\'contact opened\'); return false">Contact us</a><h2>About</h2><a href="#jobs">Jobs</a></footer>';

const pages = {
  // a shop: page numbers without href (a pointer cursor from a class), a basket's icon-only remove buttons without href
  // or tabindex, a row opened by an onclick attribute, a chip that takes focus, a list item that takes focus but is not
  // clickable, a clickable card that holds a link, nested clickables, and a hidden one
  '/shop': () => html('Shop', `<nav class="pages"><a tabindex="0" class="pg"><span>1</span></a><a tabindex="0" class="pg"><span>2</span></a><a tabindex="0" class="pg"><span>3</span></a></nav>
<div class="basket"><div class="row" id="r1"><span>Mug</span> <a class="btn"><svg width="16" height="16" viewBox="0 0 16 16"><path d="M2 2l12 12M14 2L2 14" stroke="black"/></svg></a></div>
<div class="row" id="r2"><span>Plate</span> <a class="btn"><svg width="16" height="16" viewBox="0 0 16 16"><path d="M2 2l12 12M14 2L2 14" stroke="black"/></svg></a></div></div>
<div class="open" onclick="say('row opened')">Open details</div>
<span tabindex="0" class="chip">Gift wrap</span>
<ul><li tabindex="0">Focusable note</li></ul>
<div class="card" style="cursor:pointer" onclick="say('card')"><h3>Card title</h3><a href="#more" onclick="say('read more');return false">Read more</a></div>
<div class="outer" tabindex="0" style="cursor:pointer" id="outer"><span tabindex="0" style="cursor:pointer">Inner part</span> Outer box</div>
<a class="btn" style="display:none" onclick="say('hidden')">Hidden one</a>`,
  `document.querySelectorAll('.pg').forEach((a) => a.addEventListener('click', () => say('page ' + a.textContent)));
document.querySelectorAll('.basket .btn').forEach((a) => a.addEventListener('click', () => a.closest('.row').remove()));
document.querySelector('.chip').addEventListener('click', () => say('gift wrap on'));
document.getElementById('outer').addEventListener('click', () => say('outer'));`,
  '.pg,.btn,.chip{cursor:pointer;padding:4px}'),
  // a table of counts: some cells hold one digit or one letter, one holds a dash, one stands empty
  '/counts': () => html('Counts', `<table><thead><tr><th>State</th><th>Hives</th><th>Grade</th></tr></thead><tbody>
<tr><td>Active</td><td>23</td><td>A</td></tr><tr><td>Wintering</td><td>7</td><td>B</td></tr><tr><td>Closed</td><td>4</td><td>–</td></tr><tr><td>Total</td><td>34</td><td></td></tr></tbody></table>
<p>Pages: <span>1</span> <span>|</span> <span>2</span></p>`),
  // three products at one price, a long legal line in the header and the footer, a heading twice
  '/prices': () => html('Prices', `<header><p>All prices include taxes and are shown in euro for every country we ship to.</p></header>
<h2>Offers</h2>${['Mug', 'Plate', 'Bowl'].map((p) => `<div class="item"><span class="name">${p}</span> <span class="price">12.00 EUR</span></div>`).join('')}<h2>Offers</h2>
<footer><p>All prices include taxes and are shown in euro for every country we ship to.</p></footer>`),
  // a product list: four of eight shown, sorted by name; a sort by price brings other items, "Reverse" only reorders,
  // a filter keeps some, "Nothing" changes nothing
  '/list': () => html('List', `<h1>Products</h1><button type="button" id="byPrice">Sort by price</button> <button type="button" id="byName">Sort by name</button>
<button type="button" id="rev">Reverse</button> <button type="button" id="cheap">Only under 20</button> <button type="button" id="noop">Nothing</button>
<ul id="list"></ul><footer><a href="#about">About</a> <a href="#help">Help</a> <a href="#terms">Terms</a> <a href="#privacy">Privacy</a> <a href="#jobs">Jobs</a></footer>`,
  `const all = ${JSON.stringify(PRODUCTS)}; let shown = [];
const draw = () => { document.getElementById('list').innerHTML = shown.map(([n, p]) => '<li><a href="#' + n + '">' + n + '</a> <span>' + p + '.00 EUR</span></li>').join(''); };
const top4 = (cmp) => { shown = [...all].sort(cmp).slice(0, 4); draw(); };
const byName = (a, b) => a[0].localeCompare(b[0]); const byPrice = (a, b) => a[1] - b[1];
top4(byName);
document.getElementById('byPrice').onclick = () => top4(byPrice);
document.getElementById('byName').onclick = () => top4(byName);
document.getElementById('rev').onclick = () => { shown.reverse(); draw(); };
document.getElementById('cheap').onclick = () => { shown = shown.filter(([, p]) => p < 20); draw(); };
document.getElementById('noop').onclick = () => {};`),
  // thirty items reversed
  '/long-list': () => html('Long list', `<button type="button" id="rev">Reverse</button><ul id="list">${Array.from({ length: 30 }, (_, i) => `<li><a href="#i${i + 1}">Item ${i + 1}</a></li>`).join('')}</ul>`,
    "document.getElementById('rev').onclick = () => { const l = document.getElementById('list'); [...l.children].reverse().forEach((li) => l.appendChild(li)); };"),
  // pages for the QA line
  '/plain': () => html('Plain', '<h1>Plain</h1><button type="button" onclick="say(\'ok\')">Go</button>'),
  '/noisy': () => html('Noisy', '<h1>Noisy</h1><button type="button" onclick="say(\'ok\')">Go</button>', "console.error('broken widget');"),
  // long pages: a dialog at the end of the document, the same with its content in a frame, none, a short one
  '/long-dialog': () => html('Long dialog', `<h1>Front page</h1>${many(300, 'Story')}
<div role="dialog" aria-modal="true" aria-label="Privacy choices" style="position:fixed;inset:20% 20%;background:#fff;border:1px solid"><h2>Your privacy</h2><button type="button" onclick="say('accepted')">Accept all</button><button type="button">Reject all</button></div>
<div role="dialog" style="display:none"><button type="button">Closed dialog button</button></div>`),
  '/long-frame': () => html('Long frame', `<h1>Front page</h1>${many(300, 'Story')}
<iframe id="cmp" title="Privacy choices" src="/consent" style="position:fixed;top:0;left:0;width:100%;height:100%;border:0"></iframe>
<iframe id="ad" title="Ad" src="/ad" style="position:fixed;bottom:0;right:0;width:200px;height:80px;border:0"></iframe>`),
  '/consent': () => html('Consent', '<h2>Your privacy</h2><button type="button" onclick="say(\'accepted\')">Accept all</button><button type="button">Reject all</button><a href="#more">More options</a>'),
  '/ad': () => html('Ad', '<a href="#ad">Buy now ad</a>'),
  '/long': () => html('Long', `<h1>Front page</h1>${many(300, 'Story')}`),
  // a results page: a heading with nothing inside it, a status line, item headings, a control, a note
  '/results': () => html('Results', `<header><h2>Site header</h2></header>
<main><h1>262 items for "desk"</h1><p role="status">Sorted by price</p><button type="button" id="buy">Buy</button>
<h3>Desk lamp</h3><h3>Desk mat</h3><section class="more"><h3>Nested desk</h3><p class="note">Ships in two days</p></section></main>`),
  '/short-dialog': () => html('Short dialog',`<h1>Front page</h1>${many(5, 'Story')}<dialog open><h2>Newsletter</h2><button type="button">Subscribe</button></dialog>`),
  // B1, B2: a long results page (about 600 lines, a few dozen on the screen), its header and footer on a short page too
  '/catalog': () => html('Catalog', `${SHOP_HEAD}<main><h1>300 items for "desk"</h1><p style="display:none">secret zebra note</p>
${Array.from({ length: 300 }, (_, i) => `<div class="card"><h3>Desk ${i + 1}</h3><span class="price">£${(10 + i / 100).toFixed(2)}</span> <button type="button">Add to basket</button></div>`).join('')}</main>${SHOP_FOOT}`,
  '', '.card{height:60px}'),
  '/catalog-b': () => html('Catalog B', `${SHOP_HEAD}<main><h1>Order</h1><button type="button">Pay now</button></main>${SHOP_FOOT}`),
  // text that one line of the page shows and its markup holds in pieces: a price in three elements, a struck price and a
  // new one, a table row of a label and its value
  '/pieces': () => html('Pieces', `<main><h1>Basket</h1>
<div class="card"><h3>Oak shelf</h3><span class="price"><span class="cur">£</span><span class="int">12</span><sup>.99</sup></span> <button type="button">Add to basket</button></div>
<div class="card"><h3>Pine shelf</h3><div class="was"><del>£15</del> <ins>£9</ins></div> <button type="button">Add to basket</button></div>
<div class="card"><h3>Elm shelf</h3><span class="price"><span class="cur">£</span><span class="int">12</span><sup>.99</sup></span> <a href="#elm"><span><i>£</i><b>1</b></span> off today</a></div>
<p class="count">Showing <b>24</b> of <b>310</b> items</p>
<label><input type="checkbox" checked> Grey</label> <label><input type="checkbox"> Oak</label>
<table><tr><td>Subtotal</td><td>21.99 EUR</td></tr><tr><th>Grand total</th><td><span>25</span><span>.98</span> EUR</td></tr>
<tr><td>Note</td><td>${'A long note about the delivery of this order. '.repeat(4)}</td></tr></table>
<h2>Delivery</h2><p>Free above 40 EUR</p></main>`),
  // text the page shows struck through: an old price by a class, by <del> around the amount, inside a line, a task
  // that is done; and text that is not struck: underlined, a <del> the page shows without its line, a box of its own
  // inside struck text (the browser does not draw the line through it)
  '/sale': () => html('Sale', `<main><h1>Sale</h1>
<div class="item"><span class="name">Coat</span> <span class="old">149.95 EUR</span> <span class="now">109.95 EUR</span></div>
<div class="item"><span class="name">Scarf</span> <del><span class="amount">80.00 EUR</span></del> <ins><span class="amount">60.00 EUR</span></ins></div>
<p class="line">Was <s>45.00 EUR</s> now 30.00 EUR</p>
<ul><li class="done-task">Buy milk</li><li>Call the bank</li></ul>
<div class="item"><span class="name">Hat</span> <span class="under">12.00 EUR</span></div>
<div class="item"><span class="name">Belt</span> <del class="plain"><span class="amount">19.00 EUR</span></del></div>
<div class="item"><span class="name">Sock</span> <del><span class="box">7.00 EUR</span></del></div></main>`,
  '', '.old,.done-task{text-decoration:line-through}.under{text-decoration:underline}del.plain{text-decoration:none}.box{display:inline-block}'),
};

const app = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  const body = pages[u.pathname]?.();
  res.writeHead(body ? 200 : 404, { 'content-type': 'text/html', 'content-length': Buffer.byteLength(body ?? '') });
  res.end(body ?? '');
});
await new Promise((r) => app.listen(0, '127.0.0.1', r));
app.keepAliveTimeout = 120_000; // see bench/motion.mjs
const base = `http://127.0.0.1:${app.address().port}`;

const s = await connect({ prefix: 'fq-listing-' });
const act = (steps, extra = {}) => s.call('act', { steps, ...extra });
const refOf = (out, re) => { const m = new RegExp(`(e\\d+) ${re.source}`, 'm').exec(out); return m?.[1]; };
let out;

// ---------------------------------------------------------------- 1. a control without a native role or tag
{
  out = await s.call('open', { url: `${base}/shop` });
  has('clickable: page numbers without href are listed as links with their number', out, /e\d+ link "1"\n/, /e\d+ link "2"\n/, /e\d+ link "3"\n/);
  has('clickable: an icon-only remove button without href or tabindex is listed, without a name', out, /\ne\d+ link\ne\d+ link\n/);
  has('clickable: an element with onclick is listed with its tag as the role word', out, /e\d+ div "Open details"/);
  has('clickable: an element that takes focus and has a pointer cursor is listed', out, /e\d+ span "Gift wrap"/);
  lacks('clickable: a list item that takes focus but is not clickable is not listed as a control', out, /e\d+ \w+ "Focusable note"/);
  lacks('clickable: a clickable card that holds a link is not listed, the link is', out, /e\d+ div "Card title/);
  has('…the link in the card is listed as before', out, /e\d+ link "Read more"/);
  has('clickable: an inner part whose pointer starts on its parent is not listed; the parent is', out, /e\d+ div "Inner part Outer box"/);
  lacks('…the inner part is not listed on its own', out, /e\d+ span "Inner part"/);
  lacks('clickable: a hidden one is not listed', out, 'Hidden one');

  const two = refOf(out, /link "2"/);
  out = await act([{ do: 'click', target: two }, { do: 'expect_text', value: 'page 2' }]);
  has('clickable: a step acts on a page number by its ref', out, /^PASSED 2\/2/);
  out = await act([{ do: 'click', target: 'Gift wrap' }, { do: 'expect_text', value: 'gift wrap on' }, { do: 'click', target: 'Open details' }, { do: 'expect_text', value: 'row opened' }]);
  has('clickable: a step acts on them by their name', out, /^PASSED 4\/4/);

  // recorded, replayed and exported
  out = await s.call('open', { url: `${base}/shop` });
  const three = refOf(out, /link "3"/);
  const remove = /\n(e\d+) link\n/.exec(out)?.[1];
  await s.call('flow', { action: 'start' });
  out = await act([{ do: 'click', target: three }, { do: 'expect_text', value: 'page 3' }, { do: 'click', target: remove }, { do: 'expect_hidden', target: 'Mug' }]);
  has('clickable: the icon-only remove button is clicked by its ref', out, /^PASSED 4\/4/);
  await s.call('flow', { action: 'save', name: 'shop-clickables' });
  const run = await s.call('flow', { action: 'run', name: 'shop-clickables' });
  has('clickable: a replay of the recording passes', run, '1/1 flows passed');
  const spec = await s.call('flow', { action: 'export', name: 'shop-clickables' });
  has('clickable: the export clicks them by a selector', spec, /\.click\(\)/);
  lacks('…never by an ARIA role they do not have', spec, /getByRole\('link', \{ name: "3"/);
}

// ---------------------------------------------------------------- 2. a short value that repeats stays in its place
{
  await s.call('open', { url: `${base}/prices` });
  out = await s.call('snapshot', { mode: 'full' });
  check('full text: a price shown by three products is listed three times', (out.match(/· "12\.00 EUR"/g) ?? []).length === 3, out);
  check('full text: a long line repeated in the header and the footer is listed once', (out.match(/All prices include taxes/g) ?? []).length === 1, out);
  // listed once until a second card under the same title read as part of the first (repeated-value.mjs)
  check('full text: a heading that stands twice is listed where it stands, both times', (out.match(/h2 "Offers"/g) ?? []).length === 2, out);
  // a cell of one digit was no line: "Wintering | 7" read as a row with an empty cell, and a column could not be added up
  await s.call('open', { url: `${base}/counts` });
  out = await s.call('snapshot', { mode: 'full' });
  has('full text: a cell of one digit is listed in its row', out, /· "Wintering"\n· "7"\n· "B"\n· "Closed"\n· "4"\n/);
  has('full text: …and a cell of one letter', out, /· "23"\n· "A"\n/);
  lacks('full text: a dash or a bar alone is still no line', out, '· "–"', '· "|"');
  lacks('full text: one digit outside of a table is no line, as before', out, '· "1"', '· "2"');
}

// ---------------------------------------------------------------- 3. order, and the lines that came back
{
  out = await s.call('open', { url: `${base}/list` });
  has('list: four products by name', out, /link "Apron"\n.*link "Bowl"\n.*link "Cup"\n.*link "Dish"/);

  out = await act([{ do: 'click', target: 'Reverse' }]);
  lacks('reorder: a list in another order is not "no visible changes"', out, '(no visible changes)');
  has('reorder: the result says the order changed and gives the new order, with refs', out, /order changed, now:\n~ e\d+ link "Dish"\n~ e\d+ link "Cup"\n~ e\d+ link "Bowl"\n~ e\d+ link "Apron"/);
  console.log(`--- reorder result (${out.length} chars) ---\n${out}`);

  out = await act([{ do: 'click', target: 'Sort by name' }, { do: 'click', target: 'Sort by price' }]);
  has('sort with other items: the new and the moved lines stand in their new order', out, /order changed, now:\n~ e\d+ link "Bowl"\n\+ e\d+ link "Fork"\n~ e\d+ link "Dish"\n~ e\d+ link "Cup"/);
  has('…and what is gone is said', out, /\n- e\d+ link "Apron"/);
  console.log(`--- sort with other items (${out.length} chars) ---\n${out}`);

  out = await act([{ do: 'click', target: 'Only under 20' }]);
  has('filter: what is gone is said', out, /\n- e\d+ link "Cup"/);
  lacks('…and the order did not change', out, 'order changed');
  console.log(`--- filter (${out.length} chars) ---\n${out}`);

  // the folded listing: a line that was not on the page before the act is listed, though the session showed it earlier
  out = await act([{ do: 'click', target: 'Sort by name' }], { snapshot: 'full' });
  has('came back: lines not in the previous listing are listed, though shown earlier in the session', out, '--- page now ---', /\ne\d+ link "Apron"/, /link "Cup"/);
  has('…the lines that stayed are folded', out, /… \d+ lines as listed before in this session/);
  console.log(`--- came back, folded (${out.length} chars) ---\n${out}`);
  out = await act([{ do: 'click', target: 'Reverse' }], { snapshot: 'full' });
  has('folded listing: the new order is given as well', out, '--- page now ---', /order changed, now:\n~ e\d+ link "Dish"\n~ e\d+ link "Cup"\n~ e\d+ link "Bowl"\n~ e\d+ link "Apron"/);
  console.log(`--- reorder, folded (${out.length} chars) ---\n${out}`);

  out = await act([{ do: 'click', target: 'Nothing' }]);
  has('no reorder: nothing is added when the order did not change', out, '(no visible changes)');
  lacks('…no order line', out, 'order changed');
  out = await act([{ do: 'click', target: 'Nothing' }], { snapshot: 'full' });
  lacks('…in the folded listing neither', out, 'order changed');

  await s.call('open', { url: `${base}/long-list` });
  out = await act([{ do: 'click', target: 'Reverse' }]);
  check('long reorder: at most 20 lines of the new order', (out.match(/\n~ e\d+ link "Item/g) ?? []).length === 20, out);
  has('…they start with the new first line', out, /order changed, now:\n~ e\d+ link "Item 30"\n/);
  has('…and the rest is counted', out, '… 10 more in the new order: snapshot lists all');
}

// ---------------------------------------------------------------- 4. the first clean QA line says what clean covers
{
  const c = await connect({ prefix: 'fq-listing-qa-' });
  const CLEAN_NOTE = 'QA: clean (no failed request to the site, no JS or console error; whether the content is right is not checked) · ';
  out = await c.call('open', { url: `${base}/plain` });
  has('clean: the first clean line of a session says what clean covers', out, CLEAN_NOTE);
  check('…in at most 100 characters', /\(([^)]*)\)/.exec(CLEAN_NOTE)[0].length <= 100);
  out = await c.call('act', { steps: [{ do: 'click', target: 'Go' }, { do: 'expect_text', value: 'ok' }] });
  has('clean: a later clean line is as before', out, /\nQA: clean · \d+ requests? observed/);
  out = await c.call('open', { url: `${base}/plain`, fresh: true });
  has('clean: a fresh context of the same session does not say it again', out, /\nQA: clean · \d+ requests? observed/);
  out = await c.call('open', { url: `${base}/plain`, lane: 'other' });
  has('clean: another lane gets it once as well', out, CLEAN_NOTE);
  await c.call('close', { lane: 'other' });
  await c.close();

  const d = await connect({ prefix: 'fq-listing-qa2-' });
  out = await d.call('open', { url: `${base}/noisy` });
  has('not clean: a line with a finding is not changed', out, /\nQA: 1 new candidate finding/);
  lacks('…and says nothing about what clean covers', out, 'no failed request');
  out = await d.call('act', { steps: [{ do: 'click', target: 'Go' }] });
  has('a quiet line with an open lead is not changed either', out, /\nQA: no new findings · 1 earlier candidate still open/);
  lacks('…and says nothing about what clean covers', out, 'no failed request');
  await d.close();

  // A result whose own step failed is never "clean": what was asked for did not happen, whatever the network says.
  const e = await connect({ prefix: 'fq-listing-qa3-' });
  out = await e.call('open', { url: 'not a url' });
  has('a failed open: the step is said to have failed', out, '✗ goto');
  lacks('…and its QA line does not say clean', out, 'QA: clean');
  has('…it says that nothing was found, as a result with a failed check does', out, /\nQA: no findings · /);
  out = await e.call('open', { url: `${base}/plain` });
  has('…and the first open that works still says what clean covers', out, CLEAN_NOTE);
  out = await e.call('act', { steps: [{ do: 'click', target: 'No such control', timeout: 300 }], snapshot: 'none' });
  has('a failed action with no assertion: the step is said to have failed', out, '✗ click "No such control"');
  lacks('…and its QA line does not say clean', out, 'QA: clean');
  has('…it says that nothing was found', out, /\nQA: no findings · /);
  out = await e.call('act', { steps: [{ do: 'click', target: 'Go' }], snapshot: 'none' });
  has('…and the next result that works is clean again', out, /\nQA: clean · /);
  await e.close();
}

// ---------------------------------------------------------------- 5. what lies on top of a long page
{
  // B1: the cut line names seek as the cheap way to find one line
  const CUT = '… (truncated; snapshot {seek:"text"} finds one line; root=<css> lists a part)';
  out = await s.call('open', { url: `${base}/long-dialog` });
  has('long page, dialog at the end: the dialog is listed with its controls', out, /e\d+ button "Accept all"/, /e\d+ button "Reject all"/, 'h2 "Your privacy"');
  // 300 buttons in a row all stand on the screen: its first 100 lines are listed and the rest counted (1.0.12)
  has('…and the line under the listing says it is included', out, /… \d+ more lines on the screen, under "Front page": the dialog on top is listed; snapshot \{seek:"text"\} finds one line; snapshot lists the page/);
  lacks('…a closed dialog is not', out, 'Closed dialog button');
  out = await act([{ do: 'click', target: 'Accept all' }, { do: 'expect_text', value: 'accepted' }]);
  has('…and it can be acted on', out, /^PASSED 2\/2/);

  out = await s.call('open', { url: `${base}/long-frame` });
  has('long page, dialog in a frame: the frame on top is listed with its controls', out, /frame "Privacy choices"/, /e\d+ button "Accept all"/, /e\d+ link "More options"/);
  has('…and the line under the listing says it is included, and counts the other frame', out, /… \d+ more lines and 1 frame on the screen, under "Front page": the frame on top is listed; snapshot \{seek:"text"\} finds one line; snapshot lists the page/);
  lacks('…a frame that is not on top stays cut', out, 'Buy now ad');

  out = await s.call('open', { url: `${base}/long` });
  has('long page without a dialog: its first 100 lines and a count', out, 'button "Story 99"', /… 201 more lines on the screen, under "Front page": snapshot \{seek:"text"\} finds one line; snapshot lists the page/);
  lacks('…nothing more', out, 'on top', 'button "Story 100"');
  out = await s.call('snapshot', {});
  has('…and snapshot is cut as before', out, CUT, /e\d+ button "Story 2\d\d"/);

  out = await s.call('open', { url: `${base}/short-dialog` });
  has('short page with a dialog: listed as before', out, 'dialog "Newsletter Subscribe"', /e\d+ button "Subscribe"/);
  lacks('…no truncation line', out, 'truncated');
}

// ---------------------------------------------------------------- 6. snapshot root: the root itself and every match (A3)
{
  await s.call('open', { url: `${base}/results` });
  out = await s.call('snapshot', { root: 'h1' });
  has('root: a heading as the root lists the heading itself', out, 'h1 "262 items for \\"desk\\""');
  out = await s.call('snapshot', { root: '#buy' });
  has('root: a control as the root lists the control', out, /e\d+ button "Buy"/);
  out = await s.call('snapshot', { root: 'main h1, main [role=status], main h3' });
  has('root: a selector that matches several elements lists each of them, in document order', out,
    /h1 "262 items for \\"desk\\""\nstatus "Sorted by price"\nh3 "Desk lamp"\nh3 "Desk mat"\nh3 "Nested desk"/);
  lacks('root: …and nothing outside them', out, 'Site header', 'button "Buy"');
  out = await s.call('snapshot', { root: 'main, main h3, section' });
  check('root: no element twice when one match contains another', (out.match(/h3 "Desk lamp"/g) ?? []).length === 1 && (out.match(/h3 "Nested desk"/g) ?? []).length === 1, out);
  has('…and what is inside the outer match is listed', out, /e\d+ button "Buy"/);
  out = await s.call('snapshot', { root: '.note', mode: 'full' });
  has('root: in full mode a text block as the root gives its own text', out, '· "Ships in two days"');
  out = await s.call('snapshot', { root: '.nothing-here' });
  has('root: a root that matches nothing still says so', out, 'No element matches root ".nothing-here"');
}

// ---------------------------------------------------------------- 7. seek: only the lines that match (B1)
{
  await s.call('open', { url: `${base}/catalog` });
  out = await s.call('snapshot', { seek: 'items for' });
  has('seek: plain text gives the line that holds it', out, 'h1 "300 items for \\"desk\\""');
  lacks('seek: …and nothing else of the page', out, 'Desk 1"', 'Add to basket', 'url:');
  check('seek: …in a few characters', out.length < 200, `${out.length} chars\n${out}`);
  out = await s.call('snapshot', { seek: 'CONTACT us' });
  has('seek: any letter case, over the whole page (past the 250 lines a listing shows)', out, /^e\d+ link "Contact us"$/m);
  const contact = refOf(out, /link "Contact us"/);
  out = await act([{ do: 'click', target: contact }, { do: 'expect_text', value: 'contact opened' }]);
  has('seek: a control line carries a ref that act uses', out, /^PASSED 2\/2/);
  out = await s.call('snapshot', { seek: 'oak desk' });
  has('seek: a value is searched too', out, /e\d+ textbox "Search" ="oak desk"/);
  out = await s.call('snapshot', { seek: '£10.05', mode: 'interactive' });
  has('seek: visible text is searched whatever the mode', out, '· "£10.05"');
  out = await s.call('snapshot', { seek: '/^Desk \\d$/' });
  check('seek: a regular expression is used as written', (out.match(/^h3 "Desk \d"$/gm) ?? []).length === 9 && !out.includes('Desk 10'), out);
  out = await s.call('snapshot', { seek: '/£10\\.\\d\\d/' });
  check('seek: at most 20 lines', (out.match(/^· "£10\.\d\d"$/gm) ?? []).length === 20, out);
  has('seek: …in document order', out, /^· "£10\.00"\n· "£10\.01"\n/);
  has('seek: …and the last line says how many more match and how to get them', out, /\n… 80 more lines match: a narrower pattern or root gives the rest$/);
  out = await s.call('snapshot', { seek: 'zebra' });
  has('seek: no match says so in one line, with how many lines were searched', out, /^no line matches "zebra" \(\d{3} lines searched; hidden text is not listed\)$/);
  lacks('seek: …and never says the text is not on the page', out, 'not on the page');
  out = await s.call('snapshot', { seek: '/desk(/' });
  has('seek: a pattern that is not valid is refused with the reason', out, /^seek "\/desk\(\/" is not a valid regular expression \(/);
  out = await s.call('snapshot', { seek: 'contact', root: 'footer' });
  has('seek: root narrows it', out, /e\d+ link "Contact us"/);
  out = await s.call('snapshot', { seek: 'contact', root: 'header' });
  has('seek: …a root without the text says none matches there', out, /^no line matches "contact" in "header" \(\d lines searched/);

  // a line of the page that its markup holds in pieces is one line for seek, as it is for a person
  await s.call('open', { url: `${base}/pieces` });
  out = await s.call('snapshot', { seek: '£12.99' });
  check('seek pieces: a price in three elements is found as the line a person reads, once per place', out === '· "£12.99"\n· "£12.99"', out);
  out = await s.call('snapshot', { seek: '/^£12\\.99$/' });
  has('seek pieces: …and a regular expression is matched against that line', out, /^· "£12\.99"$/m);
  out = await s.call('snapshot', { seek: '£' });
  has('seek pieces: text in elements a listing gives no line (a struck price and the new one) is found', out, '· "£15 £9"');
  check('seek pieces: …the smallest line that holds the match, not the boxes around it', !out.includes('Oak shelf') && !out.includes('Basket'), out);
  check('seek pieces: …and text inside a control is its control\'s line, with a ref', /^e\d+ link "£1 off today"$/m.test(out) && !/^· "£1"$/m.test(out), out);
  out = await s.call('snapshot', { seek: '24 of 310' });
  check('seek pieces: a line with text of its own is given as before, once', out === '· "Showing 24 of 310 items"', out);
  out = await s.call('snapshot', { seek: 'grand total' });
  check('seek row: a label in a short table row comes with its value', out === '· "Grand total 25.98 EUR"', out);
  out = await s.call('snapshot', { seek: 'total 25.98' });
  check('seek row: …and a match across the cells of the row is found', out === '· "Grand total 25.98 EUR"', out);
  out = await s.call('snapshot', { seek: 'EUR' });
  check('seek row: each row once, however many of its cells match', (out.match(/Subtotal 21\.99 EUR/g) ?? []).length === 1 && (out.match(/Grand total 25\.98 EUR/g) ?? []).length === 1 && out.includes('· "Free above 40 EUR"'), out);
  out = await s.call('snapshot', { seek: 'long note' });
  has('seek row: a long row stays the cell that matches', out, /^· "A long note about the delivery/);
  lacks('seek row: …without the other cells', out, '"Note');
  // the line as the listing shows it is searched too: a role, a heading level
  out = await s.call('snapshot', { seek: 'checkbox' });
  check('seek line: a role finds the controls of that role', /^e\d+ checkbox "Grey"[^\n]*\ne\d+ checkbox "Oak"[^\n]*$/.test(out), out);
  out = await s.call('snapshot', { seek: '/^h[12] /' });
  check('seek line: a regular expression is matched against the line as shown as well', out === 'h1 "Basket"\nh2 "Delivery"', out);
  out = await s.call('snapshot', { seek: '/^button "Add/' });
  check('seek line: …a control\'s role and name as its line gives them', (out.match(/^e\d+ button "Add to basket"$/gm) ?? []).length === 2, out);

  // seek shows a few lines: only those count as shown, for a later fold and for the next diff
  const f = await connect({ prefix: 'fq-listing-seek-' });
  await f.call('open', { url: `${base}/results` });
  await f.call('act', { steps: [{ do: 'goto', value: `${base}/catalog` }], snapshot: 'none' });
  out = await f.call('snapshot', { seek: 'Contact us' });
  has('seek fold: the line is found', out, /e\d+ link "Contact us"/);
  out = await f.call('act', { steps: [{ do: 'goto', value: `${base}/catalog-b` }] });
  has('seek fold: a later page lists the lines seek did not show', out, 'link "Home"', 'link "Deals"', 'link "Jobs"');
  lacks('seek fold: …nothing is folded as listed before', out, 'lines as listed before');
  out = await f.call('snapshot', { seek: 'Pay' });
  out = await f.call('act', { steps: [{ do: 'click', target: 'Pay now' }] });
  has('seek diff: the next act on the page compares with the page, not with the lines seek gave', out, '(no visible changes)');
  await f.close();
}

// ---------------------------------------------------------------- 8. a long page: what is on the screen first (B2)
{
  // a page that fits is listed exactly as before: the open result's listing is the snapshot tool's, character for character
  const g = await connect({ prefix: 'fq-listing-fit-' });
  const opened = await g.call('open', { url: `${base}/results` });
  const listed = await g.call('snapshot', {});
  check('fits: a page under the cut is listed by open exactly as by snapshot', opened.startsWith(`${listed}\n`), `--- open ---\n${opened}\n--- snapshot ---\n${listed}`);
  const openedList = await g.call('open', { url: `${base}/list` });
  check('fits: …a second page too', openedList.startsWith(`${await g.call('snapshot', {})}\n`), openedList);
  await g.close();

  const all = await s.call('snapshot', {});
  out = await s.call('open', { url: `${base}/catalog` });
  has('screen: open lists what is on the screen', out, 'link "Home"', 'h1 "300 items for \\"desk\\""', 'h3 "Desk 1"', /e\d+ button "Add to basket"/);
  lacks('screen: …and not what lies below it', out, 'h3 "Desk 200"', 'link "Contact us"');
  has('screen: one line says how many more lines lie outside the screen, under which headings, and how to reach them', out,
    /\n… \d{3} more lines outside the screen, under [^\n]*"Help"[^\n]*: snapshot \{seek:"text"\} finds one line; snapshot lists the page\n/);
  lacks('screen: …no truncation line', out, '(truncated');
  console.log(`--- open of a long page (${out.length} chars, snapshot ${all.length} chars) ---\n${out}`);
  out = await s.call('snapshot', {});
  has('screen: snapshot keeps document order and the cut', out, 'h3 "Desk 50"', '\n… (truncated; snapshot {seek:"text"} finds one line; root=<css> lists a part)');
  lacks('screen: …and its own cut line', out, 'outside the screen');
  out = await act([{ do: 'click', target: 'Contact us' }, { do: 'expect_text', value: 'contact opened' }]);
  has('screen: a footer link that was not listed is clicked by its name', out, /^PASSED 2\/2/);
  await s.call('open', { url: `${base}/results` });
  out = await act([{ do: 'goto', value: `${base}/catalog` }]);
  has('screen: an act that arrives at a long page lists its screen too', out, '--- navigated, new page ---', /\n… \d{3} more lines outside the screen/);
  lacks('screen: …not the rest', out, 'h3 "Desk 200"');
  out = await act([{ do: 'click', target: 'Nothing here', timeout: 300 }]);
  has('screen: a failed step lists the screen', out, '--- page now ---', /\n… \d{3} more lines outside the screen/);
  out = await s.call('open', { url: `${base}/long-dialog` });
  out = await s.call('snapshot', {});
  has('screen: the dialog on top of a long page is still listed after the cut of a snapshot', out, /e\d+ button "Accept all"/, '… (truncated; the dialog on top is listed;');
}

// ---------------------------------------------------------------- 9. text the page shows struck through says so
{
  await s.call('open', { url: `${base}/sale` });
  out = await s.call('snapshot', { mode: 'full' });
  has('struck: an old price struck by a class says so', out, /^· "149\.95 EUR" \[struck through\]$/m);
  has('struck: …and the price beside it is listed as before', out, /^· "109\.95 EUR"$/m);
  has('struck: an amount inside <del> says so, the one inside <ins> does not', out, /^· "80\.00 EUR" \[struck through\]$/m, /^· "60\.00 EUR"$/m);
  has('struck: a line with a struck part names the part', out, /^· "Was 45\.00 EUR now 30\.00 EUR" \[struck through: "45\.00 EUR"\]$/m);
  has('struck: text that is no price (a task that is done) says so too', out, /^· "Buy milk" \[struck through\]$/m, /^· "Call the bank"$/m);
  has('struck: underlined text is not marked', out, /^· "12\.00 EUR"$/m);
  has('struck: a <del> the page shows without its line is not marked', out, /^· "19\.00 EUR"$/m);
  has('struck: a box of its own inside struck text, which the browser draws no line through, is not marked', out, /^· "7\.00 EUR"$/m);
  check('struck: the mark stands on the four struck lines only', (out.match(/\[struck through/g) ?? []).length === 4, out);
  out = await s.call('snapshot', { seek: '149.95' });
  check('struck: a seek that finds the old price says it is struck', out === '· "149.95 EUR" [struck through]', out);
  out = await s.call('snapshot', { seek: '/\\d\\d\\.00 EUR/' });
  has('struck: …a seek over the amounts marks the struck ones', out, /^· "80\.00 EUR" \[struck through\]$/m, /^· "60\.00 EUR"$/m, /^· "Was 45\.00 EUR now 30\.00 EUR" \[struck through: "45\.00 EUR"\]$/m);
  await s.call('open', { url: `${base}/pieces` });
  out = await s.call('snapshot', { seek: '£15' });
  check('struck: a line seek puts together from pieces names its struck part', out === '· "£15 £9" [struck through: "£15"]', out);
  await s.call('open', { url: `${base}/prices` });
  out = await s.call('snapshot', { mode: 'full' });
  lacks('struck: a page with nothing struck says nothing of it', out, 'struck');
}

await s.close();
app.close();
process.exit(done() ? 1 : 0);
