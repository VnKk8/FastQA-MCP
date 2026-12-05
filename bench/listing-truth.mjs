// What the listing shows is what is on the page: a control without a native role or tag, a short value that repeats, a
// list whose order changed, lines that came back after an act, what lies on top of a long page; and the first clean QA
// line says what "clean" covers. End to end over MCP; the recorded flow is replayed and exported as well.
import http from 'node:http';
import { connect, suite } from './lib.mjs';

const { has, lacks, check, done } = suite('listing-truth');

const html = (title, body, script = '', style = '') => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title><style>body{margin:0;padding:20px}${style}</style></head><body>${body}<p role="status" id="st"></p><script>const st = document.getElementById('st'); const say = (t) => { st.textContent = t; };${script}</script></body></html>`;

const PRODUCTS = [['Apron', 30], ['Bowl', 10], ['Cup', 20], ['Dish', 15], ['Ewer', 25], ['Fork', 12], ['Gourd', 40], ['Hob', 35]];
const many = (n, word) => Array.from({ length: n }, (_, i) => `<button type="button">${word} ${i + 1}</button>`).join('');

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
  check('full text: a heading that repeats keeps today\'s rule (once)', (out.match(/h2 "Offers"/g) ?? []).length === 1, out);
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
  const CLEAN_NOTE = 'QA: clean (no failed request to the site, no JS or console error) · ';
  out = await c.call('open', { url: `${base}/plain` });
  has('clean: the first clean line of a session says what clean covers', out, CLEAN_NOTE);
  check('…in at most 60 characters', /\(([^)]*)\)/.exec(CLEAN_NOTE)[0].length <= 60);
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
  const CUT = '… (truncated; use snapshot with root=<css> to scope)';
  out = await s.call('open', { url: `${base}/long-dialog` });
  has('long page, dialog at the end: the dialog is listed with its controls', out, /e\d+ button "Accept all"/, /e\d+ button "Reject all"/, 'h2 "Your privacy"');
  has('…and the truncation line says it is included', out, '… (truncated; the dialog on top is listed; use snapshot with root=<css> to scope)');
  lacks('…a closed dialog is not', out, 'Closed dialog button');
  out = await act([{ do: 'click', target: 'Accept all' }, { do: 'expect_text', value: 'accepted' }]);
  has('…and it can be acted on', out, /^PASSED 2\/2/);

  out = await s.call('open', { url: `${base}/long-frame` });
  has('long page, dialog in a frame: the frame on top is listed with its controls', out, /frame "Privacy choices"/, /e\d+ button "Accept all"/, /e\d+ link "More options"/);
  has('…and the truncation line says it is included', out, '… (truncated; the frame on top is listed; use snapshot with root=<css> to scope)');
  lacks('…a frame that is not on top stays cut', out, 'Buy now ad');

  out = await s.call('open', { url: `${base}/long` });
  has('long page without a dialog: truncated as before', out, CUT, /e\d+ button "Story 2\d\d"/);
  lacks('…nothing more', out, 'on top');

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

await s.close();
app.close();
process.exit(done() ? 1 : 0);
