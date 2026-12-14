// Data leads say what a page's data contradicts, never what its layout explains (FQA-202). Each correct page here is a
// common layout that a careless detector reads as a defect, beside its faulty twin, which must still give the lead: a
// counter of all rows above one page of them (a pager), a table longer than what is read, an invoice with a subtotal and
// tax, an average row, rounded percentages, amounts in two currencies, day/month dates on a page that only says "en",
// and a short list that merely happens to be in text order where nothing says it was sorted.
import http from 'node:http';
import { connect, suite } from './lib.mjs';

const page = (title, main, lang = 'en') => `<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><title>${title}</title></head><body><main>${main}</main></body></html>`;
const table = (caption, head, rows) => `<table><caption>${caption}</caption><thead><tr>${head.map((h) => `<th>${h}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
const rows = (n, f) => Array.from({ length: n }, (_, i) => f(i));
const srv = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x'); const p = u.pathname; const bad = u.searchParams.has('bad');
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  // a counter of all orders above one page of them: a pager says so (faulty twin: no pager, one row missing)
  if (p === '/paged') return res.end(page('Orders', `<div><span>Open orders</span> <b>${bad ? 24 : 124}</b></div><h2>Open orders</h2>${table('Open orders', ['No.', 'Customer'], rows(25, (i) => [`O-${i + 1}`, `C${i}`]))}${bad ? '' : '<nav aria-label="Pagination"><span>1–25 of 124</span> <a href="?p=2" rel="next">Next</a></nav>'}`));
  // a table longer than what is read: its counter counts all of it
  if (p === '/long') return res.end(page('Ledger', `<div><span>Entries</span> <b>120</b></div><h2>Entries</h2>${table('Entries', ['No.', 'Amount'], rows(120, (i) => [`E-${i + 1}`, `${i + 1},00 €`]))}`));
  // an invoice: lines, subtotal, tax, total (faulty twin: the total is off)
  if (p === '/invoice') return res.end(page('Invoice', table('Invoice', ['Item', 'Amount'], [['Room', '100,00 €'], ['Breakfast', '20,00 €'], ['Subtotal', '120,00 €'], ['Tax 10 %', '12,00 €'], ['Total', bad ? '140,00 €' : '132,00 €']])));
  // an average row between the data and the total
  if (p === '/average') return res.end(page('Scores', table('Scores', ['Team', 'Points'], [['A', '10'], ['B', '20'], ['C', '30'], ['Average', '20'], ['Total', '60']])));
  // percentages rounded to whole numbers
  if (p === '/percent') return res.end(page('Share', table('Share by region', ['Region', 'Share'], [['North', '33 %'], ['South', '33 %'], ['West', '33 %'], ['Total', bad ? '90 %' : '100 %']])));
  // amounts in two currencies: neither summed together nor compared for their cents
  if (p === '/currencies') return res.end(page('Wallets', table('Balances', ['Wallet', 'Balance'], [['EU', '12,40 €'], ['EU 2', '8,10 €'], ['EU 3', '3,90 €'], ['JP', '¥1500'], ['Total', '24,40 €']])));
  // day/month dates on a page that only says "en" (faulty twin: two orders of day and month on one page)
  if (p === '/dates') return res.end(page('Bookings', table('Bookings', ['Date', 'Guest'], [['13/01/2027', 'Ana'], ['25/02/2027', 'Bo'], [bad ? '01/14/2027' : '02/03/2027', 'Cy']]), 'en'));
  // a short list in text order where nothing says it is sorted (faulty twin: the address says it is sorted by amount)
  if (p === '/order') return res.end(page('Payments', table('Payments', ['No.', 'Amount'], [['P-1', '1'], ['P-2', '10'], ['P-3', '100'], ['P-4', '2'], ['P-5', '20'], ['P-6', '3']])));
  res.end(page('Home', '<p>Start</p>'));
});
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${srv.address().port}`;
const { has, lacks, check, done } = suite('leads-precision');
const s = await connect({ prefix: 'fq-lp-' });
await s.call('open', { url: `${base}/`, fresh: true });
const visit = async (path) => s.call('act', { steps: [{ do: 'goto', value: base + path }] });

lacks('a counter of all rows above one page of them (a pager) is no lead', await visit('/paged'), 'lead:');
has('…the faulty twin (no pager, a row missing) still is', await visit('/paged?bad=1'), 'lead: the figure "Open orders 24"');
lacks('a counter of a table longer than what is read is no lead', await visit('/long'), 'the figure');
lacks('an invoice with subtotal and tax adds up: no lead', await visit('/invoice'), 'lead:');
has('…its faulty twin (the total is off) gives the lead', await visit('/invoice?bad=1'), 'row "Total"');
lacks('an average row is not summed into the total', await visit('/average'), 'lead:');
lacks('rounded percentages that make 100 % are no lead', await visit('/percent'), 'lead:');
has('…a total of 90 % for 99 % of parts is', await visit('/percent?bad=1'), 'row "Total"');
const cur = await visit('/currencies');
lacks('amounts in two currencies are neither summed together nor compared for cents', cur, 'lead:');
lacks('day/month dates on a page that only says "en" are no lead', await visit('/dates'), 'lead:');
has('…two orders of day and month on one page are', await visit('/dates?bad=1'), 'lead:');
lacks('a short list in text order where nothing says it is sorted is no lead', await visit('/order'), 'lead:');
has('…when the address says it is sorted, it is', await visit('/order?sort=amount'), 'is in text order');

await s.close(); srv.close(); srv.closeAllConnections?.();
process.exit(done() ? 1 : 0);
