// A word that was a link or a button in the last listing of a page, and stands on another view of that page as plain
// text: the "next page" of a list on its last page, as the default templates of several web frameworks write it. The
// text line gives the page's words, and a reader who saw the link a page earlier took the word for the link. The line
// now says what fastqa knows: `"Next" (a link before, text now)`. Two facts, no verdict: the word was the name of a
// link or button in the last listing of this path, and this listing, which is whole, gives no control of that name.
// Nothing is read from the word, its language or a class name; a control the page marks disabled is listed as before
// (`[disabled]`) and gets no note; a page of another path, a listing that was cut and a first look say nothing.
// End to end over MCP.
import http from 'node:http';
import { connect, suite } from './lib.mjs';

const { has, lacks, check, done } = suite('text-was-control');

const WORDS = { en: ['Next', 'Previous'], hu: ['Következő', 'Előző'], ar: ['التالي', 'السابق'] };
const INACTIVE = {
  span: (w) => `<li><span class="muted">${w}</span></li>`,
  // an item marked for assistive technology, the word in a span (a framework's default pager)
  marked: (w) => `<li class="disabled" aria-disabled="true"><span>${w}</span></li>`,
  nohref: (w) => `<li class="disabled"><a>${w}</a></li>`,
  native: (w) => `<li><button disabled>${w}</button></li>`,
  ariaLink: (w) => `<li><a href="#" aria-disabled="true" tabindex="-1">${w}</a></li>`,
  roleButton: (w) => `<li><div role="button" aria-disabled="true">${w}</div></li>`,
  handler: (w) => `<li><span onclick="location.href='?page=1'" style="cursor:pointer">${w}</span></li>`,
  focusable: (w) => `<li><span role="link" tabindex="0">${w}</span></li>`,
  shadow: (w) => `<li><pager-word data-w="${w}"></pager-word></li><script>customElements.define('pager-word', class extends HTMLElement { connectedCallback() { this.attachShadow({ mode: 'open' }).innerHTML = '<span>' + this.dataset.w + '</span>'; } });</script>`,
  omitted: () => '',
};
const doc = (title, body, lang = 'en') => `<!doctype html><html lang="${lang}"${lang === 'ar' ? ' dir="rtl"' : ''}><head><meta charset="utf-8"><title>${title}</title></head><body>${body}</body></html>`;
const list = (u) => {
  const n = Number(u.searchParams.get('page') ?? 1) || 1; const v = u.searchParams.get('v') ?? 'span'; const lang = u.searchParams.get('lang') ?? 'en';
  const [W, P] = WORDS[lang]; const q = (k) => `?page=${k}&v=${v}&lang=${lang}`;
  const rows = Array.from({ length: 3 }, (_, i) => { const k = (n - 1) * 3 + i + 1; return `<tr><td><a href="/detail/${k}">Item ${k}</a></td><td>${10 + k},00</td></tr>`; }).join('');
  return doc(`List ${n}`, `<h1>Items</h1><p>9 items</p><table><tr><th>Name</th><th>Price</th></tr>${rows}</table><nav aria-label="Pages"><ul>${n > 1 ? `<li><a href="${q(n - 1)}">${P}</a></li>` : INACTIVE[v](P)}${[1, 2, 3].map((k) => (k === n ? `<li><span aria-current="page">${k}</span></li>` : `<li><a href="${q(k)}">${k}</a></li>`)).join('')}${n < 3 ? `<li><a href="${q(n + 1)}">${W}</a></li>` : INACTIVE[v](W)}</ul></nav>`, lang);
};
const routes = {
  '/list': list,
  '/detail': (u) => doc('Record', `<h1>Record</h1><p>Item ${u.pathname.split('/')[2]}</p><p>A note on this record.</p><a href="/list?page=1">Back to the list</a>`),
  // the same word in a card that has nothing to do with the link
  '/cards': (u) => { const s = Number(u.searchParams.get('step') ?? 1); return doc(`Cards ${s}`, `<h1>Shop</h1><nav>${s < 3 ? '<a href="/offers">Offers</a> ' : ''}<a href="?step=${s + 1}">Onward ${s}</a></nav><div class="card"><p>Offers</p><p>Step ${s} of the tour.</p></div>`); },
  // a page that draws its pager again in place
  '/spa': () => doc('In place', `<h1>Feed</h1><p id="row">Entry 1</p><div id="pager"><button id="nx">Next</button></div><script>let n = 1; document.getElementById('pager').addEventListener('click', (e) => { if (e.target.id !== 'nx') return; n++; document.getElementById('row').textContent = 'Entry ' + n; if (n === 3) document.getElementById('pager').innerHTML = '<span>Next</span>'; });</script>`),
  // a list longer than a listing: the listing is cut before the pager
  '/long': (u) => { const n = Number(u.searchParams.get('page') ?? 1) || 1; return doc(`Long ${n}`, `<h1>Long list</h1><ul>${Array.from({ length: 300 }, (_, i) => `<li><a href="/detail/${n * 1000 + i}">Row ${n}-${i}</a></li>`).join('')}</ul><nav><ul>${n > 1 ? `<li><a href="?page=${n - 1}">Previous</a></li>` : ''}${n < 3 ? `<li><a href="?page=${n + 1}">Next</a></li>` : '<li><span>Next</span></li>'}</ul></nav>`); },
  '/six': (u) => { const s = Number(u.searchParams.get('step') ?? 1); const names = ['Alfa', 'Bravo', 'Charlie', 'Delta', 'Echo', 'Foxtrot']; return doc(`Six ${s}`, `<h1>Six</h1><ul>${names.map((x) => (s === 1 ? `<li><a href="/detail/1">${x}</a></li>` : `<li><span>${x}</span></li>`)).join('')}</ul><a href="?step=2">Onward</a>`); },
  // a page whose own text imitates the note
  '/fake': (u) => { const s = Number(u.searchParams.get('step') ?? 1); return doc(`Fake ${s}`, `<h1>Fake</h1>${s === 1 ? '<a href="/detail/2">Stay</a>' : '<p>Stay&quot; (a link before, text now)</p>'} <a href="?step=2">Onward</a>`); },
};
const srv = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x'); const h = routes['/' + u.pathname.split('/')[1]];
  res.writeHead(h ? 200 : 404, { 'content-type': 'text/html; charset=utf-8' }); res.end(h ? h(u) : 'not found');
});
srv.keepAliveTimeout = 600_000;
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${srv.address().port}`;

const s = await connect({ prefix: 'fq-waslink-' });
const open = (p, fresh = true) => s.call('open', { url: `${base}${p}`, ...(fresh ? { fresh: true } : {}) });
const act = (steps, extra = {}) => s.call('act', { steps, snapshot: 'none', ...extra });
const click = (target) => ({ do: 'click', target });
const note = (w, role = 'link') => `${JSON.stringify(w)} (a ${role} before, text now)`;
const NOTE = 'before, text now)';
const textOf = (r) => r.split('\n').filter((l) => l.includes('↳ text ')).join('\n');

// ── 1. the word a pager writes as plain text on its last page ───────────────────────────────────────────────
let r = await open('/list?page=2&v=span');
lacks('the first look at a page, the one before the last: the word is a link, and nothing is noted', r, NOTE);
r = await act([click('Next')]);
has('the last page: the word that was a link is said to be text now', textOf(r), note('Next'));
has('…and so is the number of the page, which was a link and marks the page now', textOf(r), note('3'));
lacks('…the rows of the list are text as before, without a note', textOf(r), '9 items" (', ',00" (');
r = await s.call('snapshot', {});
lacks('a listing of the same page afterwards repeats no note', r, NOTE);

await open('/list?page=2&v=span');
r = await s.call('act', { steps: [click('Next')] });
has('with the listing of what changed, where lines are folded as listed before: the note is in the text line', textOf(r), note('Next'));
lacks('…and the listing itself gives no control of that name', r, /e\d+ (link|button|span) "Next"/);

await open('/list?page=1&v=span');
r = await act([{ do: 'goto', value: `${base}/list?page=3&v=span` }]);
has('the last page reached by its address, after the first page was listed: the same note', textOf(r), note('Next'));
r = await open('/list?page=1&v=span');
has('a new open keeps what the session listed: the first page, after the last one, notes the word for the page before', textOf(r), note('Previous'));
r = await open('/list?page=3&v=span', false);
has('an open of another view of a page listed before: the same note', textOf(r), note('Next'));

await open('/list?page=2&v=span');
r = await act([click('Previous')]);
has('the first page: the word for the page before, a link a moment ago', textOf(r), note('Previous'));

// ── 2. the same in other markup and other languages: nothing is read from the word ──────────────────────────
for (const [v, what] of [['marked', 'a list item marked aria-disabled around a span'], ['shadow', 'a span in a shadow root']]) {
  await open(`/list?page=2&v=${v}`);
  r = await act([click('Next')]);
  has(`${what}: the note`, textOf(r), note('Next'));
}
for (const lang of ['hu', 'ar']) {
  await open(`/list?page=2&v=span&lang=${lang}`);
  r = await act([click(WORDS[lang][0])]);
  has(`a pager in another language (${lang}): the note, by the same two facts`, textOf(r), note(WORDS[lang][0]));
}

// ── 3. a control the page marks or keeps is listed, and gets no note ─────────────────────────────────────────
for (const [v, what, listed] of [['native', 'a disabled button', /e\d+ button "Next" \[disabled\]/], ['ariaLink', 'a link marked aria-disabled', /e\d+ link "Next" \[disabled\]/], ['roleButton', 'a role=button marked aria-disabled', /e\d+ button "Next" \[disabled\]/], ['handler', 'a span with a click handler', /e\d+ \S+ "Next"/], ['focusable', 'a focusable span with the role of a link', /e\d+ link "Next"/]]) {
  r = await open(`/list?page=3&v=${v}`);
  has(`${what}: listed as the control it is`, r, listed);
  await open(`/list?page=2&v=${v}`);
  r = await act([click('Next')]);
  lacks(`…and the word gets no note when the list comes to its last page`, r, note('Next'), note('Next', 'button'));
}
// A link without an address is no control and its words are not page text either, as before: the word is said
// nowhere, so there is nothing a note could stand at (a known limit of the text line, not changed here).
await open('/list?page=2&v=nohref');
r = await act([click('Next')]);
lacks('a link without an address: the word is not in the text line, and no note is made up for it', r, note('Next'));
await open('/list?page=2&v=omitted');
r = await act([click('Next')]);
lacks('a word the last page does not write at all: nothing to note', r, note('Next'));
has('…the page number is noted there all the same', textOf(r), note('3'));

// ── 4. where it must stay silent ─────────────────────────────────────────────────────────────────────────────
await open('/list?page=1&v=span');
r = await act([click('Item 2')]);
has('a record opened from the list is another page', r, '/detail/2');
lacks('…its text repeats the name that was a link in the list, and that is not noted', r, NOTE);

await open('/cards?step=1');
r = await act([click('Onward 1')]);
lacks('the same word in a card while the link is still there: no note', r, NOTE);
r = await act([click('Onward 2')]);
has('once the link is gone the word in the card is noted: it was a link in the last listing and is text now', textOf(r), note('Offers'));

await open('/long?page=2');
r = await act([click('Next')]);
check('a list longer than a listing', /\/long\?page=3/.test(r), r.slice(0, 300));
lacks('…its listing was cut, so what is a control now is not known: no note', r, NOTE);

await open('/six?step=1');
r = await act([click('Onward')]);
check('six links that became text: four are noted, the rest written plain', (textOf(r).match(/\(a link before, text now\)/g) ?? []).length === 4, textOf(r));
has('…the fifth and sixth are still said', textOf(r), '"Echo"', '"Foxtrot"');

await open('/fake?step=1');
r = await act([click('Onward')]);
has('a page whose own text imitates the note: its words stay inside the quotes', textOf(r), '"Stay\\" (a link before, text now)"');
lacks('…and no note of fastqa stands beside them', textOf(r), '"Stay" (a link before, text now)');

// ── 5. a pager drawn again in place ──────────────────────────────────────────────────────────────────────────
await open('/spa');
r = await act([click('Next')]);
lacks('a button that is still there after the click: no note', r, NOTE);
r = await act([click('Next')]);
has('the page replaced its button by the plain word: said with the role it had', textOf(r), note('Next', 'button'));
has('…under the text that is now on the page', textOf(r), 'Entry 3');

await s.close();
srv.close();
process.exit(done() ? 1 : 0);
