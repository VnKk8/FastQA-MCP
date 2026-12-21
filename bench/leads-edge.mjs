// Leads that said something false, or kept silent, on ordinary pages (the review of 1.4.4): a list set twice in one act,
// a total under a table whose range ("1–10 of 23") stands below it, a value that is gone after a reload, and a count of
// rows that stopped at what was read. Each with its counterpart that must still be said.
import http from 'node:http';
import { connect, suite } from './lib.mjs';

const doc = (t, m) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${t}</title></head><body><main>${m}</main></body></html>`;
const rows = (n) => Array.from({ length: n }, (_, i) => `<tr><td>Order ${i + 1} for a customer with a long name</td><td>${i % 2 ? 'Paid' : 'Open'}</td><td>${(100 + i * 10).toFixed(2)} €</td></tr>`).join('');
const orders = (range, extra = '') => doc('Orders', `<h1>Orders</h1><label>Status <select onchange="for(const r of document.querySelectorAll('tbody tr'))r.hidden=this.value!=='All'&&r.children[1].textContent!==this.value"><option>All</option><option>Paid</option><option>Open</option></select></label>
  <table><thead><tr><th>Order</th><th>Status</th><th>Amount</th></tr></thead><tbody>${rows(10)}</tbody><tfoot><tr><td>Total of all pages</td><td></td><td>6210.40 €</td></tr></tfoot></table>${extra}<p>${range}</p>`);
const sums = (x = '', head = '') => `<table><thead>${head}<tr><th>Item</th><th>Amount</th></tr></thead><tbody>${x}${[10, 11, 12, 13].map((n, i) => `<tr><td>Item ${i + 1}</td><td>${n}.00</td></tr>`).join('')}<tr><td>Total</td><td>999.00</td></tr></tbody></table>`;
// where a page puts the range of a list whose total is of all its pages
const ranges = {
  'a small table under it': `${sums()}<table><tr><td><a href="#">Prev</a></td><td>1-4 of 124</td><td><a href="#">Next</a></td></tr></table>`, 'a small table above it': `<table><tr><td>1-4 of 124</td></tr></table>${sums()}`,
  'a table in the foot of its card': `<div class="card"><div>${sums()}</div><div><table><tr><td>1-4 of 124</td></tr></table></div></div>`, 'a row of its head': sums('', '<tr><td colspan="2">Showing 1-4 of 124</td></tr>'),
  'its first row': sums('<tr><td colspan="2">Showing 1-4 of 124</td></tr>'), 'a heading cell': sums().replace('Item</th>', 'Item <small>1-4 of 124</small></th>'), 'the end of a long text above it': `<p>${'Text about the list. '.repeat(120)}Rows 1-4 of 124</p>${sums()}`, 'a layout table around it': `<table><tr><td>${sums()}</td></tr><tr><td>1-4 of 124</td></tr></table>`,
};
// forms the browser sends itself: the server keeps what it keeps and answers with the way back to the form
const field = (label, name, v = '', more = '') => `<label>${label} <input name="${name}" value="${v}"${more}></label>`;
const forms = {
  comment: { start: { said: [], who: '', mail: '' }, page: (d) => `<ol>${d.said.map((c) => `<li>${c}</li>`).join('')}</ol><label>Comment <textarea name="c"></textarea></label>${field('Name', 'who', d.who)}${field('Email', 'mail', d.mail)}`, keep: (d, f) => ({ said: [...d.said, f.get('c')], who: f.get('who'), mail: f.get('mail') }),
    steps: [['Comment', 'Nice post, thank you'], ['Name', 'Jo Tester'], ['Email', 'jo@test.example']] },
  contact: { start: {}, page: () => `${field('Your email', 'mail', 'jo.smith@shop.example')}<label>Message <textarea name="m">Hello, I have a question about my order.</textarea></label>`, keep: (d) => d, steps: [['Your email', 'other@test.example'], ['Message', 'Where is my parcel?']] },
  profile: { start: { name: 'Ada Stone', phone: '(555) 123-4567' }, page: (d) => `${field('Full name', 'name', d.name)}${field('Phone', 'phone', d.phone)}${field('Reason for the change', 'why')}<label><input type="checkbox" name="ok"> I confirm the data is correct</label>`,
    keep: (d, f) => ({ name: f.get('name'), phone: f.get('phone').replace(/\D/g, '').replace(/(...)(...)(....)/, '($1) $2-$3') }), steps: [['Full name', 'Ada Rivers'], ['Phone', '5559876543'], ['Reason for the change', 'Married'], ['I confirm the data is correct']] },
  signin: { start: { user: '' }, page: (d) => `${d.user ? '<p role="alert">Wrong user or password</p>' : ''}${field('User', 'user', d.user)}<label><input type="checkbox" name="r"> Remember me</label>`, keep: (d, f) => ({ user: f.get('user') }), steps: [['User', 'jotester'], ['Remember me']] },
  hours: { start: { project: 'Beta migration' }, page: (d) => `${field('Project', 'project', d.project)}${field('Task', 'task')}${field('Hours', 'h', '1')}<label>Rate <select name="r"><option>Day</option><option selected>Normal</option><option>Night</option></select></label>`, keep: (d, f) => ({ project: f.get('project') }), steps: [['Project', 'Alpha relaunch'], ['Task', 'Review'], ['Hours', '3'], ['Rate', 'Night']] },
  written: { start: { name: 'Ada Stone', post: 'SW1A 1AA', tags: 'red, blue', key: '••••••••1234' }, page: (d) => `${field('Full name', 'name', d.name)}${field('Postcode', 'post', d.post)}${field('Tags', 'tags', d.tags)}${field('Api key', 'k1', d.key)}${field('Backup key', 'k2', '••••••••')}`,
    keep: (d, f) => ({ name: f.get('name'), post: f.get('post').toUpperCase().replace(/(.{3})$/, ' $1'), tags: f.get('tags').split(/,\s*/).sort().join(', '), key: '••••••••' + f.get('k1').slice(-4) }), steps: [['Full name', 'Ada Rivers'], ['Postcode', 'ec1a1bb'], ['Tags', 'green, amber'], ['Api key', 'demo-key-000-9876'], ['Backup key', 'demo-key-000-5555']] },
  card: { start: { name: 'Ada Stone' }, page: (d) => `${field('Full name', 'name', d.name)}${field('Card number', 'c', '4111 1111 1111 1111', ' autocomplete="cc-number"')}${field('Iban', 'iban', 'XX00 1234 5678 9012')}`, keep: (d, f) => ({ name: f.get('name') }), steps: [['Full name', 'Ada Rivers'], ['Card number', '5500 0000 0000 0004'], ['Iban', 'XX99 9999 9999 9999']] },
  address: { start: { name: 'Ada Stone', street: '1 Old Road' }, page: (d) => `${field('Full name', 'name', d.name)}${field('Street', 'street', d.street)}`, keep: (d, f) => ({ ...d, name: f.get('name') }), steps: [['Full name', 'Ada Rivers'], ['Street', '22 New Lane']] },
};
const held = {};
let keeps = { phone: '0888 123 456', city: 'Varna', plan: 'Basic', news: false, note: 'old note' };
const srv = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x'); const p = u.pathname;
  const html = (b) => { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end(b); };
  if (p === '/api/profile') {
    let body = ''; req.on('data', (d) => { body += d; });
    // takes the call and answers 200; what it does not keep is named in the address
    req.on('end', () => { const lost = (u.searchParams.get('lost') ?? '').split(','); for (const [k, v] of Object.entries(JSON.parse(body))) if (!lost.includes(k)) keeps[k] = v; res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"ok":true}'); });
    return;
  }
  if (p === '/account') return html(doc('Account', `<h1>Account</h1><form onsubmit="event.preventDefault();const v=(i)=>document.getElementById(i);fetch('/api/profile?lost=${u.searchParams.get('lost') ?? ''}',{method:'POST',body:JSON.stringify({phone:v('ph').value,city:v('ci').value,plan:v('pl').value,news:v('ne').checked,note:v('no').value})}).then(()=>{v('m').textContent='Profile saved'})">
    <label>Phone <input id="ph" value="${keeps.phone}"></label><label>City <input id="ci" value="${keeps.city}"></label>
    <label>Plan <select id="pl">${['Basic', 'Plus', 'Pro'].map((x) => `<option${x === keeps.plan ? ' selected' : ''}>${x}</option>`).join('')}</select></label>
    <label><input type="checkbox" id="ne"${keeps.news ? ' checked' : ''}> Newsletter</label><label>Note <textarea id="no">${keeps.note}</textarea></label>
    <button>Save profile</button></form><p id="m" role="status"></p>`));
  if (p === '/add') return html(doc('Add', '<h1>Add a guest</h1><form onsubmit="event.preventDefault();fetch(\'/api/profile\',{method:\'POST\',body:\'{}\'}).then(()=>{m.textContent=\'Added\'})"><label>Name <input></label><label>Quantity <input value="1"></label><label>Country <select><option>Bulgaria</option><option>France</option></select></label><button>Add</button></form><p id="m" role="status"></p>'));
  if (p === '/refused') return html(doc('Contact', `<h1>Contact</h1>${req.method === 'POST' ? '<p role="alert">Phone is not valid</p>' : ''}<form method="post"><label>Phone <input name="a" value="0888 123 456"></label><label>City <input name="b" value="${req.method === 'POST' ? 'Burgas' : ''}"></label><button>Send</button></form>`));
  if (p === '/contact') return html(doc('Contact', '<h1>Contact</h1><form><label>Phone <input value=""></label><button type="button">Send</button></form>'));
  if (p === '/reverts') return html(doc('Filter', '<h1>Filter</h1><label>Status <select id="s"><option>All</option><option>Paid</option><option>Open</option></select></label><button onclick="document.getElementById(\'s\').value=\'All\'">Apply</button>'));
  if (p.startsWith('/total/')) return html(doc('Orders', `<h1>Orders</h1>${ranges[decodeURIComponent(p.slice(7))]}`));
  if (p.startsWith('/form/')) {
    const k = p.slice(6); const f = forms[k]; const d = (held[k] ??= f.start);
    if (req.method !== 'POST') return html(doc(k, `<h1>${k}</h1><form method="post">${f.page(d)}<button>Send it</button></form>`));
    let body = ''; req.on('data', (x) => { body += x; }); req.on('end', () => { held[k] = f.keep(d, new URLSearchParams(body)); res.writeHead(302, { location: p }); res.end(); });
    return;
  }
  if (p === '/copy') return html(doc('Order', `<h1>Order</h1><label>Shipping city <input id="a"></label><label>Billing city <input id="b" oninput="a.value=this.value"></label>${['c', 'd'].map((i) => `<label>${i === 'c' ? 'Weight' : 'Price'} unit <select id="${i}"${i === 'd' ? ' onchange="c.value=this.value"' : ''}><option>kg</option><option>lb</option><option>oz</option></select></label>`).join('')}<label><input type="checkbox" id="n"> Newsletter</label><button onclick="m.textContent='ok'">Apply</button><p id="m"></p>`));
  if (p === '/exact' || p === '/over') return html(doc('Long', `<h1>Long</h1><ul>${Array.from({ length: p === '/over' ? 400 : 399 }, (_, i) => `<li>${p === '/over' ? 'Row' : 'Entry'} number ${i + 1}</li>`).join('')}</ul><p hidden>not shown</p><p></p><p> </p>`));
  if (p === '/range') return html(orders('1–10 of 23'));
  if (p === '/range-far') return html(orders('Page 1 of 3', '<p>All amounts in euro, with tax.</p>'.repeat(4)));
  if (p === '/no-range') return html(orders('All orders of the month'));
  if (p === '/big') return html(doc('Big', `<h1>Big</h1><table><thead><tr><th>Order</th><th>Status</th><th>Amount</th></tr></thead><tbody>${rows(600)}</tbody></table>`));
  if (p === '/small') return html(doc('Small', `<h1>Small</h1><ul>${Array.from({ length: 60 }, (_, i) => `<li>Entry number ${i + 1} of this list</li>`).join('')}</ul>`));
  html(doc('Home', '<h1>Home</h1>'));
});
srv.keepAliveTimeout = 120_000;
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${srv.address().port}`;
const { check, has, lacks, done } = suite('leads-edge');
const s = await connect({ prefix: 'fq-leads-edge-' });
const act = (...steps) => s.call('act', { steps });

// 1. a list set twice in one act: the later choice is the one that counts
await s.call('open', { url: `${base}/range` });
const twice = await act({ do: 'select', target: 'Status', value: 'Paid' }, { do: 'read' }, { do: 'select', target: 'Status', value: 'All' });
lacks('a list set again in the same act is not reported as a choice that did not hold', twice, 'not the "Paid" chosen');
await s.call('open', { url: `${base}/reverts` });
has('…a choice the page takes back still is', await act({ do: 'select', target: 'Status', value: 'Paid' }, { do: 'click', target: 'Apply' }), 'shows "All" after click "Apply", not the "Paid" chosen');
has('…also when it is the second one', await act({ do: 'select', target: 'Status', value: 'Paid' }, { do: 'select', target: 'Status', value: 'Open' }, { do: 'click', target: 'Apply' }), 'not the "Open" chosen');

await s.call('open', { url: `${base}/copy` });
const copy = await act({ do: 'fill', target: 'Shipping city', value: 'Oslo' }, { do: 'fill', target: 'Billing city', value: 'Bergen' }, { do: 'select', target: 'Weight unit', value: 'lb' }, { do: 'select', target: 'Price unit', value: 'oz' }, { do: 'click', target: 'Apply' });
has('…a field that another field of the act wrote over still is', copy, 'holds "Bergen" after click "Apply", not the "Oslo" entered');
has('…and a list that another one wrote over', copy, 'shows "oz" after click "Apply", not the "lb" chosen');
await s.call('open', { url: `${base}/copy`, fresh: true });
const boxes = await act({ do: 'check', target: 'Newsletter' }, { do: 'press', value: 'Shift' }, { do: 'uncheck', target: 'css=#n' });
lacks('…a box set again under another name is not', boxes, 'unchecked again');

// 2. a total of all pages under one page of the list
// (each in a session of its own: a lead is said once in a session)
const total = async (p) => {
  const lane = p.slice(1);
  await s.call('open', { url: `${base}/`, lane });
  const t = await s.call('act', { lane, steps: [{ do: 'goto', value: base + p }, { do: 'read' }] });
  await s.call('close', { lane });
  return t.split('\n').filter((l) => /lead: /.test(l)).join('\n');
};
lacks('a total over a list whose range stands below the table is no lead', await total('/range'), '6210.40');
lacks('…nor when other text stands between them', await total('/range-far'), '6210.40');
has('…a total that does not add up on a whole list still is', await total('/no-range'), '6210.40');
const over = []; let n = 0;
for (const where of Object.keys(ranges)) {
  const lane = `sum${n++}`; const first = await s.call('open', { url: `${base}/total/${encodeURIComponent(where)}`, lane });
  const t = first + await s.call('act', { lane, steps: [{ do: 'read' }] }); await s.call('close', { lane });
  if (/lead: .*999\.00/.test(t)) over.push(where);
}
check('…wherever a page puts that range', over.length === 0, over.join(' | '));

// 3. a value saved with an answer of 200 that the form does not hold when it is opened again
const save = async (lost, ...after) => {
  keeps = { phone: '0888 123 456', city: 'Varna', plan: 'Basic', news: false, note: 'old note' };
  const at = `${base}/account?lost=${lost}`;
  await s.call('open', { url: at, fresh: true });
  return act({ do: 'fill', target: 'Phone', value: '0899 111 222' }, { do: 'fill', target: 'City', value: 'Burgas' }, { do: 'select', target: 'Plan', value: 'Pro' }, { do: 'check', target: 'Newsletter' }, { do: 'fill', target: 'Note', value: 'call after five' },
    { do: 'click', target: 'Save profile' }, { do: 'expect_text', value: 'Profile saved' }, ...(after.length ? after : [{ do: 'goto', value: at }, { do: 'read' }]));
};
const lost = await save('phone');
const leads = (t) => t.split('\n').filter((l) => /lead: you sent/.test(l));
check('a value that is gone when the form is opened again is a lead', leads(lost).some((l) => /"0899 111 222" in "Phone" \(answered 200\)/.test(l) && /"0888 123 456"/.test(l)), lost);
check('…and only that one', leads(lost).length === 1, leads(lost).join('\n'));
const choice = await save('plan,news');
check('…a choice too', leads(choice).length === 1 && /"Pro" in "Plan"/.test(leads(choice).join()) && /"Basic"/.test(leads(choice).join()), choice);
keeps = { phone: '0888 123 456', city: 'Varna', plan: 'Basic', news: true, note: 'old note' };
await s.call('open', { url: `${base}/account?lost=news`, fresh: true });
const box = await act({ do: 'fill', target: 'City', value: 'Burgas' }, { do: 'uncheck', target: 'Newsletter' }, { do: 'click', target: 'Save profile' }, { do: 'expect_text', value: 'Profile saved' }, { do: 'goto', value: `${base}/account?lost=news` });
check('…but no box: one that is ticked again may be ticked each time the form opens', /PASSED 5\/5/.test(box) && leads(box).length === 0, box);
const alone = await (async () => {
  keeps = { phone: '0888 123 456', city: 'Varna', plan: 'Basic', news: false, note: 'old note' };
  await s.call('open', { url: `${base}/account?lost=phone`, fresh: true });
  return act({ do: 'fill', target: 'Phone', value: '0877 000 111' }, { do: 'click', target: 'Save profile' }, { do: 'expect_text', value: 'Profile saved' }, { do: 'goto', value: `${base}/account?lost=phone` });
})();
check('…nothing is said when no other change shows that the form holds the saved record', leads(alone).length === 0, alone);
// ordinary forms that hold their own texts again, or the same value written in another way
const send = async (k) => {
  await s.call('open', { url: `${base}/form/${k}`, fresh: true });
  const t = await act(...forms[k].steps.map(([target, value]) => (value === undefined ? { do: 'check', target } : target === 'Rate' ? { do: 'select', target, value } : { do: 'fill', target, value })), { do: 'click', target: 'Send it' }, { do: 'read' });
  return { t, said: t.split('\n').filter((l) => /lead: you/.test(l)) };
};
const wrong = [];
for (const k of Object.keys(forms)) { if (k === 'address') continue; const r = await send(k); if (!/PASSED/.test(r.t)) wrong.push(`${k}: ${r.t.slice(0, 300)}`); if (r.said.length) wrong.push(`${k}: ${r.said.join(' ')}`); if (/4111 1111|1234 5678/.test(r.t)) wrong.push(`${k}: shows what the page's listing masks`); }
check('no such lead on a comment, a contact, a login, a profile with a reason, a form for the next record, or a value written in another way', wrong.length === 0, wrong.join('\n     '));
has('…while a card number that did not hold is told without the one the page has', (await send('card')).t, 'holds another value after click "Send it", not the "5500 0000 0000 0004" entered');
const addr = await send('address');
check('…and one where a form the browser sent itself holds the old street again', addr.said.length === 1 && /"22 New Lane" in "Street" \(answered 302\).*"1 Old Road"/.test(addr.said.join()), addr.t);
const kept = await save('');
check('a form that holds everything gives no such lead', leads(kept).length === 0, kept);
const filled = await save('phone', { do: 'goto', value: `${base}/account?lost=phone` }, { do: 'fill', target: 'Phone', value: '0866 555 444' }, { do: 'read' });
check('…nor one that the act itself filled again', leads(filled).length === 0, filled);
const elsewhere = await save('', { do: 'goto', value: `${base}/contact` }, { do: 'read' });
check('…nor does another form with a field of the same name', leads(elsewhere).length === 0, elsewhere);
await s.call('open', { url: `${base}/add`, fresh: true });
const next = await act({ do: 'fill', target: 'Name', value: 'Ada Stone' }, { do: 'fill', target: 'Quantity', value: '3' }, { do: 'select', target: 'Country', value: 'France' }, { do: 'click', target: 'Add' }, { do: 'expect_text', value: 'Added' }, { do: 'goto', value: `${base}/add` }, { do: 'read' });
check('…nor the empty form for the next record, with its defaults', leads(next).length === 0, next);
await s.call('open', { url: `${base}/refused`, fresh: true });
const again = await act({ do: 'fill', target: 'Phone', value: '12' }, { do: 'fill', target: 'City', value: 'Burgas' }, { do: 'click', target: 'Send' }, { do: 'read' });
check('…nor a form that comes back refused, with a page of its own', leads(again).length === 0, again);

// 4. how much more there is
await s.call('open', { url: `${base}/`, fresh: true });
const big = await s.call('open', { url: `${base}/big` });
const more = /\(\+(\d+)( or)? more/.exec(big);
check('a page with more text than was read does not give what was read as the count of the rest', !more || Number(more[1]) >= 1200 || /or more|at least/.test(big), big.split('\n').filter((l) => /more/.test(l)).join(' | '));
has('…it says where the rest is found', big, 'snapshot {seek');
has('…and it is found there', await s.call('snapshot', { seek: 'Order 600 ' }), 'Order 600 for a customer');
lacks('…a page of exactly as many texts as are read is not called longer', await s.call('open', { url: `${base}/exact` }), 'or more');
has('…a page of one more is', await s.call('open', { url: `${base}/over` }), 'or more');
has('…a page read whole gives its count', await s.call('open', { url: `${base}/small` }), 'more: snapshot {mode');

await s.close(); srv.close(); srv.closeAllConnections?.();
process.exit(done() ? 1 : 0);
