// Data leads (leads.ts): what a page's own data shows wrong, said once, in open, act, read and script results. Each
// detector on a page that has the fault and on its correct twin (no lead there): a list sorted as text, a total row
// that does not add up, a month/day date on a day/month page, an amount without the cents the others have, a counter
// that contradicts its list; and a value the agent entered that a page shows cut, garbled, as HTML entities or with a
// zero slipped into its decimals.
import http from 'node:http';
import { connect, suite } from './lib.mjs';

const page = (title, main, lang = 'en') => `<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><title>${title}</title></head><body><main>${main}</main></body></html>`;
const table = (caption, head, rows) => `<table><caption>${caption}</caption><thead><tr>${head.map((h) => `<th>${h}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
const amounts = ['-13,20 €', '-6,80 €', '-2,30 €', '0,00 €', '3,90 €', '12,40 €', '25,00 €'];
let saved = { name: '', note: '', price: '' };
const shown = (mode, v) => mode === 'cut' ? v.slice(0, 30) : mode === 'latin1' ? Buffer.from(v, 'utf8').toString('latin1') : mode === 'entity' ? v.replace(/'/g, '&amp;#39;') : v;
const srv = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  if (req.method === 'POST' && u.pathname === '/save') {
    let body = ''; req.on('data', (c) => { body += c; });
    req.on('end', () => { const f = new URLSearchParams(body); saved = { name: f.get('name') ?? '', note: f.get('note') ?? '', price: f.get('price') ?? '' }; res.writeHead(303, { location: `/record?mode=${f.get('mode')}` }); res.end(); });
    return;
  }
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  const p = u.pathname;
  if (p === '/list') return res.end(page('Families', table('Families', ['Name', 'Balance'], (u.searchParams.get('sort') === 'bad' ? [...amounts].sort() : amounts).map((a, i) => [`F-${i}`, a]))));
  if (p === '/report') return res.end(page('Report', table('Meals by band', ['Band', 'Meals', 'Amount'], [['A', '30', '30,00 €'], ['B', '20', '40,00 €'], ['C', '10', '35,00 €'], ['Total', u.searchParams.get('ok') ? '60' : '50', u.searchParams.get('ok') ? '105,00 €' : '70,00 €']])));
  if (p === '/journal') return res.end(page('Journal', table('Operations', ['Date', 'Label'], [['14/01/2027', 'Top-up'], [u.searchParams.get('ok') ? '15/01/2027' : '01/16/2027', 'Meal']]), 'fr'));
  if (p === '/invoice') return res.end(page('Invoice', table('Lines', ['Item', 'Amount'], [['Night', '33,00 €'], ['Walk', '8,00 €'], ['Grooming', '0,00 €'], ['Total', '41,00 €']]) + table('Payments', ['Date', 'Amount'], [['09.03.2027', u.searchParams.get('ok') ? '41,00 €' : '41 €']])));
  if (p === '/dash') return res.end(page('Dashboard', `<div><span>Open orders</span> <b>${u.searchParams.get('ok') ? 3 : 2}</b></div><h2>Open orders</h2>${table('Orders open today', ['No.', 'Customer'], [['O-1', 'Ana'], ['O-2', 'Bo'], ['O-3', 'Cy']])}`));
  if (p === '/form') return res.end(page('Form', `<form method="post" action="/save"><input type="hidden" name="mode" value="${u.searchParams.get('mode')}"><label>Name <input name="name"></label><label>Note <input name="note"></label><label>Price <input name="price"></label><button>Save</button></form>`));
  if (p === '/record') { const m = u.searchParams.get('mode'); return res.end(page('Record', table('Customer', ['Field', 'Value'], [['Name', shown(m, saved.name)], ['Note', shown(m === 'cut' ? 'ok' : m, saved.note)], ['Price', m === 'decimal' ? saved.price.replace(/^(\d+),(\d)$/, '$1,0$2') + ' €' : `${saved.price} €`]]))); }
  // a record with a history of vaccinations; the save keeps the old one (mode silent), saves it (ok), or refuses it (bad)
  if (p === '/vacc') return res.end(page('Vaccination', `${vNote}<form method="post" action="/vacc?mode=${u.searchParams.get('mode')}"><label>Vaccine <select name="v"><option>Rabies</option><option>Kennel cough</option></select></label><label>Valid until <input name="until" value="${u.searchParams.get('keep') ?? ''}"></label><label>Card holder <input name="holder"></label><label><input type="checkbox" name="chip"> Chipped</label><button>Record</button></form>`));
  if (p === '/pet') return res.end(page('Rex', table('Vaccinations', ['Vaccine', 'Valid until', 'Holder', 'Chipped'], vaccs)));
  res.end(page('Home', '<p>Start</p>'));
});
let vNote = ''; const vaccs = [['Rabies', '01.02.2026', 'Old owner', 'Non']];
const vSrv = srv.listeners('request')[0];
srv.removeAllListeners('request');
srv.on('request', (req, res) => {
  const u = new URL(req.url, 'http://x');
  if (req.method === 'POST' && u.pathname === '/vacc') {
    let body = ''; req.on('data', (c) => { body += c; });
    req.on('end', () => {
      const f = new URLSearchParams(body); const mode = u.searchParams.get('mode');
      if (mode === 'bad') { vNote = '<p role="alert">Date not valid</p>'; res.writeHead(422, { 'content-type': 'text/html; charset=utf-8' }); res.end(page('Vaccination', `${vNote}<form method="post"><label>Valid until <input name="until" value="${f.get('until')}"></label></form>`)); vNote = ''; return; }
      if (mode === 'ok') vaccs.push([f.get('v'), f.get('until'), f.get('holder'), f.get('chip') ? 'Oui' : 'Non']);
      // a partial save: the record is created with its holder, the date and the box are dropped
      if (mode === 'partial') vaccs.push([f.get('v'), '', f.get('holder'), 'Non']);
      res.writeHead(303, { location: '/pet' }); res.end();
    });
    return;
  }
  vSrv(req, res);
});
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${srv.address().port}`;
const { has, lacks, check, done } = suite('leads');
const s = await connect({ prefix: 'fq-leads-' });

// table leads, each on its faulty page and never on its correct twin
await s.call('open', { url: `${base}/`, fresh: true });
const ok = await s.call('act', { steps: ['/list?sort=good', '/report?ok=1', '/journal?ok=1', '/invoice?ok=1', '/dash?ok=1'].flatMap((x) => [{ do: 'goto', value: base + x }, { do: 'read' }]) });
lacks('correct pages give no lead', ok, 'lead:');
const bad = await s.call('act', { steps: ['/list?sort=bad', '/report', '/journal', '/invoice', '/dash'].flatMap((x) => [{ do: 'goto', value: base + x }, { do: 'read' }]) });
has('a list sorted as text', bad, 'lead: "Families", column "Balance" is in text order, not in number order: "-2,30 €" stands before "-6,80 €"');
has('a total row that does not add up', bad, 'lead: "Meals by band", row "Total", column "Meals": "50", but the 3 rows above it add up to 60');
has('a month/day date on a day/month page', bad, 'lead: "Operations", column "Date": "01/16/2027" is not a date in this page\'s day/month order (lang fr)');
has('an amount without the cents the others have', bad, '"Payments" column "Amount": "41 €" has no cents');
has('a counter that contradicts its list', bad, 'the figure "Open orders 2" does not match its list "Orders open today", which has 3 rows');
const again = await s.call('act', { steps: [{ do: 'goto', value: `${base}/list?sort=bad` }, { do: 'read' }] });
lacks('a lead is said once in a session', again, 'lead:');

// delivered by open, by an act that arrives on the page, and by a script
const s2 = await connect({ prefix: 'fq-leads2-' });
has('open says the leads of the page it opens', await s2.call('open', { url: `${base}/dash` }), 'lead: the figure "Open orders 2"');
has('an act that arrives on a page says its leads', await s2.call('act', { steps: [{ do: 'goto', value: `${base}/report` }] }), 'row "Total", column "Meals"');
has('a script says the leads of the pages it went through', await s2.call('act', { script: `await page.goto('/journal'); await page.goto('/invoice'); return 'ok';` }), '↳ lead: "Operations", column "Date"', '"41 €" has no cents');
await s2.close();

// values entered and shown changed
for (const [mode, value, field, expect] of [
  ['cut', 'Grafické štúdio Nováková a synovia', 'Name', 'cut after 30 of its 34 characters'],
  ['latin1', 'Augentropfen für Hündin', 'Note', 'its letters garbled (UTF-8 read as Latin-1)'],
  ['entity', "O'Brien & Sons", 'Name', 'shown as HTML entities'],
  ['decimal', '12,5', 'Price', 'a zero in the decimals'],
]) {
  const r = await s.call('act', { steps: [{ do: 'goto', value: `${base}/form?mode=${mode}` }, { do: 'fill', target: field, value }, { do: 'click', target: 'Save' }] });
  has(`a value entered and shown changed: ${mode}`, r, 'lead: you entered', expect);
}
const fine = await s.call('act', { steps: [{ do: 'goto', value: `${base}/form?mode=ok` }, { do: 'fill', target: 'Name', value: 'Grafické štúdio Nováková a synovia' }, { do: 'fill', target: 'Price', value: '12,5' }, { do: 'click', target: 'Save' }] });
lacks('a value saved as entered gives no lead', fine, 'you entered');

// saved but not shown: the record keeps the old values after a save that went through
const s3 = await connect({ prefix: 'fq-leads3-' });
await s3.call('open', { url: `${base}/`, fresh: true });
const vac = (mode, until) => [{ do: 'goto', value: `${base}/vacc?mode=${mode}` }, { do: 'select', target: 'Vaccine', value: 'Rabies' }, { do: 'fill', target: 'Valid until', value: until }, { do: 'fill', target: 'Card holder', value: 'Mia Novak' }, { do: 'check', target: 'Chipped' }, { do: 'click', target: 'Record' }];
const ok3 = await s3.call('act', { steps: vac('ok', '20.03.2027') });
lacks('a save that is shown on the record gives no lead (an older row with other values beside it)', ok3, 'you sent');
const bad3 = await s3.call('act', { steps: [...vac('bad', '31.02.2027'), { do: 'goto', value: `${base}/pet` }] });
lacks('a refused save (the form shown again with the value) gives no lead on the record later', bad3, 'you sent');
const part = await s3.call('act', { steps: vac('partial', '15.06.2027').map((x) => (x.do === 'fill' && x.target === 'Card holder' ? { ...x, value: 'Ana Kovač' } : x)) });
has('a partial save: the record is shown (by the name typed) and the date entered is not', part, /lead: you sent "15\.06\.2027" in "Valid until" \(answered \d{3}\); "Vaccinations": the row of "Ana Kovač" shows "Valid until \(nothing\)"/);
has('…nor the box ticked', part, /lead: you sent "true" in "Chipped" \(answered \d{3}\); "Vaccinations": the row of "Ana Kovač" shows "Chipped Non"/);
const silent = await s3.call('act', { steps: vac('silent', '16.06.2027').map((x) => (x.do === 'fill' && x.target === 'Card holder' ? { ...x, value: 'Ivo Horvat' } : x)) });
lacks('a record not shown at all is not said to be wrong (no row of it to compare)', silent, 'you sent');
await s3.close();

await s.close(); srv.close(); srv.closeAllConnections?.();
process.exit(done() ? 1 : 0);
