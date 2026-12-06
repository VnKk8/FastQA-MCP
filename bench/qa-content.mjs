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
  '/find': () => html('Find', `<form role="search"><label>Search <input id="s" type="search"></label> <button>Go</button></form>`),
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
const s = await connect({ prefix: 'fq-content-' });
const act = (steps, o = {}) => s.call('act', { steps, snapshot: 'none', ...o });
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
  out = await s.call('open', { url: `${base}/need` });
  has('a limit the page declares is an example: the values at it and just below', out, '2 fields (2 required)', 'e.g. "Age" ← "17", "18" (min 18)');
  lacks('…a required field left empty is not: the line already counts the required fields', out, '(required)');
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

await s.close();
app.close();
process.exit(done() ? 1 : 0);
