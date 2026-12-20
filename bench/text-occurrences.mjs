// How often a text stands, and in which order, is said for the page as it is shown (FQA-116): a count that changed is
// said also when a line of the listing carries the same words; a text inside a frame is counted with the page's own;
// rows that only change places among equal rows are given in their new order; and a click that changes text inside a
// shadow root is not called a click without effect.
import http from 'node:http';
import { connect, suite } from './lib.mjs';

const page = (body, script = '') => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Loans</title></head><body><h1>Loans</h1>${body}<script>${script}</script></body></html>`;
const ul = (id, list) => `<ul id="${id}">${list.map((x) => `<li>${x}</li>`).join('')}</ul>`;
const add = (id, t) => `{ const li = document.createElement('li'); li.textContent = ${JSON.stringify(t)}; ${id}.appendChild(li); }`;
const pages = {
  '/dup': page(ul('l', ['Ada Pell lent a drill', 'Bo Lind lent a saw', 'Ada Pell lent a drill']) + '<button id="b">Lend again</button>', `b.onclick = () => ${add('l', 'Ada Pell lent a drill')};`),
  // a second equal row comes, and an alert says the same words
  '/alert': page(ul('l', ['Item added to the list', 'Kettle']) + '<div id="a"></div><button id="b">Add item</button>', `b.onclick = () => { ${add('l', 'Item added to the list')} a.innerHTML = '<div role="alert">Item added to the list</div>'; };`),
  // rows move, the first of each kind stays where it was: A, B, A -> A, A, B
  // (every page has rows of its own: a text another page of the session said is not news on the next one)
  '/move': page(ul('l', ['Dee Vane lent a level', 'Eli Marsh lent a rasp', 'Dee Vane lent a level', 'Fay Oke lent a vise']) + '<button id="b">Sort by name</button>', `b.onclick = () => { l.insertBefore(l.children[2], l.children[1]); };`),
  // the same rows drawn again in the same order
  '/redraw': page(ul('l', ['Gus Hale lent a clamp', 'Ida Roe lent a file', 'Gus Hale lent a clamp']) + '<button id="b">Refresh</button>', `b.onclick = () => { l.innerHTML = l.innerHTML; };`),
  // a row twice in a frame, a row of the page once more in the frame; the button adds a third in the frame
  '/framed': page('<p>Jo Kerr lent a chisel</p><iframe title="Shed" src="/inner" width="500" height="200"></iframe><button id="b">Lend again</button>', `b.onclick = () => { const d = frames[0].document; const li = d.createElement('li'); li.textContent = 'Kit Lowe lent a plane'; d.getElementById('l').appendChild(li); };`),
  '/inner': page(ul('l', ['Kit Lowe lent a plane', 'Jo Kerr lent a chisel', 'Kit Lowe lent a plane'])),
  // text inside an open shadow root changes on a click outside it; another button does nothing at all
  '/shadow': page('<p>Drill: lent</p><div id="host"></div><button id="b">Lend the saw</button> <button id="n">Print label</button>',
    `const r = host.attachShadow({ mode: 'open' }); r.innerHTML = '<ul><li>Plane: lent</li><li id="s">Saw: free</li></ul>'; b.onclick = () => { r.getElementById('s').textContent = 'Saw: lent'; };`),
};
const srv = http.createServer((req, res) => { const p = pages[new URL(req.url, 'http://x').pathname]; res.writeHead(p ? 200 : 404, { 'content-type': 'text/html; charset=utf-8' }); res.end(p ?? 'no'); });
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${srv.address().port}`;
const { has, lacks, done } = suite('text-occurrences');
const s = await connect({ prefix: 'fq-occ-' });
const click = (target) => s.call('act', { steps: [{ do: 'click', target }] });

await s.call('open', { url: `${base}/dup`, fresh: true });
has('control: a third equal row says both counts', await click('Lend again'), '↳ text now on the page: "Ada Pell lent a drill" (×3, was ×2)');

await s.call('open', { url: `${base}/alert`, fresh: true });
let out = await click('Add item');
// (the row, the new row and the alert: the words stand three times now)
has('a count that changed is said although an alert of the listing carries the same words', out, '+ alert "Item added to the list"', '↳ text now on the page: "Item added to the list" (×3, was ×1)');

out = await s.call('open', { url: `${base}/move`, fresh: true });
has('control: the first listing gives a row where it stands, each time', out, '"Dee Vane lent a level" · "Eli Marsh lent a rasp" · "Dee Vane lent a level"');
out = await click('Sort by name');
has('rows that change places among equal rows are given in their new order', out, '↳ text in another order now: "Dee Vane lent a level" · "Eli Marsh lent a rasp"');
lacks('…and no count is said to have changed', out, 'was ×');
lacks('…and it is not called a click without effect', out, 'no effect within');

await s.call('open', { url: `${base}/redraw`, fresh: true });
out = await click('Refresh');
lacks('control: the same rows drawn again in the same order say nothing', out, '↳ text', 'another order');

out = await s.call('open', { url: `${base}/framed`, fresh: true });
has('a row that stands twice in a frame says so', out, '"Kit Lowe lent a plane" (×2)');
has('a row of the page that stands in a frame too is counted with it', out, '"Jo Kerr lent a chisel" (×2)');
out = await click('Lend again');
has('a third equal row in the frame says both counts', out, '↳ text now on the page: "Kit Lowe lent a plane" (×3, was ×2)');
lacks('…and the row whose count stayed is not said again', out, 'Jo Kerr');
out = await click('Lend again');
has('…and a fourth says the next count', out, '"Kit Lowe lent a plane" (×4, was ×3)');

await s.call('open', { url: `${base}/shadow`, fresh: true });
out = await click('Lend the saw');
has('a click that changes text inside a shadow root says the new text', out, '"Saw: lent"');
lacks('…and is not called a click without effect', out, 'no effect within', 'DEAD-CLICK');
out = await click('Print label');
has('control: a button that does nothing on the same page is still said to have no effect', out, 'no effect within');

await s.close(); srv.close(); srv.closeAllConnections?.();
process.exit(done() ? 1 : 0);
