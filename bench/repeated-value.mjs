// A long value that two records share: the same service in two rows of a table, the same description on two cards.
// A full listing gives a text of more than 40 characters once on a page, so that a legal line in the header and the
// footer is not said twice. Inside a record that rule took the value away from the second record: its row read as a
// row with an empty cell, and a tester reported the "empty cell" as a defect of the page. A record is a table row, a
// row of a grid, a list item, an article or a definition; a text is now listed once in each record that holds it, and
// once on the page outside of records, as before. Short values were always listed every time. End to end over MCP.
import http from 'node:http';
import { connect, suite } from './lib.mjs';

const { has, lacks, check, done } = suite('repeated-value');

const LONG = 'Seasonal inspection with brake and gear adjustment – basic scope';
const OTHER = 'Wheel replacement and truing with spoke tension check – front wheel';
const LEGAL = 'Prices include tax. Orders are handled on working days only.';
const doc = (t, b) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${t}</title></head><body>${b}</body></html>`;
const rows = [['A-101', 'Ada Stone', LONG, 'Open'], ['A-102', 'Ben Hale', OTHER, 'Open'], ['A-103', 'Cy Marsh', LONG, 'Done'], ['A-104', 'Di Frost', LONG, 'Open']];
const pages = {
  '/table': () => doc('Orders', `<h1>Orders</h1><table><thead><tr><th>No</th><th>Client</th><th>Service</th><th>State</th></tr></thead><tbody>${rows.map((r) => `<tr><td><a href="/o/${r[0]}">${r[0]}</a></td><td>${r[1]}</td><td>${r[2]}</td><td>${r[3]}</td></tr>`).join('')}</tbody></table>`),
  '/headers': () => doc('Plans', `<h1>Plans</h1><table><tbody>${['North', 'South'].map((n) => `<tr><th scope="row">${LONG}</th><td>${n} workshop</td></tr>`).join('')}</tbody></table>`),
  '/grid': () => doc('Grid', `<h1>Orders</h1><div role="table" aria-label="Orders">${rows.map((r) => `<div role="row"><div role="cell"><a href="/o/${r[0]}">${r[0]}</a></div><div role="cell">${r[1]}</div><div role="cell">${r[2]}</div></div>`).join('')}</div>`),
  '/cards': () => doc('Tools', `<h1>Tools</h1><ul>${['Drill', 'Saw', 'Ladder'].map((n, i) => `<li><h3><a href="/t/${i}">${n}</a></h3><p>${i === 1 ? OTHER : LONG}</p><p>${20 + i},00</p></li>`).join('')}</ul>`),
  '/articles': () => doc('News', `<h1>News</h1>${['First', 'Second'].map((n, i) => `<article><h2><a href="/n/${i}">${n} note</a></h2><p>${LONG}</p></article>`).join('')}`),
  '/terms': () => doc('Terms', `<h1>Terms</h1><dl><dt>Pickup</dt><dd>${LONG}</dd><dt>Return</dt><dd>${LONG}</dd></dl>`),
  // the rule that stays: the same line in the header and the footer, outside of any record, is listed once
  '/frame': () => doc('Shop', `<header><p>${LEGAL}</p></header><main><h1>Shop</h1><p>Two goods today.</p></main><footer><p>${LEGAL}</p></footer>`),
  // one record that says the same thing twice gives it once
  '/twice': () => doc('Note', `<h1>Notes</h1><ul><li><p>${LONG}</p><p>${LONG}</p><a href="/x">More</a></li></ul>`),
  // a value that also stands above the table as free text: the row still has its cell
  '/intro': () => doc('Offer', `<h1>Offer</h1><p>${LONG}</p><table><tbody><tr><td><a href="/o/1">A-201</a></td><td>${LONG}</td></tr></tbody></table><p>${LONG}</p>`),
  // two records of one title: two tools of the same name at different prices, as articles and as list items
  '/titles': () => doc('Tools', `<h1>Tools</h1><section>${[['Cordless drill', '49.00'], ['Cordless drill', '59.00'], ['Hand saw', '12.00']].map(([n, p]) => `<article><h3>${n}</h3><p>${p}</p><button type="button">Borrow</button></article>`).join('')}</section>`),
  '/titled-items': () => doc('Tools', `<h1>Tools</h1><ul>${['49.00', '59.00'].map((p, i) => `<li><h3>Cordless drill</h3><span>${p}</span> <a href="/t/${i}">Details</a></li>`).join('')}</ul>`),
  // a badge with a role in every row
  '/badges': () => doc('Loans', `<h1>Loans</h1><table><tbody>${[['L-1', 'Overdue'], ['L-2', 'Overdue'], ['L-3', 'On time']].map(([n, b]) => `<tr><td><a href="/l/${n}">${n}</a></td><td><span role="status">${b}</span></td></tr>`).join('')}</tbody></table>`),
  // parts of a page that are no records, under the same heading
  '/sections': () => doc('Report', `<h1>Report</h1><section><h2>Summary</h2><p>Open: 4</p></section><section><h2>Summary</h2><p>Closed: 9</p></section>`),
  // the rule that stays: a toast and the live region that repeats it for screen readers, outside of any record
  '/toast': () => doc('Saved', `<h1>Settings</h1><div role="status">Your changes were saved.</div><p>Nothing else.</p><div role="status" style="position:absolute;width:1px;height:1px;overflow:hidden">Your changes were saved.</div>`),
  '/many': () => doc('Many', `<h1>Many</h1><table><tbody>${Array.from({ length: 30 }, (_, i) => `<tr><td><a href="/o/${i}">B-${300 + i}</a></td><td>${LONG}</td></tr>`).join('')}</tbody></table>`),
};
const srv = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x'); res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  res.end((pages[u.pathname] ?? (() => doc('Record', '<h1>Record</h1><p>One record.</p>')))());
});
srv.keepAliveTimeout = 600_000;
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${srv.address().port}`;

const s = await connect({ prefix: 'fq-repeat-' });
const NL = String.fromCharCode(10);
const full = async (p) => { await s.call('open', { url: base + p, fresh: true, snapshot: 'none' }); return s.call('snapshot', { mode: 'full' }); };
const times = (r, t) => r.split(`· "${t}"`).length - 1;
const between = (r, a, b) => { const l = r.split(NL); const i = l.findIndex((x) => x.includes(a)); const j = b ? l.findIndex((x, k) => k > i && x.includes(b)) : l.length; return l.slice(i, j < 0 ? l.length : j).join(NL); };

// 1. the rows of a table
let r = await full('/table');
check('a table: the value two rows share is listed in each of the three rows that hold it', times(r, LONG) === 3, `said ${times(r, LONG)} times`);
has('…the first row has it', between(r, '"A-101"', '"A-102"'), LONG);
has('…the third row has it, and does not read as a row with an empty cell', between(r, '"A-103"', '"A-104"'), LONG);
has('…and the fourth', between(r, '"A-104"'), LONG);
check('…a value only one row has is listed once', times(r, OTHER) === 1, `said ${times(r, OTHER)} times`);
check('…a short value is listed in every row, as before', times(r, 'Open') === 3, `said ${times(r, 'Open')} times`);

// 2. other forms of a record
r = await full('/headers');
check('a row header two rows share is listed in both rows', times(r, LONG) === 2, `said ${times(r, LONG)} times`);
r = await full('/grid');
check('a grid built with roles: listed in each row that holds it', times(r, LONG) === 3, `said ${times(r, LONG)} times`);
r = await full('/cards');
check('cards in a list: the description two cards share is listed on both', times(r, LONG) === 2, `said ${times(r, LONG)} times`);
has('…the third card has it', between(r, '"Ladder"'), LONG);
r = await full('/articles');
check('articles: the text two of them share is listed in both', times(r, LONG) === 2, `said ${times(r, LONG)} times`);
r = await full('/terms');
check('a definition list: the same definition of two terms is listed under both', times(r, LONG) === 2, `said ${times(r, LONG)} times`);

// 3. what stays as it was
r = await full('/frame');
check('the same line in the header and the footer, outside of any record, is listed once', times(r, LEGAL) === 1, `said ${times(r, LEGAL)} times`);
r = await full('/twice');
check('one record that says the same thing twice gives it once', times(r, LONG) === 1, `said ${times(r, LONG)} times`);
r = await full('/intro');
check('a value that also stands twice outside the table: once for the free text, once for the row', times(r, LONG) === 2, `said ${times(r, LONG)} times`);
has('…the row has its cell', between(r, '"A-201"'), LONG);
r = await full('/many');
check('thirty rows with the same value: every row has it', times(r, LONG) === 30, `said ${times(r, LONG)} times`);
lacks('…and nothing in the result says a line was left out', r, 'more lines', 'not listed');

// 4. a title or a badge two records share
const lines = (x, t) => x.split(NL).filter((l) => l === t).length;
r = await full('/titles');
check('two cards of one title: the title is listed on both', lines(r, 'h3 "Cordless drill"') === 2, r);
has('…the first card holds its price and its button', between(r, 'h3 "Cordless drill"', 'h3 "Cordless drill"'), '· "49.00"', /e\d+ button "Borrow"/);
lacks('…and not the price of the second card', between(r, 'h3 "Cordless drill"', 'h3 "Cordless drill"'), '59.00');
const first = await s.call('open', { url: base + '/titles', fresh: true });
check('…and the listing of the page has both titles, each before its button', /h3 "Cordless drill"\ne\d+ button "Borrow"\nh3 "Cordless drill"\ne\d+ button "Borrow"\nh3 "Hand saw"/.test(first), first);
r = await full('/titled-items');
check('list items of one title: listed on both', lines(r, 'h3 "Cordless drill"') === 2, r);
r = await full('/badges');
check('a badge with a role in every row: listed in each row that has it', lines(r, 'status "Overdue"') === 2 && lines(r, 'status "On time"') === 1, r);
has('…the second row has its badge', between(r, '"L-2"', '"L-3"'), 'status "Overdue"');
r = await full('/sections');
check('two parts of a page under the same heading: the heading is listed for both', lines(r, 'h2 "Summary"') === 2, r);
has('…and each holds its own text', between(r, 'h2 "Summary"', 'h2 "Summary"'), 'Open: 4');
r = await full('/toast');
check('a status line the page repeats outside of records is listed once, as before', lines(r, 'status "Your changes were saved."') === 1, r);

await s.close();
srv.close();
process.exit(done() ? 1 : 0);
