// What a result says about the content of the page, where no call failed and no error was logged. A tester notices
// that the quantity typed as 4 reads 2 after the save; an agent that only reads "POST 200" and "QA: clean" does not
// (seen on a practice shop: fastqa raised a lead for 2 of 11 planted defects, both HTTP 404s).
//
// 1. A value that did not hold: a field, a list or a box that a batch set holds something else once a later step of
//    the batch has run. Said as a fact under the step that set it, and only then: a value that was kept, one the page
//    only wrote differently ("4.00"), a form that was emptied after its submit and a page that went elsewhere say nothing.
// 2. A filled form that was not sent, and nothing says why (DEAD-SUBMIT): no request, the text of the page unchanged,
//    no field marked. Not for a page that answers in any way, hides rows, takes the form away or sends a moment later.
// 3. Test ideas from what a field is for (a phone number of letters), named with their values in the page line, once.
// 4. A lead about a page that does not exist speaks of the page and the link, not of an endpoint and its inputs.
// 5. A form that is sent: under the click that sent it, the checks its fields still wait for, and a value it was sent
//    with that is none of its kind (letters for a phone number). Said once; never for a form that was refused.
// 6. The plan: the checks the user asked for, passed on once (open {plan}), and the batches that name one of them (act
//    {plan_item}). A result says what of the plan is checked and what is still open, when that changed. Coverage is
//    measured against this list only: with no plan, nothing is said, and nothing is guessed from the site.
// End to end over MCP, against pages served here.
import http from 'node:http';
import { connect, suite } from './lib.mjs';

const { has, lacks, check, done } = suite('qa-content');

const html = (title, body, script = '') => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title><style>body{margin:0;padding:20px;font:16px sans-serif}</style></head><body><h1>${title}</h1>${body}<p role="status" id="st"></p><script>const say = (t) => { document.getElementById('st').textContent = t; };${script}</script></body></html>`;
// a cart whose line is drawn again after the server answered: the field is a new element each time. `keep` says what
// the server makes of the quantity that was sent.
const cart = (title, keep) => html(title, '<div id="line"></div>', `
  const draw = (q) => { document.getElementById('line').innerHTML = '<label>Quantity <input id="q" type="number" min="1" value="' + q + '"></label> <button type="button" id="u">Update</button> <span id="tot">Total: ' + q * 46 + '.00</span>'; document.getElementById('u').onclick = update; };
  const update = async () => { const sent = document.getElementById('q').value; await fetch('/api/qty', { method: 'POST', body: sent }); draw((${keep})(sent)); say('Cart updated'); };
  draw(1);`);

const pages = {
  '/cart': () => cart('Cart', '() => 2'),                      // the defect: whatever was sent, 2 comes back
  '/cart-ok': () => cart('Cart that keeps', '(s) => s'),       // the opposite: the value is kept
  // a save that brings each value back as another one, in ways 1.0.13 called the same: another day with the same
  // numbers, another currency, cut, a letter lost, the neighbouring size, a time with its parts swapped
  '/profile-bad': () => html('Profile', `<label>Birthday <input id="bd"></label> <label>Price limit <input id="pr"></label> <label>First name <input id="fn"></label>
<label>Email <input id="em"></label> <label>Size <select id="sz"><option>S</option><option>XL</option><option>XXL</option></select></label> <label>Call time <input id="ct"></label>
<button type="button" id="sv">Save</button>`, `document.getElementById('sv').onclick = async () => { await fetch('/api/qty', { method: 'POST', body: 'p' });
  const set = (id, v) => { document.getElementById(id).value = v; };
  set('bd', '2026-06-12'); set('pr', '€10'); set('fn', 'Jo'); set('em', 'ann@example.co'); set('sz', 'XXL'); set('ct', '05:10'); say('Saved'); };`),
  // a save that writes each value the Bulgarian way: the same day with its month as a word, the national phone number
  '/profile-bg': () => html('Профил', `<div lang="bg"><label>Рождена дата <input id="bd"></label> <label>Телефон <input id="ph"></label> <label>Сума <input id="am"></label>
<button type="button" id="sv">Запази</button></div>`, `document.getElementById('sv').onclick = async () => { await fetch('/api/qty', { method: 'POST', body: 'p' });
  const set = (id, v) => { document.getElementById(id).value = v; };
  set('bd', '6 декември 2026 г.'); set('ph', '088 123 4567'); set('am', '12,50 лв.'); say('Запазено'); };`),
  // a day and a month that change places: written back the same way, and read month first on a page in German
  '/date-swap': () => html('Delivery', `<label>Delivery date <input id="dd"></label> <button type="button" id="sv">Save</button>`, `document.getElementById('sv').onclick = async () => { await fetch('/api/qty', { method: 'POST', body: 'd' });
  const f = document.getElementById('dd'); const p = f.value.split('/'); f.value = [p[1], p[0], p[2]].join('/'); say('Saved'); };`),
  '/date-de': () => html('Lieferung', `<div lang="de"><label>Lieferdatum <input id="ld"></label> <label>Rechnungsdatum <input id="rd"></label> <button type="button" id="sv">Speichern</button></div>`, `document.getElementById('sv').onclick = async () => { await fetch('/api/qty', { method: 'POST', body: 'd' });
  const iso = (id, dayFirst) => { const f = document.getElementById(id); const p = f.value.split('/'); f.value = dayFirst ? p[2] + '-' + p[1] + '-' + p[0] : p[2] + '-' + p[0] + '-' + p[1]; };
  iso('ld', false); iso('rd', true); say('Gespeichert'); };`),
  '/cart-fmt': () => html('Cart that formats', `<label>Amount <input id="a" value="1"></label> <label>Phone <input id="p"></label> <label>Name <input id="n"></label> <label>Date <input id="d"></label> <button type="button" id="s">Save</button>`, `
  document.getElementById('s').onclick = async () => { await fetch('/api/qty', { method: 'POST', body: 'x' });
    document.getElementById('a').value = Number(document.getElementById('a').value).toFixed(2);
    document.getElementById('p').value = '(555) 555-0123'; document.getElementById('n').value = 'Ann Lee'; document.getElementById('d').value = '06/12/2026'; say('Saved'); };`),
  '/comment': () => html('Comment', `<form id="f"><label>Comment <textarea id="c"></textarea></label> <label>Name <input id="n"></label> <label><input type="checkbox" id="k"> Notify me</label> <label>Topic <select id="t"><option>General</option><option>Defect</option></select></label> <button>Post</button></form>`, `
  document.getElementById('f').onsubmit = async (e) => { e.preventDefault(); await fetch('/api/qty', { method: 'POST', body: 'c' }); e.target.reset(); say('Thank you'); };`),
  '/city': () => html('City', `<label>City <input id="c"></label> <button type="button" id="o" hidden>New York</button>`, `
  const c = document.getElementById('c'), o = document.getElementById('o'); c.oninput = () => { o.hidden = !c.value; }; o.onclick = () => { c.value = 'New York'; o.hidden = true; };`),
  '/currency': () => html('Currency', `<label>Currency <select id="cur"><option>USD</option><option>EUR</option><option>GBP</option></select></label> <button type="button" id="ap">Apply</button> <span>Price: $46.00</span>`, `
  document.getElementById('ap').onclick = async () => { await fetch('/api/qty', { method: 'POST', body: 'cur' }); document.getElementById('cur').value = 'USD'; say('Applied'); };`),
  '/currency-ok': () => html('Currency that keeps', `<label>Currency <select id="cur"><option>USD</option><option>EUR</option></select></label> <button type="button" id="ap">Apply</button>`, `
  document.getElementById('ap').onclick = async () => { await fetch('/api/qty', { method: 'POST', body: 'cur' }); say('Applied'); };`),
  '/boxes': () => html('Boxes', `<label><input type="checkbox" id="news"> Newsletter</label> <label><input type="checkbox" id="terms" checked> Terms</label> <label><input type="checkbox" id="gift"> Gift wrap</label> <button type="button" id="sv">Save</button>`, `
  document.getElementById('sv').onclick = async () => { await fetch('/api/qty', { method: 'POST', body: 'b' }); document.getElementById('news').checked = false; document.getElementById('terms').checked = true; say('Saved'); };`),
  '/step1': () => html('Step one', `<label>Email <input id="e"></label> <button type="button" onclick="location.href='/step2'">Next</button>`),
  '/step2': () => html('Step two', `<label>Email <input id="e" value="someone.else@example.com"></label>`),
  // 2. a reply form, and what its page does with a submission. `how`: the script that handles it.
  ...Object.fromEntries(Object.entries({
    // the defects: the page cancels the submission and does nothing else
    '/reply': `f.onsubmit = (e) => { e.preventDefault(); };`,
    '/reply-click': `document.getElementById('post').onclick = (e) => { e.preventDefault(); };`,
    '/reply-style': `f.onsubmit = (e) => { e.preventDefault(); document.getElementById('em').className = 'bad'; document.getElementById('nm').className = 'bad'; };`,
    // the opposites: the page answers in some way
    '/reply-ok': `f.onsubmit = async (e) => { e.preventDefault(); await fetch('/api/qty', { method: 'POST', body: 'r' }); say('Thank you'); };`,
    '/reply-msg': `f.onsubmit = (e) => { e.preventDefault(); say('Please enter a valid email address'); };`,
    '/reply-late': `f.onsubmit = (e) => { e.preventDefault(); setTimeout(() => fetch('/api/qty', { method: 'POST', body: 'r' }), 700); };`,
    '/reply-filter': `f.onsubmit = (e) => { e.preventDefault(); for (const li of document.querySelectorAll('#list li')) li.hidden = !li.textContent.includes(document.getElementById('cm').value); };`,
    '/reply-hide': `f.onsubmit = (e) => { e.preventDefault(); f.style.display = 'none'; };`,
    '/reply-native': ``,
  }).map(([path, how]) => [path, () => html(`Reply ${path.slice(7) || 'dead'}`, `<style>.bad{border:2px solid red}</style>
<form id="f"${path === '/reply-native' ? ' action="/reply-sent"' : ''}><label>Comment <textarea id="cm"></textarea></label> <label>Name <input id="nm"></label> <label>Email <input id="em"${path === '/reply-native' ? ' type="email" required' : ''}></label> <button id="post">Post Comment</button></form>
<ul id="list"><li>first comment</li><li>second comment</li><li>third remark</li></ul>`, `const f = document.getElementById('f'); ${how}`)])),
  '/reply-sent': () => html('Reply sent', '<p>Your comment awaits moderation</p>'),
  // 3. fields whose names say what they are for, with nothing declared that would guard them
  '/details': () => html('Your details', `<form><label>Phone <input id="ph"></label> <label>Postal code <input id="zip"></label> <label>Your e-mail <input id="em"></label>
<label>Quantity <input id="qty" type="number"></label> <label>Coupon code <input id="cp"></label> <label>Photo title <input id="pt"></label>
<label>Mobile <input id="mb" type="tel" pattern="[0-9]{10}"></label> <label>Password <input id="pw" type="password"></label> <button>Continue</button></form>`),
  // 4. a link to a page that does not exist, and a call the server refuses
  '/links': () => html('Links', `<a href="/missing/maker/">Maker</a> <button type="button" id="b">Load</button>`, `document.getElementById('b').onclick = async () => { await fetch('/api/none', { method: 'POST', body: '{}' }); say('Could not load'); };`),
  '/need': () => html('Need', `<form><label>Full name <input id="fn" required></label> <label>Age <input id="ag" type="number" min="18" required></label> <button>Go</button></form>`),
  // the same field on two pages, with another limit on each; and a field that has no name at all
  '/stock-a': () => html('Stock a', `<form><label>Pieces <input type="number" min="1" max="15"></label> <input type="number" min="2" max="9"> <button>Add</button></form>`),
  '/stock-b': () => html('Stock b', `<form><label>Pieces <input type="number" min="1" max="12"></label> <input type="number" min="3" max="7"> <button>Add</button></form>`),
  '/find': () => html('Find', `<form role="search"><label>Search <input id="s" type="search"></label> <button>Go</button></form>`),
  // the same fields with names in another language: what they are for is in their autofill token or keyboard
  '/details-bg': () => html('Данни', `<form><label>Телефон <input id="ph" autocomplete="tel"></label> <label>Пощенски код <input id="zip" autocomplete="shipping postal-code"></label>
<label>Имейл <input id="em" inputmode="email"></label> <label>Град <input id="ct" autocomplete="address-level2"></label> <button>Напред</button></form>`),
  // the same purposes by the words of the name only, in other languages, and names that only look alike
  '/details-words': () => html('Details', `<form><label>Telefonnummer <input id="a"></label> <label>Teléfono móvil <input id="b"></label> <label>Courriel <input id="c"></label>
<label>Пощенски код <input id="d"></label> <label>CAP <input id="e"></label> <label>Captcha <input id="f"></label> <label>Capital city <input id="g"></label> <label>Telephoto lens <input id="h"></label> <button>Weiter</button></form>`),
  // 5. forms that are sent, each with fields of its own names (an idea is named once in a session). `how` handles it.
  ...Object.fromEntries(Object.entries({
    '/order': [`<label>Name <input id="nm"></label> <label>Daytime phone <input id="ph"></label> <label>Postcode <input id="zip"></label> <label>Promo code <input id="cp"></label> <label>Billing e-mail <input id="be"></label>`, `f.onsubmit = async (e) => { e.preventDefault(); await fetch('/api/qty', { method: 'POST', body: 'o' }); say('Order received'); };`],
    '/order-tried': [`<label>Mobile phone <input id="ph"></label> <label>ZIP <input id="zip"></label> <label>Voucher <input id="cp"></label>`, `f.onsubmit = async (e) => { e.preventDefault(); await fetch('/api/qty', { method: 'POST', body: 'o' }); say('Order received'); };`],
    '/order-plain': [`<label>Telephone <input id="ph" name="t"></label> <label>Post code <input id="zip" name="z"></label>`, '', ' action="/order-done"'],
    // the opposites: a form that was refused, in whatever way, is not asked for more checks
    '/order-refuse': [`<label>Contact phone <input id="ph"></label>`, `f.onsubmit = (e) => { e.preventDefault(); say('Please enter a valid phone number'); };`],
    '/order-fail': [`<label>Work phone <input id="ph"></label>`, `f.onsubmit = async (e) => { e.preventDefault(); await fetch('/api/none', { method: 'POST', body: 'o' }); };`],
    '/order-error': [`<label>Home phone <input id="ph"></label>`, `f.onsubmit = async (e) => { e.preventDefault(); await fetch('/api/qty', { method: 'POST', body: 'o' }); document.getElementById('st').className = 'error'; say('Error: the order could not be placed'); };`],
    '/order-need': [`<label>Cell phone <input id="ph"></label> <label>Full name <input id="fn" required></label>`, ''],
    // a form the page cancels without a word, whatever it holds
    '/order-dead': [`<label>Office phone <input id="ph"></label> <label>Area postcode <input id="zip"></label>`, `f.onsubmit = (e) => { e.preventDefault(); };`],
    '/order-var': [`<label>Day phone <input id="ph"></label>`, `f.onsubmit = async (e) => { e.preventDefault(); await fetch('/api/qty', { method: 'POST', body: 'o' }); say('Order received'); };`],
    '/order-held': [`<label>Name <input id="nm"></label> <label>Evening phone <input id="ph" value="call-me"></label>`, `f.onsubmit = async (e) => { e.preventDefault(); await fetch('/api/qty', { method: 'POST', body: 'o' }); say('Order received'); };`],
    '/order-secret': [`<label>Login <input id="lg"></label> <label>Password <input id="pw" type="password"></label>`, `f.onsubmit = async (e) => { e.preventDefault(); await fetch('/api/qty', { method: 'POST', body: 'o' }); say('Welcome'); };`],
    // 5b. forms that no listing has shown: the page is reached inside the batch that fills and sends them
    '/order-b1': [`<label>Line phone <input id="ph"></label>`, `f.onsubmit = async (e) => { e.preventDefault(); await fetch('/api/qty', { method: 'POST', body: 'o' }); say('Order received'); };`],
    '/order-b2': [`<label>Desk phone <input id="ph"></label>`, `f.onsubmit = (e) => { e.preventDefault(); };`],
    '/order-b3': [`<label>Login name <input id="lg"></label> <label>Password <input id="pw" type="password"></label>`, `f.onsubmit = async (e) => { e.preventDefault(); await fetch('/api/qty', { method: 'POST', body: 'o' }); say('Welcome'); };`],
    '/order-b4': [`<label>Reception phone <input id="ph"></label> <label>Reception e-mail <input id="em"></label>`, `f.onsubmit = async (e) => { e.preventDefault(); await fetch('/api/qty', { method: 'POST', body: 'o' }); say('Order received'); };`],
    // 5c. a refusal that is about one field and passes over another. This one checks the address only, and sends once it is good.
    '/order-part': [`<label>Courier phone <input id="ph"></label> <label>Courier postcode <input id="zip"></label> <label>Courier e-mail <input id="em"></label>`,
      `f.onsubmit = async (e) => { e.preventDefault(); const v = document.getElementById('em').value; const at = v.indexOf('@'); if (at < 1 || v.indexOf('.', at) < 0) { say('Please enter a valid e-mail address'); return; } await fetch('/api/qty', { method: 'POST', body: 'o' }); say('Order received'); };`],
    // …marks the phone field without a word (aria-invalid), and the same with a class only
    '/order-mark': [`<label>Porter phone <input id="ph"></label> <label>Porter postcode <input id="zip"></label>`, `f.onsubmit = (e) => { e.preventDefault(); document.getElementById('ph').setAttribute('aria-invalid', 'true'); };`],
    '/order-class': [`<style>.is-invalid{border:2px solid red}</style><label>Driver phone <input id="ph"></label> <label>Driver postcode <input id="zip"></label>`, `f.onsubmit = (e) => { e.preventDefault(); document.getElementById('ph').className = 'is-invalid'; };`],
    // the opposites: a refusal that is about no field, and a value of a placeholder
    '/order-vague': [`<label>Depot phone <input id="ph"></label> <label>Depot postcode <input id="zip"></label>`, `f.onsubmit = (e) => { e.preventDefault(); document.getElementById('st').className = 'error'; say('Error: please correct the form'); };`],
    '/order-part-var': [`<label>Agent phone <input id="ph"></label> <label>Agent e-mail <input id="em"></label>`, `f.onsubmit = (e) => { e.preventDefault(); say('Please enter a valid e-mail address'); };`],
    // …in a language without a word list: a message beside the address field, with no mark and no field name in it
    '/order-beside': [`<div><label for="ph">Телефон</label> <input id="ph" autocomplete="tel"></div> <div><label for="zip">Пощенски код</label> <input id="zip" autocomplete="postal-code"></div> <div><label for="em">Имейл</label> <input id="em" autocomplete="email"><span id="em-note"></span></div>`,
      `f.onsubmit = (e) => { e.preventDefault(); document.getElementById('em-note').innerHTML = '<span class="field-error">Моля, проверете адреса</span>'; };`],
  }).map(([path, [fields, how, attrs = '']]) => [path, () => html(`Order ${path.slice(7) || 'form'}`, `<form id="f"${attrs}>${fields} <button id="go">Place order</button></form>`, `const f = document.getElementById('f'); ${how}`)])),
  // a form that a click puts into the page, filled and sent in the same batch
  '/order-late': () => html('Order later', `<button type="button" id="start">Start order</button><div id="box"></div>`, `document.getElementById('start').onclick = () => { document.getElementById('box').innerHTML = '<form id="f"><label>Shop phone <input id="ph"></label> <button id="go">Place order</button></form>'; document.getElementById('f').onsubmit = async (e) => { e.preventDefault(); await fetch('/api/qty', { method: 'POST', body: 'o' }); say('Order received'); }; };`),
  '/order-done': () => html('Order placed', '<p>Thank you for your order</p>'),
  // fields and a button that are no form: nothing says which fields the button sends
  '/order-loose': () => html('Order without a form', `<label>Phone number <input id="ph"></label> <button type="button" id="go">Place order</button>`, `document.getElementById('go').onclick = async () => { await fetch('/api/qty', { method: 'POST', body: 'o' }); say('Order received'); };`),
  // 7. amounts, a date and a share, each as a page writes them: a label on a line of its own, or in the same line
  '/totals': () => html('Totals', `<div>Cart Subtotal</div><div>$92.00</div><div>Shipping</div><div>$7.99</div><div>Grand Total</div><div>$199.99</div>
<p>Delivery on 12/06/2026</p><p>In stock: 45%</p><p>You save 1,250.50 €</p><p>Order no 4711</p>`),
  '/secret': () => html('Secret', `<label>Password <input type="password" id="pw"></label> <label>Token <input id="tk"></label> <button type="button" id="sv">Save</button>`, `
  document.getElementById('sv').onclick = () => { document.getElementById('pw').value = 'other-value-1'; document.getElementById('tk').value = 'other-value-2'; say('Saved'); };`),
};
const app = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  if (u.pathname === '/api/qty') { req.resume(); req.on('end', () => { res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"ok":true}'); }); return; }
  const p = pages[u.pathname];
  if (!p) { res.writeHead(404); res.end('not found'); return; }
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end(p());
});
await new Promise((r) => app.listen(0, '127.0.0.1', r));
app.keepAliveTimeout = 120_000;
const base = `http://127.0.0.1:${app.address().port}`;
const s = await connect({ prefix: 'fq-content-', env: { FASTQA_VAR_phoneword: 'letters-only' } });
const act = (steps, o = {}) => s.call('act', { steps, snapshot: 'none', ...o });
const FIRST_SEND = `put wrong values into a form's first send, all at once: a form that takes them is a finding in that call, one that refuses them shows which fields it checks`;
const KEPT = /↳ (holds|shows) "|↳ (un)?checked again/;

// ---------------------------------------------------------------- 1. a value that did not hold
{
  await s.call('open', { url: `${base}/cart` });
  let out = await act([{ do: 'fill', target: 'Quantity', value: '4' }, { do: 'click', target: 'Update' }]);
  has('a field: the value typed is another one after the save, said under the step that typed it', out, 'PASSED 2/2', '✓ fill "Quantity" "4"', '\n  ↳ holds "2" after click "Update", not the "4" entered\n');
  check('…once', out.split('not the "4" entered').length === 2, out);
  // the same through the ref of the field, which the page replaces when it draws the line again
  const snap = await s.call('snapshot', { mode: 'full' });
  const ref = /(e\d+) spinbutton "Quantity"/.exec(snap)?.[1] ?? /(e\d+) textbox "Quantity"/.exec(snap)?.[1];
  check('the field is listed with a ref', !!ref, snap);
  const update = /(e\d+) button "Update"/.exec(snap)?.[1];
  out = await act([{ do: 'fill', target: ref, value: '7' }, { do: 'click', target: update }]);
  has('…and by its ref, although the page drew the field again; the step after it is named by its control, not its ref', out, '\n  ↳ holds "2" after click "Update", not the "7" entered\n');
  // entered twice: the last entry is the one that counts, and only it is spoken of
  out = await act([{ do: 'fill', target: 'Quantity', value: '3' }, { do: 'fill', target: 'Quantity', value: '5' }, { do: 'click', target: 'Update' }]);
  has('a field set twice: said for the last entry', out, '\n  ↳ holds "2" after click "Update", not the "5" entered\n');
  lacks('…and not for the first', out, 'not the "3" entered');
  // a check that fails later does not take the fact away
  out = await act([{ do: 'fill', target: 'Quantity', value: '6' }, { do: 'click', target: 'Update' }, { do: 'expect_text', value: 'Total: 276.00' }], { keep_going: true });
  has('with a failed check after it, the fact is still said', out, 'FAILED', '\n  ↳ holds "2" after click "Update", not the "6" entered\n');
  // typed, not filled
  out = await act([{ do: 'click', target: 'Quantity' }, { do: 'press', value: 'Control+a' }, { do: 'type', target: 'Quantity', value: '9' }, { do: 'click', target: 'Update' }]);
  has('a value typed key by key', out, / {2}↳ holds "2" after click "Update", not the "\d*9" entered\n/);

  // the opposites: nothing is said
  await s.call('open', { url: `${base}/cart-ok` });
  out = await act([{ do: 'fill', target: 'Quantity', value: '4' }, { do: 'click', target: 'Update' }]);
  has('a value that is kept', out, 'PASSED 2/2');
  lacks('…says nothing', out, KEPT);
  // The batch itself went to a page after the save: what the control holds there is that page's own start, not what
  // became of the value. (Seen in a test run: a quantity of 3, "Add to cart", then a goto of the same product page, and
  // the result said the field held 1, not the 3 entered.)
  out = await act([{ do: 'fill', target: 'Quantity', value: '4' }, { do: 'click', target: 'Update' }, { do: 'goto', value: `${base}/cart-ok` }]);
  has('a batch that loads the page again after the save', out, 'PASSED 3/3');
  lacks('…says nothing of the value: the field is the one of a new page', out, KEPT);
  out = await act([{ do: 'fill', target: 'Quantity', value: '5' }, { do: 'click', target: 'Update' }, { do: 'goto', value: `${base}/cart` }, { do: 'back' }]);
  has('…and one that goes away and comes back', out, 'PASSED 4/4');
  lacks('…says nothing either', out, KEPT);
  await s.call('open', { url: `${base}/cart` });
  out = await act([{ do: 'fill', target: 'Quantity', value: '4' }]);
  lacks('a value with no step after it: nothing has happened to it yet', out, KEPT);
  out = await act([{ do: 'fill', target: 'Quantity', value: '4' }, { do: 'expect_value', target: 'Quantity', value: '4' }]);
  lacks('…nor with only a check after it', out, KEPT);
  out = await act([{ do: 'fill', target: 'Quantity', value: '4' }, { do: 'click', target: 'No such button', timeout: 300 }]);
  has('…and with a step after it that failed, the failure is what is said', out, 'FAILED at step 2/2', '✗ click "No such button"');
  lacks('…and nothing about the value', out, KEPT, 'Cannot read');
  await s.call('open', { url: `${base}/cart-fmt` });
  out = await act([{ do: 'fill', target: 'Amount', value: '4' }, { do: 'fill', target: 'Phone', value: '5555550123' }, { do: 'fill', target: 'Name', value: ' ann lee' }, { do: 'fill', target: 'Date', value: '2026-12-06' }, { do: 'click', target: 'Save' }]);
  has('values the page writes differently: 4.00, a formatted phone number, capitals, a date in another order', out, 'PASSED 5/5');
  lacks('…say nothing', out, KEPT);
  await s.call('open', { url: `${base}/profile-bad` });
  out = await act([{ do: 'fill', target: 'Birthday', value: '2026-12-06' }, { do: 'fill', target: 'Price limit', value: '$10' }, { do: 'fill', target: 'First name', value: 'Joanna' },
    { do: 'fill', target: 'Email', value: 'ann@example.com' }, { do: 'select', target: 'Size', value: 'XL' }, { do: 'fill', target: 'Call time', value: '10:05' }, { do: 'click', target: 'Save' }]);
  has('another day with the same numbers, another currency, a cut name, a lost letter, the next size, a swapped time: each is said', out, 'PASSED 7/7',
    '↳ holds "2026-06-12" after click "Save", not the "2026-12-06" entered', '↳ holds "€10" after click "Save", not the "$10" entered',
    '↳ holds "Jo" after click "Save", not the "Joanna" entered', '↳ holds "ann@example.co" after click "Save", not the "ann@example.com" entered',
    '↳ shows "XXL" after click "Save", not the "XL" chosen', '↳ holds "05:10" after click "Save", not the "10:05" entered');
  await s.call('open', { url: `${base}/profile-bg` });
  out = await act([{ do: 'fill', target: 'Рождена дата', value: '2026-12-06' }, { do: 'fill', target: 'Телефон', value: '+359 88 123 4567' }, { do: 'fill', target: 'Сума', value: '12.50' }, { do: 'click', target: 'Запази' }]);
  has('values a page in another language writes its own way: the month as a word of that language, a national phone number, a decimal comma', out, 'PASSED 4/4');
  lacks('…say nothing', out, KEPT);
  await s.call('open', { url: `${base}/date-swap` });
  out = await act([{ do: 'fill', target: 'Delivery date', value: '06/12/2026' }, { do: 'click', target: 'Save' }]);
  has('a date written back the same way with its day and month swapped', out, 'PASSED 2/2', '↳ holds "12/06/2026" after click "Save", not the "06/12/2026" entered');
  await s.call('open', { url: `${base}/date-de` });
  out = await act([{ do: 'fill', target: 'Lieferdatum', value: '06/12/2026' }, { do: 'fill', target: 'Rechnungsdatum', value: '06/12/2026' }, { do: 'click', target: 'Speichern' }]);
  has('a page in German that reads a date month first', out, 'PASSED 3/3', '↳ holds "2026-06-12" after click "Speichern", not the "06/12/2026" entered');
  lacks('…and not the one it reads day first, as German writes it', out, '"2026-12-06"');
  await s.call('open', { url: `${base}/comment` });
  out = await act([{ do: 'fill', target: 'Comment', value: 'A test comment' }, { do: 'fill', target: 'Name', value: 'Ann' }, { do: 'click', target: 'Post' }]);
  has('a form that is emptied after its submit', out, 'PASSED 3/3');
  lacks('…says nothing', out, KEPT);
  // the box and the list of that form go back with it: the emptied text shows that the form was reset
  out = await act([{ do: 'fill', target: 'Comment', value: 'Another comment' }, { do: 'check', target: 'Notify me' }, { do: 'select', target: 'Topic', value: 'Defect' }, { do: 'click', target: 'Post' }]);
  has('…with a box and a list in it', out, 'PASSED 4/4');
  lacks('…says nothing for them either', out, KEPT);
  await s.call('open', { url: `${base}/city` });
  out = await act([{ do: 'fill', target: 'City', value: 'New Y' }, { do: 'click', target: 'New York' }]);
  has('a suggestion the next step chose', out, 'PASSED 2/2');
  lacks('…says nothing: the field holds what was typed, and more', out, KEPT);
  await s.call('open', { url: `${base}/step1` });
  out = await act([{ do: 'fill', target: 'Email', value: 'qa.one@example.com' }, { do: 'click', target: 'Next' }]);
  has('a page that went on to another one', out, 'PASSED 2/2', '/step2');
  lacks('…says nothing, although a field of that name there holds another value', out, KEPT);
  await s.call('open', { url: `${base}/secret` });
  out = await act([{ do: 'fill', target: 'Password', value: 'first-value-1' }, { do: 'fill', target: 'Token', value: 'first-value-2' }, { do: 'click', target: 'Save' }]);
  has('a password and a token', out, 'PASSED 3/3');
  lacks('…are never read back', out, KEPT, 'other-value', 'first-value-1');

  // a list
  await s.call('open', { url: `${base}/currency` });
  out = await act([{ do: 'select', target: 'Currency', value: 'EUR' }, { do: 'click', target: 'Apply' }]);
  has('a list: the option chosen is another one after the save', out, 'PASSED 2/2', '\n  ↳ shows "USD" after click "Apply", not the "EUR" chosen\n');
  await s.call('open', { url: `${base}/currency-ok` });
  out = await act([{ do: 'select', target: 'Currency', value: 'EUR' }, { do: 'click', target: 'Apply' }]);
  lacks('…and a list that keeps its option says nothing', out, KEPT);

  // boxes
  await s.call('open', { url: `${base}/boxes` });
  out = await act([{ do: 'check', target: 'Newsletter' }, { do: 'uncheck', target: 'Terms' }, { do: 'check', target: 'Gift wrap' }, { do: 'click', target: 'Save' }]);
  has('a box that was ticked is empty again', out, 'PASSED 4/4', /✓ check "Newsletter"[^\n]*\n(?: {2}↳[^\n]*\n)*? {2}↳ unchecked again after click "Save"\n/);
  has('…a box that was cleared is ticked again', out, /✓ uncheck "Terms"[^\n]*\n(?: {2}↳[^\n]*\n)*? {2}↳ checked again after click "Save"\n/);
  check('…and the box that stayed as set says nothing', out.split('again after').length === 3, out);
}

// ---------------------------------------------------------------- 2. a filled form that was not sent, and nothing says why
{
  const fillIn = [{ do: 'fill', target: 'Comment', value: 'second' }, { do: 'fill', target: 'Name', value: 'Ann Lee' }, { do: 'fill', target: 'Email', value: 'ann.lee@example.com' }];
  const post = { do: 'click', target: 'Post Comment' };
  const NOT_SENT = 'the form was not sent and nothing says why';
  const submit = async (path, steps = [...fillIn, post]) => { await s.call('open', { url: `${base}${path}` }); return act(steps); };

  // How to make those checks at no call of their own: said with the first such idea of a session. (In test runs agents
  // read the ideas at a checkout and sent good values only: a wrong value in a send of its own costs a call.)
  const first = (await s.call('open', { url: `${base}/reply` })).split('\n').find((l) => l.startsWith('↳ page: ')) ?? '';
  has('the first page line of a session that names an idea from what a field is for says how to use it', first, '"Email" ← "user@" (not an e-mail address)', ` — ${FIRST_SEND}`);
  let out = await submit('/reply');
  has('a submission the page cancels: said under the click', out, 'PASSED 4/4', /✓ click "Post Comment"[^\n]*\n {2}↳ the form was not sent and nothing says why: no request, the text of the page is unchanged, no field is marked invalid; its 3 filled fields are as they were\n/);
  has('…and raised as a lead', out, /F-\d+ MEDIUM DEAD-SUBMIT /, 'click "Post Comment"');
  lacks('…not as a click without effect as well', out, 'DEAD-CLICK', 'no effect within');
  out = await submit('/reply-click');
  has('…the same when the page cancels the click itself', out, NOT_SENT, 'DEAD-SUBMIT');
  out = await submit('/reply-style');
  has('fields that only change their look: said as that, a highlight without words', out, NOT_SENT, '2 elements of the form changed style only', 'DEAD-SUBMIT');
  // filled in one call, sent in the next: the form is judged as it is when it is sent
  await s.call('open', { url: `${base}/reply` });
  await act(fillIn);
  out = await act([post]);
  has('a form filled in an earlier call', out, NOT_SENT, 'DEAD-SUBMIT');

  // the opposites
  for (const [path, what, shown] of [
    ['/reply-ok', 'a submission that is sent and confirmed', 'POST /api/qty 200'],
    ['/reply-msg', 'a submission the page refuses with a message', undefined],
    ['/reply-late', 'a submission sent a moment later', undefined],
    ['/reply-filter', 'a form that filters a list on the page: rows go, no new text', undefined],
    ['/reply-hide', 'a form the page takes away', undefined],
  ]) {
    out = await submit(path);
    has(what, out, 'PASSED 4/4', ...(shown ? [shown] : []));
    lacks('…is not called unsent', out, NOT_SENT, 'DEAD-SUBMIT');
  }
  out = await submit('/reply-native', [fillIn[0], fillIn[1], post]);
  has('a form the browser refuses: said as that', out, 'nothing sent: the browser blocked the form');
  lacks('…and not as a form nothing speaks about', out, NOT_SENT, 'DEAD-SUBMIT');
  out = await submit('/reply-native');
  has('a form sent the plain way: the page goes on', out, 'PASSED 4/4', '/reply-sent');
  lacks('…and is not called unsent', out, NOT_SENT, 'DEAD-SUBMIT');
  out = await submit('/reply', [post]);
  lacks('an empty form the page ignores is not a filled form that was not sent', out, NOT_SENT, 'DEAD-SUBMIT');
}

// ---------------------------------------------------------------- 3. test ideas from what a field is for, in the result itself
{
  let out = await s.call('open', { url: `${base}/details` });
  const line = /\n↳ page: [^\n]*/.exec(out)?.[0] ?? '';
  has('a page with a form names its best ideas in the page line: a phone number of letters first', line, '1 form, 8 fields', 'test ideas in evidence view "forms", e.g. "Phone" ← "abc" (not a phone number)');
  has('…a postal code and an address written as plain text fields', line, '"Postal code" ← "abc" (not a postal code)', '"Your e-mail" ← "user@" (not an e-mail address)');
  check('…three at most', line.split(' ← ').length === 4, line);
  // …in a few words from then on, each time such ideas are named: in a test run the advice came once, on a product page,
  // and the checkout nine calls later got good values only
  has('…with where they go, in a few words', line, /\(not an e-mail address\) — put them into the form's first send$/);
  lacks('…and not the whole advice again: that was said with the first such idea of the session', line, FIRST_SEND);
  lacks('…never a value for a password', line, 'Password');
  out = await s.call('evidence', { view: 'forms' });
  has('the forms view holds them all: a number field with no lower limit, a code that does not exist', out, 'Quantity (', 'no lower limit is declared: zero, a negative number → "0", "-1"', 'Coupon code', '"FAKE123"');
  lacks('a field that only sounds like one (a photo title) gets no such idea', out, /Photo title[^\n]*not a phone/);
  lacks('a phone field that declares its own pattern is tested by that pattern, not by a guess', out, /Mobile[^\n]*not a phone number/);
  has('…its pattern is the idea', out, /Mobile[^\n]*pattern \[0-9\]\{10\}/);
  // said once: the same page opened again names the ideas not yet named, then none
  out = await s.call('open', { url: `${base}/details` });
  const again = /\n↳ page: [^\n]*/.exec(out)?.[0] ?? '';
  lacks('opened again, the ideas already named are not repeated', again, '"Phone" ← "abc"', '"Postal code" ← "abc"');
  has('…the next ones are', again, '"Quantity" ← "0", "-1"');
  await s.call('open', { url: `${base}/details` });
  out = await s.call('open', { url: `${base}/details` });
  const last = /\n↳ page: [^\n]*/.exec(out)?.[0] ?? '';
  has('…and once all are named, only their number is left', last, 'test ideas in evidence view "forms"');
  lacks('…with no example', last, 'e.g.');
  out = await s.call('open', { url: `${base}/find` });
  has('a search field: a term nothing matches', out, '"Search" ← "zzqqx" (a term nothing matches)');
  out = await s.call('open', { url: `${base}/details-bg` });
  has('a field whose name is in another language says what it is for by its autofill token or keyboard', out,
    /textbox "Телефон" autocomplete:tel\b/, /textbox "Пощенски код" autocomplete:postal-code\b/, /textbox "Имейл" inputmode:email\b/);
  lacks('…and only that: a city is no phone, e-mail or postal code', out, /textbox "Град" (autocomplete|inputmode):/);
  out = await s.call('evidence', { view: 'forms' });
  has('…so it gets the same ideas as an English one', out, /Телефон[^\n]*not a phone number/, /Пощенски код[^\n]*not a postal code/, /Имейл[^\n]*not an e-mail address/);
  await s.call('open', { url: `${base}/details-words` });
  out = await s.call('evidence', { view: 'forms' });
  has('a field that says what it is for in the words of another language only', out, /Telefonnummer[^\n]*not a phone number/, /Teléfono móvil[^\n]*not a phone number/,
    /Courriel[^\n]*not an e-mail address/, /Пощенски код[^\n]*not a postal code/, /CAP[^\n]*not a postal code/);
  lacks('…not a name that only starts like one', out, /Captcha[^\n]*not a/, /Capital city[^\n]*not a/, /Telephoto lens[^\n]*not a/);
  out = await s.call('open', { url: `${base}/need` });
  has('a limit the page declares is an example: the values at it and just below', out, '2 fields (2 required)', 'e.g. "Age" ← "17", "18" (min 18)');
  lacks('…a required field left empty is not: the line already counts the required fields', out, '(required)');
  // an idea is named once whatever number it holds: the quantity field of every product page costs its words once,
  // also when it has no name (it is then listed by its ref, which is another one on every page)
  out = await s.call('open', { url: `${base}/stock-a` });
  has('a field with two limits, and one without a name', out, '"Pieces" ← "0", "1" (min 1)', '(max 15)', '← "1", "2" (min 2)');
  out = await s.call('open', { url: `${base}/stock-b` });
  lacks('the same field on the next page, with another limit: its ideas are not named again', out, '"Pieces" ← ', '(max 12)');
  lacks('…nor the idea of the field without a name that was named, although its ref and its limit are other ones', out, '(min 3)');
  has('…its idea that was not named yet is', out, '← "7", "8" (max 7)');
  check('…and only that one', (/\n↳ page: [^\n]*/.exec(out)?.[0] ?? '').split(' ← ').length === 2, out);
  out = await s.call('open', { url: `${base}/stock-a` });
  lacks('…and then none', /\n↳ page: [^\n]*/.exec(out)?.[0] ?? '', 'e.g.');
}

// ---------------------------------------------------------------- 4. a lead is worded for what failed: a page, or a call
{
  await s.call('open', { url: `${base}/links` });
  let out = await act([{ do: 'click', target: 'Maker' }]);
  has('a link to a page that does not exist: the lead speaks of a page and of the link', out, 'NET-4XX GET /missing/maker/ returned 404', 'the site has no page at /missing/maker/', 'a link or button of the site led there, that link is the defect');
  lacks('…not of an endpoint and its inputs', out, 'what the endpoint accepts');
  await s.call('open', { url: `${base}/links` });
  out = await act([{ do: 'click', target: 'Load' }]);
  has('a call the server refuses: the lead speaks of the call', out, 'NET-4XX POST /api/none returned 404', 'what the endpoint accepts');
  lacks('…not of a page', out, 'has no page at');
}

// ---------------------------------------------------------------- 5. a form that is sent: what its fields still wait for
{
  const NOT_TRIED = 'not tried in this form yet';
  const go = { do: 'click', target: 'Place order' };
  let out = await s.call('open', { url: `${base}/order` });
  has('the page line names three ideas of the form', out, '"Daytime phone" ← "abc"', '"Postcode" ← "abc"', '"Promo code" ← "FAKE123"');
  lacks('…and not the fourth', /\n↳ page: [^\n]*/.exec(out)?.[0] ?? '', 'Billing e-mail');
  out = await act([{ do: 'fill', target: 'Name', value: 'Ann Lee' }, { do: 'fill', target: 'Daytime phone', value: '5555550123' }, { do: 'fill', target: 'Postcode', value: '10001' }, go]);
  has('a form sent with good values: under the click, with what it sent, the idea of its fields that no line has named yet', out, 'PASSED 4/4',
    /✓ click "Place order"[^\n]*\n {2}↳ POST \/api\/qty 200[^\n·]* · not tried in this form yet: "Billing e-mail" ← "user@" \(not an e-mail address\)\n/);
  lacks('…not the ones the page line named: an idea is named once in a session', out, '"Daytime phone" ← ', '"Postcode" ← ', '"Promo code" ← ');
  lacks('…and nothing is called wrong: the values were good', out, 'sent with');
  out = await act([go]);
  has('sent again', out, 'PASSED 1/1', 'POST /api/qty 200');
  lacks('…nothing more is asked', out, NOT_TRIED);

  // a value that is none of its kind is said, once
  await s.call('open', { url: `${base}/order-tried` });
  out = await act([{ do: 'fill', target: 'Mobile phone', value: 'not-a-number' }, { do: 'fill', target: 'ZIP', value: '10001' }, { do: 'fill', target: 'Voucher', value: 'SAVE10' }, go]);
  has('a form sent with letters for a phone number: said as that, with what to look at', out, 'PASSED 4/4',
    /↳ POST \/api\/qty 200[^\n·]* · sent with "Mobile phone" = "not-a-number" \(not a phone number\): see whether the answer refuses it; if it is taken, read it back after a reload\n/);
  out = await act([go]);
  lacks('…once', out, 'sent with');

  // sent the plain way: the page goes on, and the line is under the click that left it
  await s.call('open', { url: `${base}/order-plain` });
  out = await act([{ do: 'fill', target: 'Telephone', value: 'call me' }, { do: 'fill', target: 'Post code', value: 'xyz' }, go]);
  has('a form sent the plain way, to another page, with two such values', out, 'PASSED 3/3',
    /↳ → \/order-done[^\n·]* · sent with "Telephone" = "call me" \(not a phone number\), "Post code" = "xyz" \(not a postal code\): see whether the answer refuses them; if they are taken, read them back after a reload\n/);

  // the opposites: nothing is said of a form that was refused, of fields that are no form, of a secret
  for (const [path, what, field, shown] of [
    ['/order-refuse', 'a form the page refuses with a message, sending nothing', 'Contact phone', 'PASSED 2/2'],
    ['/order-fail', 'a form whose call the server refuses', 'Work phone', 'POST /api/none 404'],
    ['/order-error', 'a form that is sent and answered with an error', 'Home phone', 'POST /api/qty 200'],
    ['/order-loose', 'fields and a button that are no form', 'Phone number', 'POST /api/qty 200'],
  ]) {
    await s.call('open', { url: `${base}${path}` });
    out = await act([{ do: 'fill', target: field, value: 'no-digits' }, go]);
    has(what, out, shown);
    lacks('…says nothing of what it held', out, NOT_TRIED, 'sent with', 'it held');
  }
  await s.call('open', { url: `${base}/order-secret` });
  out = await act([{ do: 'fill', target: 'Login', value: 'ann' }, { do: 'fill', target: 'Password', value: 'first-value-1' }, go]);
  has('a form with a password', out, 'PASSED 3/3', 'POST /api/qty 200');
  lacks('…names no idea and no value', out, NOT_TRIED, 'sent with', 'first-value-1');
  // only what the agent typed itself is ever echoed: not the value of a placeholder, not what the page put into a field
  await s.call('open', { url: `${base}/order-var` });
  out = await act([{ do: 'fill', target: 'Day phone', value: '{{phoneword}}' }, go]);
  has('a form sent with the value of a placeholder', out, 'PASSED 2/2', 'POST /api/qty 200');
  lacks('…does not echo it', out, 'letters-only', 'sent with');
  await s.call('open', { url: `${base}/order-held` });
  out = await act([{ do: 'fill', target: 'Name', value: 'Ann Lee' }, go]);
  has('a form sent with a value the page itself had put into a field', out, 'PASSED 2/2', 'POST /api/qty 200');
  lacks('…does not echo that either', out, 'call-me', 'sent with');

  // A form that gave no answer at all while it held a value that is none of its kind: the silence proves nothing about
  // that value. Seen with agents: an address without its "@" part went into a form that never sends, and the form's
  // silence was reported as "the bad address is refused".
  const HELD = 'send it with good values as well, to tell a refusal from a form that never sends';
  await s.call('open', { url: `${base}/order-dead` });
  out = await act([{ do: 'fill', target: 'Office phone', value: 'letters' }, { do: 'fill', target: 'Area postcode', value: 'xyz' }, go]);
  has('a form that gave no answer while it held letters for a phone number and a postal code: said with the lead', out, 'the form was not sent and nothing says why',
    ` · it held "Office phone" = "letters" (not a phone number), "Area postcode" = "xyz" (not a postal code): ${HELD}\n`);
  out = await act([{ do: 'fill', target: 'Office phone', value: '5555550123' }, { do: 'fill', target: 'Area postcode', value: '10001' }, go]);
  has('the same form with good values: still unsent', out, 'the form was not sent and nothing says why');
  lacks('…and nothing is said of its values', out, 'it held');
  await s.call('open', { url: `${base}/reply` });
  out = await act([{ do: 'fill', target: 'Comment', value: 'third' }, { do: 'fill', target: 'Name', value: 'Ann Lee' }, { do: 'fill', target: 'Email', value: 'user@' }, { do: 'click', target: 'Post Comment' }]);
  has('…the same for an address without its "@" part', out, 'the form was not sent and nothing says why', `it held "Email" = "user@" (not an e-mail address): ${HELD}`);
  out = await act([{ do: 'click', target: 'Post Comment' }]);
  lacks('…said once', out, 'it held');

  // 5b. A form that no listing has shown. Agents open a page, fill its form and send it in one call: its fields then
  // had no ref, and nothing was said of what it held (seen in a test run: a comment form reached by goto in the batch
  // that sent it).
  out = await act([{ do: 'goto', value: `${base}/order-b1` }, { do: 'fill', target: 'Line phone', value: 'no-digits' }, go]);
  has('a page reached, filled and sent in one batch: the form is read all the same', out, 'PASSED 3/3',
    /↳ POST \/api\/qty 200[^\n·]* · sent with "Line phone" = "no-digits" \(not a phone number\): see whether the answer refuses it; if it is taken, read it back after a reload\n/);
  out = await act([{ do: 'goto', value: `${base}/order-b2` }, { do: 'fill', target: 'Desk phone', value: 'letters' }, go]);
  has('…and a form that gives no answer', out, 'the form was not sent and nothing says why', `it held "Desk phone" = "letters" (not a phone number): ${HELD}`);
  await s.call('open', { url: `${base}/order-late` });
  out = await act([{ do: 'click', target: 'Start order' }, { do: 'fill', target: 'Shop phone', value: 'ring me' }, go]);
  has('a form that a click of the same batch put into the page', out, 'PASSED 3/3', 'sent with "Shop phone" = "ring me" (not a phone number): see whether the answer refuses it');
  out = await act([{ do: 'goto', value: `${base}/order-b4` }, { do: 'fill', target: 'Reception phone', value: '5555550123' }, { do: 'fill', target: 'Reception e-mail', value: 'ann@example.test' }, go], { snapshot: 'diff' });
  has('such a form sent with good values', out, 'PASSED 4/4', 'POST /api/qty 200');
  lacks('…nothing is called wrong', out, 'sent with');
  check('…and an idea of its fields is named once in the result: under the click or in the page line, not in both', out.split('"Reception phone" ← ').length === 2, out);
  out = await act([{ do: 'goto', value: `${base}/order-b3` }, { do: 'fill', target: 'Login name', value: 'ann' }, { do: 'fill', target: 'Password', value: 'first-value-2' }, go]);
  has('such a form with a password', out, 'PASSED 4/4', 'POST /api/qty 200');
  lacks('…names no value', out, 'sent with', 'first-value-2');

  // 5c. A refusal that is about one field says nothing of the others. With two wrong values in one send the form objects
  // to one; the other is still in when the form goes out, and that send is the check. (Agents test a checkout with good
  // values only: a second send for each wrong value is a call each. One send with all of them costs none.)
  const NOT_NAMED = 'the refusal does not name';
  await s.call('open', { url: `${base}/order-part` });
  out = await act([{ do: 'fill', target: 'Courier phone', value: 'abc' }, { do: 'fill', target: 'Courier postcode', value: 'abc' }, { do: 'fill', target: 'Courier e-mail', value: 'user@' }, go]);
  has('a refusal that names the address, and neither the phone number nor the postal code', out, 'PASSED 4/4',
    /[↳·] the refusal does not name "Courier phone" = "abc" \(not a phone number\), "Courier postcode" = "abc" \(not a postal code\): leave them in when you correct the rest, to see whether the form takes them\n/);
  lacks('…the field it names is not among them', out, '"Courier e-mail" = ');
  out = await act([go]);
  lacks('…said once', out, NOT_NAMED);
  out = await act([{ do: 'fill', target: 'Courier e-mail', value: 'ann@example.test' }, go]);
  has('…and with the rest corrected the form goes out with them', out, 'sent with "Courier phone" = "abc" (not a phone number), "Courier postcode" = "abc" (not a postal code): see whether the answer refuses them');
  for (const [path, who, how] of [['/order-mark', 'Porter', 'marks one field without a word'], ['/order-class', 'Driver', 'marks one field by its look only']]) {
    await s.call('open', { url: `${base}${path}` });
    out = await act([{ do: 'fill', target: `${who} phone`, value: 'abc' }, { do: 'fill', target: `${who} postcode`, value: 'abc' }, go]);
    has(`a refusal that ${how}: the other field is the one passed over`, out, `${NOT_NAMED} "${who} postcode" = "abc" (not a postal code): leave it in when you correct the rest, to see whether the form takes it`);
    lacks('…not the marked one, and the form is not called silent', out, `"${who} phone" = `, 'it held');
  }
  await s.call('open', { url: `${base}/order-need` });
  out = await act([{ do: 'fill', target: 'Cell phone', value: 'no-digits' }, go]);
  has('a form the browser refuses for another field', out, 'nothing sent: the browser blocked the form', `${NOT_NAMED} "Cell phone" = "no-digits" (not a phone number): leave it in when you correct the rest, to see whether the form takes it`);
  // the opposites: a refusal that is about no field at all, and a value the agent did not write
  await s.call('open', { url: `${base}/order-vague` });
  out = await act([{ do: 'fill', target: 'Depot phone', value: 'abc' }, { do: 'fill', target: 'Depot postcode', value: 'abc' }, go]);
  has('a refusal that names no field', out, 'PASSED 3/3');
  lacks('…says nothing of what it passed over: it may be about any of them', out, NOT_NAMED, 'it held', 'sent with');
  await s.call('open', { url: `${base}/order-part-var` });
  out = await act([{ do: 'fill', target: 'Agent phone', value: '{{phoneword}}' }, { do: 'fill', target: 'Agent e-mail', value: 'user@' }, go]);
  has('a refusal that passes over the value of a placeholder', out, 'PASSED 3/3');
  lacks('…does not echo it', out, 'letters-only', NOT_NAMED);
  // in a language without a word list: a message beside one field names that field, by where it stands
  await s.call('open', { url: `${base}/order-beside` });
  out = await act([{ do: 'fill', target: 'Телефон', value: 'abc' }, { do: 'fill', target: 'Пощенски код', value: 'abc' }, { do: 'fill', target: 'Имейл', value: 'user@' }, go]);
  has('a refusal in another language beside the address field: the other two are the ones passed over', out, 'PASSED 4/4',
    `${NOT_NAMED} "Телефон" = "abc" (not a phone number), "Пощенски код" = "abc" (not a postal code): leave them in`);
  lacks('…not the field it stands beside', out, '"Имейл" = ');
}

// ---------------------------------------------------------------- 6. the plan from the user's request, and what is still open
{
  // until here no plan was given: the last result speaks of none
  await s.call('open', { url: `${base}/cart-ok` });
  let out = await act([{ do: 'fill', target: 'Quantity', value: '2' }, { do: 'click', target: 'Update' }, { do: 'expect_value', target: 'Quantity', value: '2' }]);
  lacks('no plan was given: nothing is said about coverage', out, 'plan');
  out = await s.call('open', { url: `${base}/cart-ok`, plan: ['the quantity can be changed', 'the total follows the quantity', 'a search with no result says so', 'the currency can be changed', 'the cart can be emptied'] });
  has('a plan given with open is noted, with how a batch names its item', out, '\nplan: 5 items · pass plan_item (1–5) with each open or act that tests one\n');
  const update = [{ do: 'fill', target: 'Quantity', value: '3' }, { do: 'click', target: 'Update' }];
  out = await act([...update, { do: 'expect_value', target: 'Quantity', value: '3' }], { plan_item: 1 });
  has('a batch that names an item: what is not yet run, by number, as the last line', out, 'PASSED 3/3', /\nplan: not yet 2–5$/);
  out = await act([{ do: 'expect_value', target: 'Quantity', value: '3' }], { plan_item: 1 });
  lacks('the same item again changes nothing, so nothing is said', out, 'plan:');
  out = await act([{ do: 'expect_text', value: 'Total: 999.00', timeout: 300 }], { plan_item: 3, keep_going: true });
  has('an item out of order, with a check that failed: it was run, and the item passed over is still named', out, 'FAILED', /\nplan: not yet 2, 4, 5$/);
  out = await act([{ do: 'click', target: 'Update' }], { plan_item: 2 });
  has('a batch without a check counts as well; the last two items are named in words', out, /\nplan: not yet 4 "the currency can be changed", 5 "the cart can be emptied"$/);
  out = await act([{ do: 'click', target: 'Update' }]);
  has('a batch that names no item while some are open: said', out, /\nplan: no plan_item on this batch · not yet 4 "the currency can be changed", 5 "the cart can be emptied"$/);
  out = await act([{ do: 'click', target: 'Update' }]);
  lacks('…once', out, 'plan:');
  out = await act([{ do: 'click', target: 'Update' }], { plan_item: 9 });
  has('an item the plan does not have', out, '\nplan: no item 9, the plan has 5');
  out = await act([{ do: 'click', target: 'Update' }], { plan_item: 0 });
  has('…nor an item 0: the batch still runs, and the line says so', out, 'PASSED 1/1', '\nplan: no item 0, the plan has 5');
  out = await act([{ do: 'click', target: 'No such button', timeout: 300 }], { plan_item: 4 });
  has('a batch whose action failed', out, 'FAILED at step 1/1');
  lacks('…has not run its item', out, 'plan:');
  // another page of the same session: the plan stays
  await s.call('open', { url: `${base}/currency-ok` });
  out = await act([{ do: 'select', target: 'Currency', value: 'EUR' }, { do: 'click', target: 'Apply' }, { do: 'expect_text', value: 'Applied' }], { plan_item: 4 });
  has('an item on another page: one is left', out, /\nplan: not yet 5 "the cart can be emptied"$/);
  out = await act([{ do: 'click', target: 'Apply' }], { plan_item: 5 });
  // run is not verified: items 2 and 5 were only clicked, and item 3's failed check is a verdict like a passed one
  has('the last item: the plan is run, and the items no check was made for are named by number', out, /\nplan: all 5 items run, 2 of them without a check \(2, 5\)$/);
  out = await act([{ do: 'click', target: 'Apply' }]);
  lacks('a batch without an item, with nothing open: nothing is said', out, 'plan:');
  // a session that was given no plan
  out = await s.call('open', { url: `${base}/cart-ok`, lane: 'other', plan: [] });
  has('an empty plan is no plan: the page opens', out, 'Quantity');
  lacks('…and nothing is noted', out, 'plan:');
  out = await act([{ do: 'click', target: 'Update' }], { plan_item: 1, lane: 'other' });
  has('an item named in a session that has no plan', out, '\nplan: plan_item 1 was given, but this session has no plan (open {plan})');
  out = await s.call('open', { url: `${base}/cart-ok`, lane: 'other', plan_item: 1 });
  has('…and the same for an open', out, '\nplan: plan_item 1 was given, but this session has no plan (open {plan})');
  await s.call('close', { lane: 'other' });
  // a check that the open itself makes (the page loads, the cookie banner is refused) is an item like any other:
  // on real sites a plan stayed at "not yet 1, 5, 9" to the end, because only act could name its item
  out = await s.call('open', { url: `${base}/cart-ok`, lane: 'third', plan: ['the page loads', 'the other page loads', 'the quantity can be changed'], plan_item: 1 });
  has('an open that gives the plan and tests its first item: both are said', out, '\nplan: 3 items · pass plan_item (1–3) with each open or act that tests one\n', '\nplan: not yet 2 "the other page loads", 3 "the quantity can be changed"\n');
  out = await s.call('open', { url: `${base}/order`, lane: 'third' });
  lacks('an open that names no item says nothing of the plan', out, 'plan:');
  out = await s.call('open', { url: `${base}/order`, lane: 'third', plan_item: 2 });
  has('an open that names its item: one is left', out, '\nplan: not yet 3 "the quantity can be changed"\n');
  // (the last call of its lane: a failed open leaves the tab on the browser's own error page)
  out = await s.call('open', { url: 'http://127.0.0.1:1/', lane: 'third', plan_item: 3 });
  lacks('an open that failed has not run its item', out, 'plan:');
  await s.call('close', { lane: 'third' });
}

// ---------------------------------------------------------------- 7. a failed check of a value says what the page holds in that form
// An expected amount that is not on the page: the answer was the first 300 characters of the page (its menu), and the
// next call was made to read the totals. The values of the same form are what was asked about: "$138.00" is an
// amount in dollars, and the page's amounts in dollars are named, each with its label.
{
  await s.call('open', { url: `${base}/totals` });
  const miss = (value) => ({ do: 'expect_text', value, timeout: 300 });
  let out = await act([miss('$145.99'), miss('11/06/2026'), miss('50%'), miss('1.300,00 €'), { do: 'expect_text', value: '$92.00' }], { keep_going: true });
  has('an amount that is not there: the amounts of the page, each with the label that stands before it', out, 'FAILED 4 of 5 checks',
    'text "$145.99" not found. Nearest on the page: "Cart Subtotal $92.00" | "Shipping $7.99" | "Grand Total $199.99"\n');
  has('…a date: the date the page has', out, 'text "11/06/2026" not found. Nearest on the page: "Delivery on 12/06/2026"\n');
  has('…a share', out, 'text "50%" not found. Nearest on the page: "In stock: 45%"\n');
  has('…an amount written with other separators', out, 'text "1.300,00 €" not found. Nearest on the page: "You save 1,250.50 €"\n');
  lacks('…and the start of the page is not given beside them', out, 'Visible text starts');
  has('a check that passes says nothing more', out, '✓ expect_text "$92.00"');
  // the opposites: a bare number has no form of its own, and a form the page does not have at all
  out = await act([miss('77'), miss('£5.00'), miss('/\\$\\d{4}/')], { keep_going: true });
  has('a bare number is not looked for among all the numbers of a page: the start of the page, as before', out, 'text "77" not found. Visible text starts: "');
  has('…a currency the page does not use', out, 'text "£5.00" not found. Visible text starts: "');
  has('…and a pattern, which is its own form', out, /\{4\}\/" not found\. Visible text starts: "/);
  lacks('…name no line', out, 'Nearest on the page');
}

await s.close();
app.close();
process.exit(done() ? 1 : 0);
