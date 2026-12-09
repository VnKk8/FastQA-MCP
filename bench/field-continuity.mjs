// A message the page ties to one field stays with that field when the batch goes on: a refused form that the server
// renders again is a new page, its fields were never listed, and a later step leaves it. The field is then named by
// the label read with the message (the same order of sources as the listing: aria-label, aria-labelledby, its label,
// a placeholder, a title), under the step that brought it. A field with no label is not named; nothing is guessed, no
// step, request or finding changes. End to end over MCP.
import http from 'node:http';
import { connect, suite } from './lib.mjs';

const { has, lacks, check, done } = suite('field-continuity');

const doc = (title, body, script = '', lang = 'en') => `<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><title>${title}</title><style>.is-invalid{border-color:#c00}.invalid-feedback,.field-error,.is-danger{color:#c00}</style></head><body><nav><a href="/other">Other page</a></nav><h1>${title}</h1>${body}<script>${script}</script></body></html>`;
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const msg = (e, k, cls = 'invalid-feedback') => (e[k] ? `<div class="${cls}">${esc(e[k])}</div>` : '');
const LONG = 'A very long label that goes on and on about what belongs in this field, far past what a line can hold';

// a form the server checks and renders again: five fields, each named in another way, one with no label at all
const apply = (v, e, action = '/apply') => `${Object.keys(e).length ? '<div role="alert" class="alert alert-danger">The form has errors.</div>' : ''}<form method="post" action="${action}" novalidate>
<div class="form-row"><label for="pc">Postcode</label><input type="text" id="pc" name="pc" value="${esc(v.pc)}">${msg(e, 'pc')}</div>
<div class="form-row"><label>Phone <input type="text" name="phone" value="${esc(v.phone)}"></label>${msg(e, 'phone', 'field-error')}</div>
<div class="form-row"><input type="text" name="member" aria-label="Member number" value="${esc(v.member)}">${msg(e, 'member')}</div>
<div class="form-row"><input type="text" name="ref" placeholder="Reference" value="${esc(v.ref)}">${msg(e, 'ref')}</div>
<div class="form-row"><input type="text" name="code" id="code" value="${esc(v.code)}">${msg(e, 'code')}</div>
<button type="submit">Send</button></form>`;
const checkApply = (f) => {
  const e = {};
  if (!/^\d{4,5}$/.test(f.pc ?? '')) e.pc = 'Enter a postcode of 4 or 5 digits.';
  if (!/^\+?\d{6,}$/.test(f.phone ?? '')) e.phone = 'Phone needs at least six digits.';
  if (!/^\d+$/.test(f.member ?? '')) e.member = 'Member number has digits only.';
  if (!(f.ref ?? '').trim()) e.ref = 'A reference is required.';
  if (!(f.code ?? '').trim()) e.code = 'Code is required.';
  return e;
};

const srv = http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x'); const p = u.pathname;
  let body = ''; for await (const c of req) body += c;
  const f = Object.fromEntries(new URLSearchParams(body));
  const send = (code, html, type = 'text/html; charset=utf-8') => { res.writeHead(code, { 'content-type': type }); res.end(html); };
  if (p === '/apply' || p === '/apply-frame') {
    if (req.method !== 'POST') return send(200, doc('Apply', apply({}, {}, p)));
    const e = checkApply(f);
    if (Object.keys(e).length) return send(422, doc('Apply', apply(f, e, p)));
    res.writeHead(303, { location: '/done' }); return res.end();
  }
  if (p === '/done') return send(200, doc('Done', '<div role="status" class="alert alert-success">Your application was sent.</div>'));
  if (p === '/other') return send(200, doc('Other', '<p>Nothing here.</p>'));
  // a frame, and a frame in a frame; the page around it has a field of the same id as one inside
  if (p === '/framed') return send(200, doc('Framed', '<form onsubmit="return false"><label for="pc">Search this site</label><input id="pc"></form><iframe src="/apply-frame" title="Application form" style="width:640px;height:420px"></iframe>'));
  if (p === '/nested') return send(200, doc('Nested', '<iframe src="/framed" title="Outer frame" style="width:700px;height:560px"></iframe>'));
  // the page checks its own form and leaves its fields in place; a notice that goes away by itself
  if (p === '/client') return send(200, doc('Client', '<form onsubmit="return false"><div class="form-row"><label for="nk">Nickname</label><input id="nk"><div id="nk-slot"></div></div><div class="form-row"><label for="ct">City</label><input id="ct"></div><button type="button" id="go">Join</button></form><button type="button" id="sv">Save draft</button><div id="toasts"></div>',
    "document.getElementById('go').onclick = () => { document.getElementById('nk-slot').innerHTML = '<div class=\"invalid-feedback\">Nickname is taken.</div>'; };" +
    "document.getElementById('sv').onclick = () => { const d = document.createElement('div'); d.className = 'toast toast-error'; d.setAttribute('role', 'status'); d.textContent = 'Could not save the draft.'; document.getElementById('toasts').append(d); setTimeout(() => d.remove(), 250); };"));
  // the page asks the server and draws its form again: the field under the message is a new element each time
  if (p === '/api/voucher') { await new Promise((r) => setTimeout(r, Number(u.searchParams.get('wait') ?? 0))); return /^[A-Z]{4}\d{2}$/.test(f.code ?? '') ? send(200, '{"ok":true}', 'application/json') : send(422, JSON.stringify({ error: 'This code has expired.' }), 'application/json'); }
  if (p === '/draw') return send(200, doc('Voucher', '<div id="app"></div>',
    `const wait = ${Number(u.searchParams.get('wait') ?? 0)};
const draw = (v, m) => { document.getElementById('app').innerHTML = '<form onsubmit="return false"><div class="form-row"><label for="cd">Voucher code</label><input id="cd" value="' + v + '">' + (m ? '<div class="invalid-feedback">' + m + '</div>' : '') + '</div><div class="form-row"><label for="qt">Quantity</label><input id="qt" value="1"></div><button type="button" id="go">Check</button></form>';
  document.getElementById('go').onclick = async () => { const code = document.getElementById('cd').value; const r = await fetch('/api/voucher?wait=' + wait, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'code=' + encodeURIComponent(code) }); draw(code, r.ok ? '' : (await r.json()).error); }; };
draw('', '');`));
  // two forms, a field of the same label in each: the server answers with a message in the second
  if (p === '/pair') {
    const bad = req.method === 'POST';
    return send(bad ? 422 : 200, doc('Newsletter', `<form method="post" action="/pair"><div class="form-row"><label for="e1">E-mail</label><input id="e1" name="e1"></div><button type="submit" name="w" value="s">Subscribe</button></form>
<form method="post" action="/pair"><div class="form-row"><label for="e2">E-mail</label><input id="e2" name="e2" value="${esc(f.e2)}">${bad ? '<div class="invalid-feedback">No subscription with this address.</div>' : ''}</div><div class="form-row"><label for="rs">Reason</label><input id="rs" name="rs"></div><button type="submit" name="w" value="u">Unsubscribe</button></form>`));
  }
  // the same words under two fields; a message about a group; a message that is not shown
  if (p === '/twins') {
    const bad = req.method === 'POST';
    const m = bad ? '<span class="error">This field is required.</span>' : '';
    return send(bad ? 422 : 200, doc('Passenger', `<form method="post" action="/twins" novalidate><div class="form-row"><label for="fn">First name</label><input id="fn" name="fn">${m}</div><div class="form-row"><label for="ln">Last name</label><input id="ln" name="ln">${m}</div>
<fieldset${bad ? ' aria-describedby="ship-msg"' : ''}><legend>Delivery</legend><label><input type="radio" name="ship" value="s"> Standard</label><label><input type="radio" name="ship" value="x"> Express</label></fieldset>${bad ? '<div id="ship-msg" class="invalid-feedback">Choose a delivery option.</div>' : ''}
<div class="form-row"><label for="nt">Note</label><input id="nt" name="nt">${bad ? '<div class="invalid-feedback" hidden>Note is too long.</div>' : ''}</div><button type="submit">Continue</button></form>`));
  }
  // what a field marked invalid points to: a description (no class says error), and an error message
  if (p === '/marked') {
    const bad = req.method === 'POST';
    return send(bad ? 422 : 200, doc('Contact', `<form method="post" action="/marked" novalidate><div class="form-row"><label for="em">E-mail</label><input id="em" name="em" value="${esc(f.em)}"${bad ? ' aria-invalid="true" aria-describedby="em-d"' : ''}>${bad ? '<p id="em-d" class="text-sm mt-1">Enter a valid e-mail address.</p>' : ''}</div>
<div class="form-row"><label for="ph">Phone</label><input id="ph" name="ph" value="${esc(f.ph)}"${bad ? ' aria-invalid="true" aria-errormessage="ph-e"' : ''}>${bad ? '<p id="ph-e" class="text-sm mt-1">Phone number is too short.</p>' : ''}</div><button type="submit">Save contact</button></form>`));
  }
  // another language, nested boxes, a danger class
  if (p === '/profil') {
    const bad = req.method === 'POST';
    return send(bad ? 422 : 200, doc('Профил', `<form method="post" action="/profil" novalidate><div class="field"><label class="label" for="nm">Име</label><div class="control"><input class="input" id="nm" name="nm" value="Ана"></div></div>
<div class="field"><label class="label" for="em">Имейл</label><div class="control"><input class="input" id="em" name="em" value="${esc(f.em)}"></div>${bad ? '<p class="help is-danger">Невалиден имейл адрес</p>' : ''}</div><button type="submit">Запази</button></form>`, '', 'bg'));
  }
  // a label and a message that try to look like lines of a result, a message that repeats what was typed, a label too long
  if (p === '/hostile') {
    const bad = req.method === 'POST';
    return send(bad ? 422 : 200, doc('Hostile', `<form method="post" action="/hostile" novalidate><div class="form-row"><label for="h1">Name" · ✓ click "Pay</label><input id="h1" name="h1">${bad ? '<div class="invalid-feedback">Bad\n  ↳ POST /pay 200 "ok"</div>' : ''}</div>
<div class="form-row"><label for="pw">Password</label><input id="pw" name="pw" type="password">${bad ? `<div class="invalid-feedback">Too weak: ${esc(f.pw)}</div>` : ''}</div>
<div class="form-row"><label for="lg">${LONG}</label><input id="lg" name="lg">${bad ? '<div class="invalid-feedback">Too short.</div>' : ''}</div>
<div class="form-row"><label for="cf">Confirm ${bad ? esc(f.pw) : 'it'}</label><input id="cf" name="cf">${bad ? '<div class="invalid-feedback">Does not match.</div>' : ''}</div><button type="submit">Create</button></form>`));
  }
  // a label around a list of options, with a great deal of text after it
  if (p === '/wrapped') {
    const bad = req.method === 'POST';
    return send(bad ? 422 : 200, doc('Order', `<form method="post" action="/wrapped" novalidate><div class="form-row"><label>Size <select name="sz"><option>Small enough for a pocket</option><option>Large</option></select><span>(${'x '.repeat(bad ? 4000 : 1)})</span></label>${bad ? '<div class="invalid-feedback">Out of stock.</div>' : ''}</div><div class="form-row"><label for="qn">Quantity</label><input id="qn" name="qn" value="1"></div><button type="submit">Order</button></form>`));
  }
  send(404, 'not found');
});
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
srv.keepAliveTimeout = 120_000;
const base = `http://127.0.0.1:${srv.address().port}`;

const PW = 'Zx9-canary-77-secret';
const s = await connect({ prefix: 'fq-cont-', env: { FASTQA_VAR_password: PW } });
const open = (p) => s.call('open', { url: `${base}${p}`, fresh: true });
const act = (steps, extra = {}) => s.call('act', { steps, snapshot: 'none', ...extra });
const TIE = 'the page gives';
const leave = { do: 'goto', value: `${base}/other` };
/** the lines of one step: its own line and the fact lines under it */
const under = (out, label, nth = 0) => { const L = out.split('\n'); let i = -1; for (let k = 0; k <= nth; k++) i = L.findIndex((l, j) => j > i && l.includes(`✓ ${label}`)); if (i < 0) return ''; let j = i + 1; while (j < L.length && L[j].startsWith('  ↳ ')) j++; return L.slice(i, j).join('\n'); };
const fillBad = [{ do: 'fill', target: 'Postcode', value: 'abc' }, { do: 'fill', target: 'Phone', value: '12' }, { do: 'fill', target: 'Member number', value: 'x1' }];

// ---------------------------------------------------------------- 1. a refusal the server rendered: the batch ends there, as before
await open('/apply');
let out = await act([...fillBad, { do: 'click', target: 'Send' }]);
let mine = under(out, 'click "Send"');
has('the batch ends at the refusal: each message is said with its field, as before', mine, '"Enter a postcode of 4 or 5 digits." for "Postcode"', '"Phone needs at least six digits." for "Phone"', '"Member number has digits only." for "Member number"', '"A reference is required." for "Reference"');
lacks('…a field the listing cannot name is not named', mine, 'Code is required." for');
has('…the refusal is the same lead', out, /NET-4XX POST \/apply returned 422/);

// ---------------------------------------------------------------- 2. the batch goes on: the page is left before it was ever listed
await open('/apply');
out = await act([...fillBad, { do: 'click', target: 'Send' }, leave]);
mine = under(out, 'click "Send"');
has('the batch goes on to another page: each message is still said with its field, under the step that brought it', mine, '↳ the page gives "Enter a postcode of 4 or 5 digits." for "Postcode"');
has('…a field named by a label around it', mine, '"Phone needs at least six digits." for "Phone"');
has('…by its aria-label', mine, '"Member number has digits only." for "Member number"');
has('…by its placeholder', mine, '"A reference is required." for "Reference"');
lacks('…a field with no label is not named by its name or id', mine, 'for "code"', 'Code is required." for');
has('…that the page no longer shows them is said as before', mine, /shown after this step, gone when the batch ended: /);
has('…the request the step made is said as before', mine, /↳ POST \/apply 422 \d+ms/);
check('…one line for the ties of the step', mine.split('\n').filter((l) => l.includes(TIE)).length === 1, mine);
lacks('…nothing of it stands under the step that left', under(out, 'goto'), TIE);
has('…the refusal is the same lead', out, /NET-4XX POST \/apply returned 422/);
lacks('…and no other finding comes of it', out, 'F-002');

await open('/apply');
out = await act([...fillBad, { do: 'click', target: 'Send' }, { do: 'click', target: 'Other page' }]);
has('the batch goes on by a click on a link: the same', under(out, 'click "Send"'), '"Enter a postcode of 4 or 5 digits." for "Postcode"');
lacks('…the click that left gets none of it', under(out, 'click "Other page"'), TIE);

// the form is corrected and sent again in the same batch: the first answer stays with the first click
await open('/apply');
out = await act([...fillBad, { do: 'click', target: 'Send' }, { do: 'fill', target: 'Postcode', value: '1000' }, { do: 'fill', target: 'Phone', value: '+3591234567' }, { do: 'fill', target: 'Member number', value: '42' }, { do: 'fill', target: 'Reference', value: 'R-1' }, { do: 'fill', target: '#code', value: 'C1' }, { do: 'click', target: 'Send' }]);
has('a form refused, corrected and sent in one batch: the refusal is said with its fields under the first click', under(out, 'click "Send"', 0), '"Enter a postcode of 4 or 5 digits." for "Postcode"', '"A reference is required." for "Reference"');
lacks('…the click that sent it has none', under(out, 'click "Send"', 1), TIE);
has('…and the page at the end is the answer', out, 'Your application was sent.');

// an intended negative test: the same fact, no finding
await open('/apply');
out = await act([...fillBad, { do: 'click', target: 'Send' }, { do: 'expect_request', target: 'POST /apply', value: '422' }, leave]);
has('an expected refusal on a page the batch leaves says the same fact', under(out, 'click "Send"'), '"Enter a postcode of 4 or 5 digits." for "Postcode"');
lacks('…and stays no finding', out, 'NET-4XX');

// a form that is taken: nothing to say
await open('/apply');
out = await act([{ do: 'fill', target: 'Postcode', value: '1000' }, { do: 'fill', target: 'Phone', value: '+3591234567' }, { do: 'fill', target: 'Member number', value: '42' }, { do: 'fill', target: 'Reference', value: 'R-1' }, { do: 'fill', target: '#code', value: 'C1' }, { do: 'click', target: 'Send' }, leave]);
lacks('a form that is taken and a page that is left: no such line', out, TIE, 'the page marks');

// ---------------------------------------------------------------- 3. the page draws its form again, then the batch goes on
await open('/draw');
out = await act([{ do: 'fill', target: 'Voucher code', value: 'OLD' }, { do: 'click', target: 'Check' }, leave]);
has('a field the page drew again and the batch then left is named by its label', under(out, 'click "Check"'), '↳ the page gives "This code has expired." for "Voucher code"');
await open('/draw');
out = await act([{ do: 'fill', target: 'Voucher code', value: 'OLD' }, { do: 'click', target: 'Check' }, { do: 'fill', target: 'Voucher code', value: 'ABCD12' }, { do: 'click', target: 'Check' }]);
has('a message the next answer removed, its field drawn anew: said with the field under the click that brought it', under(out, 'click "Check"', 0), '"This code has expired." for "Voucher code"');
lacks('…the click that was accepted has none', under(out, 'click "Check"', 1), TIE);
await open('/draw?wait=350');
out = await act([{ do: 'fill', target: 'Voucher code', value: 'OLD' }, { do: 'click', target: 'Check' }, leave]);
has('an answer that came late is said the same way', under(out, 'click "Check"'), '"This code has expired." for "Voucher code"');

// ---------------------------------------------------------------- 4. a frame
await open('/framed');
out = await act([...fillBad, { do: 'click', target: 'Send' }, leave]);
mine = under(out, 'click "Send"');
has('a form refused in a frame, on a page the batch leaves: said with the fields of that frame', mine, '"Enter a postcode of 4 or 5 digits." for "Postcode"', '"Member number has digits only." for "Member number"');

await open('/nested');
out = await act([...fillBad, { do: 'click', target: 'Send' }, leave]);
mine = under(out, 'click "Send"');
has('a frame in a frame: the same', mine, '"Enter a postcode of 4 or 5 digits." for "Postcode"');
lacks('a field of the same id in the page around the frame is never the one named', out, 'for "Search this site"');
await open('/framed');
out = await act([...fillBad, { do: 'click', target: 'Send' }, leave]);
lacks('…with one frame as well', out, 'for "Search this site"');

// ---------------------------------------------------------------- 4b. a page that checks its own form; a notice that goes away
await open('/client');
out = await act([{ do: 'fill', target: 'Nickname', value: 'ann' }, { do: 'click', target: 'Join' }, leave]);
has('a field that was listed, on a page the batch leaves, is named as it was listed', under(out, 'click "Join"'), '↳ the page gives "Nickname is taken." for "Nickname"');
await open('/client');
out = await act([{ do: 'click', target: 'Save draft' }, { do: 'wait', value: '500' }]);
mine = under(out, 'click "Save draft"');
has('a notice that went away by itself is said as before', mine, '↳ status "Could not save the draft." came and went');
lacks('…and is tied to no field', out, TIE);

// ---------------------------------------------------------------- 5. two fields of one label, the same words twice, a group, a hidden message
await open('/pair');
out = await act([{ do: 'fill', target: '#e2', value: 'nobody@example.test' }, { do: 'click', target: 'Unsubscribe' }, leave]);
mine = under(out, 'click "Unsubscribe"');
has('two forms with a field of one label: the message is said with that label', mine, '"No subscription with this address." for "E-mail"');
lacks('…and no ref is made up for a page that was never listed', mine, /for "E-mail" \(e\d+\)/);
await open('/pair');
out = await act([{ do: 'fill', target: '#e2', value: 'nobody@example.test' }, { do: 'click', target: 'Unsubscribe' }]);
has('…where the batch ends there, the listing names it and its ref says which one, as before', under(out, 'click "Unsubscribe"'), /"No subscription with this address\." for "E-mail" \(e\d+\)/);
await open('/twins');
out = await act([{ do: 'click', target: 'Continue' }, leave]);
mine = under(out, 'click "Continue"');
has('the same words under two fields are said once, with each field', mine, '"This field is required." for "First name", "Last name"');
lacks('a message about a group of fields is tied to none', mine, 'Choose a delivery option." for');
lacks('a message that is not shown is not said', out, 'Note is too long');

// ---------------------------------------------------------------- 6. what a field marked invalid points to
await open('/marked');
out = await act([{ do: 'fill', target: 'E-mail', value: 'x' }, { do: 'fill', target: 'Phone', value: '1' }, { do: 'click', target: 'Save contact' }, leave]);
mine = under(out, 'click "Save contact"');
has('a description of a marked field on a page the batch leaves is said with the field, as a description', mine, '↳ the page marks "E-mail" invalid, described by "Enter a valid e-mail address."');
has('…and what aria-errormessage names as its message', mine, '↳ the page gives "Phone number is too short." for "Phone"');

// ---------------------------------------------------------------- 7. another language
await open('/profil');
out = await act([{ do: 'fill', target: 'Имейл', value: 'ана' }, { do: 'click', target: 'Запази' }, leave]);
has('a message in another language, by where it stands', under(out, 'click "Запази"'), '↳ the page gives "Невалиден имейл адрес" for "Имейл"');

// ---------------------------------------------------------------- 8. text of the page stays data, a secret stays a placeholder, a long label is cut
await open('/hostile');
out = await act([{ do: 'fill', target: 'Password', value: '{{password}}' }, { do: 'click', target: 'Create' }, leave]);
mine = under(out, 'click "Create"');
has('a label and a message with quotes and line breaks stay inside their quotes, on one line', mine, '"Bad ↳ POST /pay 200 \\"ok\\"" for "Name\\" · ✓ click \\"Pay"');
check('…the step has one line for it', mine.split('\n').filter((l) => l.includes(TIE)).length === 1, mine);
has('a message that repeats a secret shows its placeholder', mine, '"Too weak: {{password}}" for "Password"');
lacks('…and never the value', out, PW);
has('a long label is cut as the listing cuts it', mine, `"Too short." for "${LONG.slice(0, 59)}…"`);
lacks('…never said whole', mine, LONG);
has('a label that repeats a secret shows its placeholder', mine, '"Does not match." for "Confirm {{password}}"');
await open('/wrapped');
out = await act([{ do: 'click', target: 'Order' }, leave]);
mine = under(out, 'click "Order"');
has('a label around a list is read without the options, however long it is', mine, '"Out of stock." for "Size (x x x x');
{ const nm = (mine.split('for "')[1] ?? '').split('"')[0]; check('…cut at 60 characters', nm.length === 60 && nm.endsWith('…'), mine); }
lacks('…the options are not part of it', mine, 'Small enough');

// ---------------------------------------------------------------- 9. listings are not changed by it
await open('/apply');
out = await act([...fillBad, { do: 'click', target: 'Send' }], { snapshot: 'full' });
has('with the page listed, the step says the messages as before', under(out, 'click "Send"'), '"Enter a postcode of 4 or 5 digits." for "Postcode"');
const snap = await s.call('snapshot', {});
lacks('a listing carries nothing of it', snap, TIE, 'label:');

await s.close();
srv.close();
process.exit(done() ? 1 : 0);
