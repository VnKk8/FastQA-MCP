// Handback truth: what a result says of the page must let the reader act on it without another call.
//   H1 a line the page repeats in some rows only (a status per row) stays next to its row; an entry that repeats one
//      shown earlier still stands under its own heading; a line at equal steps stays where it stands too (from the
//      lines alone it is not known to stand in every row); a run of one line next to itself is said once
//   H2 "… N lines as listed before" leaves out only lines that were listed before as they are: a new field whose name
//      and value match one listed earlier, under a new ref, is shown
//   H3 a name that matches several fields says how to pick another than the first
//   H4 an action aimed by a point of a screenshot says that its frame is used
// Real MCP results over stdio against a local fixture server.
// Run: npm run build && node bench/handback-truth.mjs
import http from 'node:http';
import { connect, suite } from './lib.mjs';
import { frameOf } from './visual-pages.mjs';

const { check, has, lacks, done } = suite('handback-truth');

const head = (t) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${t}</title><link rel="icon" href="data:,"><style>body{margin:0;font:14px system-ui}</style></head><body>`;
const desk = [['Lena Ortiz', 4, 'Open'], ['Omar Field', 1, 'Open'], ['Rosa Kemp', 3, 'Done'], ['Ivan Lund', 2, 'Open'], ['Kai Berg', 2, 'Done'], ['Mia Stone', 5, 'Open']];
const pages = {
  // H1: a returns desk; every row carries its own short state on a line of its own
  '/desk': () => `${head('Returns desk')}<h1>Returns desk</h1><div id="list">${desk.map(([n, b, st], i) => `<div class="row"><div>${i + 1}. R-20${i + 1} · ${n} · bin ${b}</div><div class="st">${st}</div></div>`).join('')}</div>
<button type="button" onclick="document.querySelectorAll('.st')[3].textContent = 'Done'">Mark 4 done</button></body></html>`,
  // H1: a book list with a section that lists one of its books again
  '/shelf': () => `${head('Book list')}<h1>Book list</h1><ul>${['The Quiet Harbour', 'The Grey Orchard', 'The Long Meadow', 'The Small Bridge', 'The Late Train', 'The Open Field'].map((t, i) => `<li>No. ${11 + i} · ${t}</li>`).join('')}</ul>
<h2>My picks</h2><ul><li>No. 13 · The Long Meadow</li></ul></body></html>`,
  // H1: rows whose states alternate, so that each state falls at equal steps by coincidence
  '/states': () => `${head('Orders')}<h1>Orders</h1>${[1, 2, 3, 4, 5, 6].map((i) => `<div class="row"><div>Order ${i}</div><div>${i % 2 ? 'Pending' : 'Shipped'}</div></div>`).join('')}</body></html>`,
  // H1: a badge on every fourth card, at equal steps
  '/badges': () => `${head('Offers')}<h1>Offers</h1>${Array.from({ length: 12 }, (_, i) => `<div class="card"><p>Card ${i + 1}</p>${i % 4 ? '' : '<p>Sale</p>'}</div>`).join('')}</body></html>`,
  // H1 control: a line that stands several times in one run, next to each other
  '/slots': () => `${head('Slots')}<h1>Slots</h1><ul><li>Slot A · booked</li>${'<li>Empty slot</li>'.repeat(5)}<li>Slot G · booked</li></ul></body></html>`,
  // H1: the same short line in every card
  '/grid':() => `${head('Catalogue')}<h1>Catalogue</h1>${['Desk lamp', 'Shelf', 'Stool', 'Mirror', 'Rug', 'Clock'].map((n) => `<div class="card"><p>${n}</p><p>Ships in 2 days</p></div>`).join('')}</body></html>`,
  // H2/H3: an order form whose "Add line" adds a second Part and Quantity
  '/order': () => `${head('New order')}<h1>New order</h1><form onsubmit="return false">
<label>Customer <input name="c"></label> <label>Note <input name="n"></label>
<div id="lines"><div class="line"><label>Part <input name="part"></label> <label>Quantity <input name="qty" value="1"></label></div></div>
<button type="button" onclick="const d = document.createElement('div'); d.className = 'line'; d.innerHTML = '<label>Part <input name=part></label> <label>Quantity <input name=qty value=1></label>'; document.getElementById('lines').append(d)">Add line</button>
<button type="button" onclick="document.getElementById('out').textContent = 'Lines: ' + document.querySelectorAll('.line').length">Count lines</button>
</form><p id="out"></p></body></html>`,
  // H3: a row the page copies with cloneNode, so that the copy keeps the ref a listing wrote on the original
  '/copy': () => `${head('Copy line')}<h1>Copy line</h1><div id="lines"><div class="line"><label>Part <input name="part"></label></div></div>
<button type="button" onclick="const l = document.querySelector('.line'); document.getElementById('lines').append(l.cloneNode(true))">Copy line</button></body></html>`,
  // H4: a drawing area and a button, both reached by a point
  '/pad': () => `${head('Sketch pad')}<canvas id="c" width="600" height="300" style="display:block;background:#eef"></canvas>
<button type="button" style="display:block;margin-top:20px;width:300px;height:80px" onclick="document.getElementById('st').textContent = 'Cleared'">Clear sketch</button><p id="st"></p>
<script>document.getElementById('c').addEventListener('click', (e) => { const g = e.target.getContext('2d'); g.fillRect(e.offsetX - 3, e.offsetY - 3, 6, 6); });</script></body></html>`,
};
const srv = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  const page = pages[u.pathname];
  res.writeHead(page ? 200 : 404, { 'content-type': 'text/html; charset=utf-8' });
  res.end(page ? page(u) : 'not found');
});
srv.keepAliveTimeout = 120_000;
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${srv.address().port}`;

const TEXT = (out) => out.split('\n').filter((l) => /^↳ text /.test(l)).join('\n');
const READ = (out) => out.split('\n').filter((l) => /^\s*↳ read /.test(l)).join('\n');
const stepLine = (out, label) => out.split('\n').find((l) => l.includes(label) && /^\s*(\d+\. )?[✓✗]/.test(l)) ?? '';
const row = (i) => `"${i + 1}. R-20${i + 1} · ${desk[i][0]} · bin ${desk[i][1]}"`;

const s = await connect({ prefix: 'fq-handback-' });
const open = (p) => s.call('open', { url: `${base}${p}`, fresh: true });
const act = (steps, extra = {}) => s.call('act', { steps, ...extra });

// ---------------------------------------------------------------- H1 a repeated line keeps its row
let out = await open('/desk');
has('H1.1 open: a state that some rows hold stands right after its own row', TEXT(out), `${row(2)} · "Done"`, `${row(4)} · "Done"`, `${row(1)} · "Open"`);
lacks('H1.1 …and is not folded into one count at its first place', TEXT(out), '"Done" (×2)', '"Open" (×4)');
out = await act([{ do: 'read' }]);
has('H1.2 read: each row with its own state', READ(out), `${row(2)} · "Done"`, `${row(4)} · "Done" · ${row(5)} · "Open"`);
lacks('H1.2 …no fold of the states', READ(out), '"Done" ×2', '"Open" ×4');
out = await act([{ do: 'click', target: 'Mark 4 done' }]);
has('H1.4 a count that rose says where the new one stands', TEXT(out), '"Done" (×3, was ×2)', `between ${row(3)} and ${row(4)}`);

out = await open('/shelf');
has('H1.5 an entry listed again stands under its heading too', TEXT(out), '"No. 16 · The Open Field" · "No. 13 · The Long Meadow"');
out = await act([{ do: 'read' }]);
has('H1.5 read: the heading is followed by its entry', READ(out), '"My picks" · "No. 13 · The Long Meadow"');

// A line at equal steps is not known to stand in every row: from the lines alone, a state that alternates or a badge on
// every fourth card looks the same as a line every card holds. Each is given where it stands.
out = await open('/grid');
has('H1.6 a line every card holds stands next to each card', TEXT(out), '"Desk lamp" · "Ships in 2 days" · "Shelf" · "Ships in 2 days"', '"Clock" · "Ships in 2 days"');
lacks('H1.6 …and is not folded into a count at its first place', TEXT(out), '"Ships in 2 days" (×6)');
out = await act([{ do: 'read' }]);
has('H1.6 read: the same', READ(out), '"Desk lamp" · "Ships in 2 days" · "Shelf" · "Ships in 2 days"');
lacks('H1.6 read: …no fold', READ(out), '"Ships in 2 days" ×6');
out = await open('/states');
has('H1.7 open: states that alternate stand next to their own rows', TEXT(out), '"Order 3" · "Pending" · "Order 4" · "Shipped"', '"Order 6" · "Shipped"');
lacks('H1.7 …and are not folded into a count at their first place', TEXT(out), '"Pending" (×3)', '"Shipped" (×3)');
out = await act([{ do: 'read' }]);
has('H1.7 read: the same', READ(out), '"Order 3" · "Pending" · "Order 4" · "Shipped"', '"Order 6" · "Shipped"');
lacks('H1.7 read: …no fold', READ(out), '"Pending" ×3', '"Shipped" ×3');
out = await open('/badges');
has('H1.8 open: a badge on every fourth card stands next to its card', TEXT(out), '"Card 5" · "Sale" · "Card 6"', '"Card 9" · "Sale" · "Card 10"');
lacks('H1.8 …not folded', TEXT(out), '"Sale" (×3)');
out = await act([{ do: 'read' }]);
has('H1.8 read: the same', READ(out), '"Card 5" · "Sale" · "Card 6"', '"Card 9" · "Sale"');
lacks('H1.8 read: …no fold', READ(out), '"Sale" ×3');
out = await open('/slots');
has('H1.9 control: a line that stands five times in one run is said once, with how often', TEXT(out), '"Slot A · booked" · "Empty slot" (×5) · "Slot G · booked"');
out = await act([{ do: 'read' }]);
has('H1.9 read: the same', READ(out), '"Slot A · booked" · "Empty slot" ×5 · "Slot G · booked"');

// ---------------------------------------------------------------- H2 "as listed before" only of lines that were
out = await open('/order');
const firstPart = /(e\d+) textbox "Part"/.exec(out)?.[1];
const firstQty = /(e\d+) textbox "Quantity"/.exec(out)?.[1];
check('H2.0 the form is listed with its first Part and Quantity', !!firstPart && !!firstQty, out);
out = await act([{ do: 'fill', target: 'Part', value: 'Tyre' }, { do: 'fill', target: 'Quantity', value: '3' }, { do: 'click', target: 'Add line' }], { snapshot: 'full' });
const page = out.slice(out.indexOf('--- page now ---'));
const newPart = [...page.matchAll(/(e\d+) textbox "Part"$/gm)].map((m) => m[1]).find((r) => r !== firstPart);
const newQty = [...page.matchAll(/(e\d+) textbox "Quantity" ="1"/g)].map((m) => m[1]).find((r) => r !== firstQty);
check('H2.1 the Part field the click added is listed with its new ref', !!newPart, page);
check('H2.1 …and so is its Quantity', !!newQty, page);
has('H2.1 the changed first line is listed as it is now', page, `${firstPart} textbox "Part" ="Tyre"`);
out = await act([{ do: 'click', target: 'Count lines' }], { snapshot: 'full' });
has('H2.2 control: lines listed before as they are still fold', out, 'lines as listed before');
lacks('H2.2 …the two Part fields are not listed again', out.slice(out.indexOf('--- page now ---')), `${newPart} textbox`);

// ---------------------------------------------------------------- H3 several matches: how to pick another
out = await act([{ do: 'fill', target: 'Part', value: 'Pedal' }]);
has('H3.1 the first of two is taken, and the other is named by its ref', stepLine(out, 'fill "Part"'), '(the first of 2 matches', `the other: ${newPart}`);
out = await act([{ do: 'fill', target: newPart, value: 'Bell' }, { do: 'read', target: newPart }, { do: 'read', target: firstPart }]);
has('H3.2 the ref named reaches the other field', READ(out), 'the field holds: "Bell"', 'the field holds: "Pedal"');
await open('/order');
out = await act([{ do: 'click', target: 'Add line' }, { do: 'fill', target: 'Quantity', value: '2' }]);
const l3 = stepLine(out, 'fill "Quantity"');
has('H3.3 a match without a ref yet: the line says how to reach it', l3, '(the first of 2 matches', 'within');
out = await act([{ do: 'fill', target: 'Customer', value: 'Ida Moss' }]);
lacks('H3.4 control: one match, no note', stepLine(out, 'fill "Customer"'), 'the first of', 'within');
out = await open('/copy');
const origPart = /(e\d+) textbox "Part"/.exec(out)?.[1];
await act([{ do: 'click', target: 'Copy line' }]);
out = await act([{ do: 'fill', target: 'Part', value: 'Nut' }]);
const l35 = stepLine(out, 'fill "Part"');
has('H3.5 a copy that kept the first\'s ref: two matches are said', l35, '(the first of 2 matches');
lacks('H3.5 …and the first\'s own ref is never named as the other', l35, `the other: ${origPart}`);
has('H3.5 …the line says how to reach the other instead', l35, 'within');

// ---------------------------------------------------------------- H4 a point uses its frame
await open('/pad');
let f = frameOf(await s.raw('screenshot', { visual: true }));
check('H4.0 a frame is given', !!f.id, f.text);
out = await act([{ do: 'click', point: { frame: f.id, x: 100, y: 100 }, intent: 'drawing area' }]);
let l4 = stepLine(out, 'click [visual]');
has('H4.1 a point on a canvas keeps every phrase it had', l4, '✓ click [visual]', 'input sent to a canvas at 100,100 of ' + f.id, 'what it drew is not observed: the outcome is not established by this step');
has('H4.1 …and says the frame is used and a new one is needed', l4, 'frame is used', 'screenshot {visual: true}');
out = await act([{ do: 'click', point: { frame: f.id, x: 120, y: 100 } }]);
has('H4.2 control: the used frame is refused', out, 'stale_frame');
f = frameOf(await s.raw('screenshot', { visual: true }));
out = await act([{ do: 'click', point: { frame: f.id, x: 150, y: 360 }, intent: 'clear button' }]);
l4 = stepLine(out, 'click [visual]');
has('H4.3 a point on a control: the same', l4, 'input sent to button "Clear sketch" at 150,360 of ' + f.id, 'frame is used');

await s.close();
srv.close();
process.exit(done() ? 1 : 0);
