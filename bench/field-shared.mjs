// A message is said with one field only when the page ties it to one field (FQA-117). A message two fields point to
// (a date range), or an id two elements share, names no single field by its pointers; and a tie that moves to another
// field is said again although the message's element and its words stayed the same.
import http from 'node:http';
import { connect, suite } from './lib.mjs';

const page = (body, script = '') => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Booking</title><style>.error{color:#b00}</style></head><body><h1>Booking</h1><form id="f" novalidate onsubmit="return false">${body}<button id="go">Book</button></form><script>${script}</script></body></html>`;
const two = (a = '', b = '') => `<p><label for="s">Start date</label> <input id="s" name="s" value="2026-12-20" ${a}></p><p><label for="e">End date</label> <input id="e" name="e" value="2026-12-10" ${b}></p>`;
const MSG = 'The end date must be after the start date';
const alertBox = `box.innerHTML = '<p id="m" class="error" role="alert">${MSG}</p>';`;
const pages = {
  '/range': page(two('aria-describedby="m"', 'aria-describedby="m"') + '<div id="box"></div>', `go.onclick = () => { ${alertBox} };`),
  '/range-inv': page(two('aria-describedby="m"', 'aria-describedby="m"') + '<div id="box"></div>', `go.onclick = () => { s.setAttribute('aria-invalid', 'true'); e.setAttribute('aria-invalid', 'true'); ${alertBox} };`),
  '/range-one': page(two('aria-describedby="m"', 'aria-describedby="m"') + '<div id="box"></div>', `go.onclick = () => { e.setAttribute('aria-invalid', 'true'); ${alertBox} };`),
  // the message stands right under the first field; both fields point to it
  '/range-near': page(`<p><label for="s">Start date</label> <input id="s" name="s" value="2026-12-20" aria-describedby="m"><span id="slot"></span></p><p><label for="e">End date</label> <input id="e" name="e" value="2026-12-10" aria-describedby="m"></p>`, `go.onclick = () => { slot.innerHTML = '<span id="m" class="error">${MSG}</span>'; };`),
  // one message element, the same words: the tie and the invalid mark move from the first field to the second
  '/moved': page(two() + '<p id="m" class="error" hidden>This field is required</p>', `let n = 0; go.onclick = () => { m.hidden = false; const [a, b] = n++ ? [s, e] : [e, s]; a.removeAttribute('aria-invalid'); a.removeAttribute('aria-describedby'); b.setAttribute('aria-invalid', 'true'); b.setAttribute('aria-describedby', 'm'); };`),
  // the same message again for the same field: nothing new
  '/again': page(two() + '<p id="m" class="error" hidden>This field is required</p>', `go.onclick = () => { m.hidden = false; s.setAttribute('aria-invalid', 'true'); s.setAttribute('aria-describedby', 'm'); };`),
  // two elements share one id; each field points to that id; the shown one stands by the end date
  '/dup-id': page(`<p><label for="s">Start date</label> <input id="s" name="s" aria-describedby="m"> <span class="slot"></span></p><p><label for="e">End date</label> <input id="e" name="e" aria-describedby="m"> <span class="slot"></span></p>`, `go.onclick = () => { document.querySelectorAll('.slot')[1].innerHTML = '<span id="m" class="error">Enter an end date</span>'; document.querySelectorAll('.slot')[0].innerHTML = '<span id="m" class="error" hidden>Enter a start date</span>'; };`),
  // a fieldset of three fields points to the message
  '/group': page(`<fieldset aria-describedby="m"><legend>Date of birth</legend><label>Day <input name="d" value="31"></label> <label>Month <input name="mo" value="2"></label> <label>Year <input name="y" value="1990"></label></fieldset><p><label>Name <input name="n" value="Ada"></label></p><div id="box"></div>`, `go.onclick = () => { box.innerHTML = '<p id="m" class="error" role="alert">This date does not exist</p>'; };`),
  // the radios of one name all point to the message: one group, not several fields
  '/radios': page(`<fieldset><legend>Size</legend><label><input type="radio" name="size" value="s" aria-describedby="m"> Small</label> <label><input type="radio" name="size" value="l" aria-describedby="m"> Large</label></fieldset><p><label>Name <input name="n" value="Ada"></label></p><div id="box"></div>`, `go.onclick = () => { box.innerHTML = '<p id="m" class="error" role="alert">Choose a size</p>'; };`),
  // two fields point to the message and only one of them is shown (a form that keeps a second layout hidden)
  '/range-hidden': page(`<p hidden><label for="s">Start date</label> <input id="s" name="s" value="2026-12-20" aria-describedby="m"></p><p><label for="e">End date</label> <input id="e" name="e" value="2026-12-10" aria-describedby="m"></p><p><label for="n">Name</label> <input id="n" name="n" value="Ada"></p><div id="box"></div>`, `go.onclick = () => { ${alertBox} };`),
  // control: one field points to the message
  '/single': page(two('', 'aria-describedby="m"') + '<div id="box"></div>', `go.onclick = () => { e.setAttribute('aria-invalid', 'true'); ${alertBox} };`),
};
const srv = http.createServer((req, res) => { const p = pages[new URL(req.url, 'http://x').pathname]; res.writeHead(p ? 200 : 404, { 'content-type': 'text/html; charset=utf-8' }); res.end(p ?? 'no'); });
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${srv.address().port}`;
const { has, lacks, done } = suite('field-shared');
const s = await connect({ prefix: 'fq-shared-' });
const book = async (p) => { if (p) await s.call('open', { url: base + p, fresh: true }); return s.call('act', { steps: [{ do: 'click', target: 'Book' }] }); };
const FIELD_LINE = /↳ the page (gives|marks|now describes)/;

let out = await book('/single');
has('control: a message one field points to is said with that field', out, `↳ the page gives "${MSG}" for "End date"`);

out = await book('/range');
lacks('a message two fields point to is said with neither', out, FIELD_LINE);
has('…and is still in the result', out, `alert "${MSG}"`);
out = await book('/range-inv');
lacks('the same with both fields marked invalid', out, 'the page gives', 'described by');
has('…the marks are in the listing', out, '"Start date" ="2026-12-20" [invalid]', '"End date" ="2026-12-10" [invalid]');
out = await book('/range-one');
lacks('the same with only the second field marked invalid: not said with the first', out, 'for "Start date"', '"Start date" invalid');
has('…the mark is in the listing', out, '"End date" ="2026-12-10" [invalid]');
out = await book('/range-near');
lacks('a shared message that stands under the first field is not said with it', out, FIELD_LINE);
has('…and is still in the result', out, MSG);

out = await book('/range-hidden');
has('of two fields that point to it, one is hidden: the message is said with the one that is shown', out, `↳ the page gives "${MSG}" for "End date"`);
lacks('…not with the hidden one', out, 'for "Start date"');

out = await book('/dup-id');
has('an id two elements share: the message is said with the field it stands by', out, '↳ the page gives "Enter an end date" for "End date"');
lacks('…not with the first field that points to the id', out, 'for "Start date"');

out = await book('/moved');
has('a message for the first field', out, '"This field is required"', '"Start date"');
out = await book();
has('the same element and words, now tied to the other field: said with that field', out, '↳ the page marks "End date" invalid, described by "This field is required"');
out = await book('/again');
has('control: a message for a field', out, '"This field is required"', '"Start date"');
out = await book();
lacks('control: the same message for the same field is not said again', out, FIELD_LINE);

out = await book('/group');
lacks('a group of three fields that points to the message names no single field', out, 'for "Day"', 'for "Month"', 'for "Year"', 'for "Name"');
out = await book('/radios');
lacks('the radios of one name are one group: the message is not put on another field', out, 'for "Name"');
has('…and is in the result', out, 'Choose a size');

await s.close(); srv.close(); srv.closeAllConnections?.();
process.exit(done() ? 1 : 0);
