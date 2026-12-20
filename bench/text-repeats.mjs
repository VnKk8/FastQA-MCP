// The text line of a result gives each text of the page once. Two rows that say the same were one piece, so a record
// that stands twice in a list read as one, and a step that only added one more of them, took one away or put the rows
// in another order brought no line at all: the result read as if the step had done nothing. A text that stands more
// than once now says how often ("…" (×2)), a step that changes how often says so ("…" (×3, was ×2)), and rows of text
// in another order are said as that, in their new order. Controls in another order were said before (listing-truth.mjs).
// Nothing is judged: whether two equal rows are a duplicate is for the reader. End to end over MCP.
import http from 'node:http';
import { connect, suite } from './lib.mjs';

const { has, lacks, check, done } = suite('text-repeats');

const doc = (title, body, script = '') => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title></head><body><h1>${title}</h1>${body}${script ? `<script>${script}</script>` : ''}</body></html>`;
const row = (c) => `<tr>${c.map((x) => `<td>${x}</td>`).join('')}</tr>`;
const pages = {
  // a list with a record that stands twice; one step adds it once more, one takes the first row away, one changes nothing
  '/loans': doc('Loans', `<table><thead><tr><th>Tool</th><th>Member</th><th>State</th></tr></thead><tbody id="tb">${row(['Hammer', 'Ada Pell', 'lent'])}${row(['Hammer', 'Ada Pell', 'lent'])}${row(['Saw', 'Bo Quist', 'returned'])}</tbody></table><button type="button" id="add">Lend again</button><button type="button" id="del">Take back</button><button type="button" id="idle">Print</button><button type="button" id="new">Lend the ladder</button>`,
    `const tb = document.getElementById('tb'); const mk = (h) => { const r = document.createElement('tr'); r.innerHTML = h; return r; };
document.getElementById('add').onclick = () => tb.prepend(mk('<td>Hammer</td><td>Ada Pell</td><td>lent</td>'));
document.getElementById('del').onclick = () => tb.firstElementChild.remove();
document.getElementById('new').onclick = () => tb.append(mk('<td>Ladder</td><td>Cy Marsh</td><td>lent</td>'), mk('<td>Ladder</td><td>Cy Marsh</td><td>lent</td>'));`),
  // rows of text put in another order by the page itself (the same address)
  '/members': doc('Members', `<button type="button" id="so">Sort by name</button><button type="button" id="idle">Print</button><ul id="l"><li>Cy Marsh</li><li>Ada Pell</li><li>Bo Quist</li><li>Di Frost</li></ul>`,
    `document.getElementById('so').onclick = () => { const l = document.getElementById('l'); [...l.children].sort((a, b) => a.textContent.localeCompare(b.textContent)).forEach((x) => l.appendChild(x)); };`),
  // cards whose values repeat, and a page where nothing repeats
  '/tools': doc('Tools', `${[['Drill', 'in stock'], ['Saw', 'in stock'], ['Ladder', 'lent'], ['Vice', 'in stock']].map(([n, s]) => `<div class="card"><p>${n}</p><p>${s}</p></div>`).join('')}`),
  '/plain': doc('About', `<p>Open on working days.</p><p>Closed on holidays.</p><table><tbody>${row(['Rooms', '4'])}${row(['Desks', '12'])}</tbody></table>`),
  // the same list sorted by the server at another address
  '/sorted': doc('Members', `<a href="/sorted?by=name">By name</a><ul><li>Gus Ortiz</li><li>Eli Voss</li><li>Fay Lund</li></ul>`),
};
const srv = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  res.writeHead(pages[u.pathname] ? 200 : 404, { 'content-type': 'text/html; charset=utf-8' });
  if (u.pathname === '/sorted' && u.searchParams.get('by')) return res.end(doc('Members', `<a href="/sorted?by=name">By name</a><ul><li>Eli Voss</li><li>Fay Lund</li><li>Gus Ortiz</li></ul>`));
  res.end(pages[u.pathname] ?? 'not found');
});
srv.keepAliveTimeout = 120_000;
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${srv.address().port}`;

const s = await connect({ prefix: 'fq-repeats-' });
const open = (p) => s.call('open', { url: `${base}${p}`, fresh: true });
const act = (steps, extra = {}) => s.call('act', { steps, ...extra });
const TEXT = (out) => out.split('\n').filter((l) => l.startsWith('↳ text ')).join('\n');

// ---------------------------------------------------------------- 1. a row that stands twice
let out = await open('/loans');
has('a row that stands twice is said with how often', TEXT(out), '"Hammer Ada Pell lent" (×2)');
lacks('…a row that stands once is said as before', TEXT(out), '"Saw Bo Quist returned" (');
check('…and each text is still one piece', TEXT(out).split('"Hammer Ada Pell lent"').length === 2, out);

out = await act([{ do: 'click', target: 'Lend again' }]);
has('a step that adds one more of them says so', TEXT(out), '↳ text now on the page: "Hammer Ada Pell lent" (×3, was ×2)');
out = await act([{ do: 'click', target: 'Take back' }]);
has('a step that takes one away says so', TEXT(out), '↳ text now on the page: "Hammer Ada Pell lent" (×2, was ×3)');
out = await act([{ do: 'click', target: 'Take back' }]);
has('…down to one', TEXT(out), '"Hammer Ada Pell lent" (×1, was ×2)');
out = await act([{ do: 'click', target: 'Print' }]);
check('a step that changes nothing brings no text line', TEXT(out) === '', out);
out = await act([{ do: 'click', target: 'Lend the ladder' }]);
has('new rows that stand twice at once are new text, with how often', TEXT(out), '↳ text now on the page: "Ladder Cy Marsh lent" (×2)');
out = await act([{ do: 'click', target: 'Lend again' }], { snapshot: 'none' });
has('a result without a listing says the same', TEXT(out), '"Hammer Ada Pell lent" (×2, was ×1)');

// ---------------------------------------------------------------- 2. rows of text in another order
out = await open('/members');
has('the rows as they stand', TEXT(out), '"Cy Marsh" · "Ada Pell" · "Bo Quist" · "Di Frost"');
out = await act([{ do: 'click', target: 'Sort by name' }]);
has('rows in another order are said as that, in the new order', TEXT(out), '↳ text in another order now: "Ada Pell" · "Bo Quist" · "Cy Marsh"');
lacks('…a row that kept its place is not among them', TEXT(out), 'Di Frost');
out = await act([{ do: 'click', target: 'Sort by name' }]);
check('sorted again, nothing moved: no line', TEXT(out) === '', out);
out = await act([{ do: 'click', target: 'Print' }]);
check('…and none for a step that changes nothing', TEXT(out) === '', out);

await open('/sorted');
out = await act([{ do: 'click', target: 'By name' }]);
has('a list the server sorted at another address is given in its order, as before', TEXT(out), '"Eli Voss" · "Fay Lund" · "Gus Ortiz"');
lacks('…as the text of that page, not as a change of order', TEXT(out), 'another order');

// ---------------------------------------------------------------- 3. values that repeat, and pages where nothing does
out = await open('/tools');
has('a value three of four cards hold stands in each of them', TEXT(out), '"Drill" · "in stock" · "Saw" · "in stock" · "Ladder" · "lent" · "Vice" · "in stock"');
lacks('…one that stands once has no note', TEXT(out), '"lent" (');
out = await open('/plain');
lacks('a page where nothing repeats has no note', out, '(×');
has('…and its text is said as before', TEXT(out), '"Open on working days." · "Closed on holidays." · "Rooms 4" · "Desks 12"');

await s.close();
srv.close();
process.exit(done() ? 1 : 0);
