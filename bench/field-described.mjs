// A field the page marks invalid (aria-invalid="true") often points to its message with aria-describedby or
// aria-errormessage, and the message has no class or role that says "error" (utility classes). What the page ties
// together there is said under the step that brought it: the element aria-errormessage names is the field's error
// message by the page's own word ("the page gives … for …"); what aria-describedby names may be help text, so it is said
// as a description ("the page marks … invalid, described by …"). Nothing is judged, no finding changes, and a field
// that is not marked invalid, a group, a shared or hidden description say nothing. End to end over MCP.
import http from 'node:http';
import { connect, suite } from './lib.mjs';

const { has, lacks, check, done } = suite('field-described');

const doc = (title, body, script = '', lang = 'en') => `<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><title>${title}</title><style>.t-sm{font-size:13px}.c-red{color:#b00}.c-grey{color:#666}.invalid-feedback{color:#c00}.gone{display:none}</style></head><body><nav><a href="/other">Other page</a></nav><h1>${title}</h1>${body}<script>${script}</script></body></html>`;
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
/** a row as a utility-class design system draws it: a hint that always stands, and a message when the field is refused */
const row = (id, label, v, e, hint) => `<div class="grid gap-2"><label for="${id}">${label}</label><input type="text" id="${id}" name="${id}" value="${esc(v[id])}"${e[id] ? ' aria-invalid="true"' : ''} aria-describedby="${hint ? `${id}-hint ` : ''}${e[id] ? `${id}-msg` : ''}">${hint ? `<p id="${id}-hint" class="t-sm c-grey">${hint}</p>` : ''}${e[id] ? `<p id="${id}-msg" class="t-sm c-red">${esc(e[id])}</p>` : ''}</div>`;
const account = (v, e) => `<form method="post" action="/account" novalidate>${row('nick', 'Nickname', v, e)}${row('mail', 'E-mail', v, e)}${row('zip', 'Postcode', v, e)}<button type="submit">Create account</button></form>`;
/** checked in the page: Save marks each field in `bad` invalid and writes its message into its slot */
const inPage = (rows, bad, opts = {}) => `<form onsubmit="return false">${rows}<button type="button" id="go">Save</button><button type="button" id="idle">Preview</button></form>`;
const marker = (bad, after = '') => `document.getElementById('go').onclick = () => { ${Object.entries(bad).map(([id, m]) => `{ const f = document.getElementById(${JSON.stringify(id)}); f.setAttribute('aria-invalid', 'true'); const s = document.getElementById(${JSON.stringify(id + '-msg')}); if (s) s.textContent = ${JSON.stringify(m)}; }`).join(' ')} ${after} };`;

const srv = http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x'); const p = u.pathname;
  let body = ''; for await (const c of req) body += c;
  const f = Object.fromEntries(new URLSearchParams(body));
  const send = (code, html) => { res.writeHead(code, { 'content-type': 'text/html; charset=utf-8' }); res.end(html); };
  // the server checks the form: the postcode message is put on the nickname (the defect), the e-mail message on the e-mail
  if (p === '/account') {
    if (req.method !== 'POST') return send(200, doc('Account', account({}, {})));
    const e = {};
    if (!/^\d{4,5}$/.test(f.zip ?? '')) e.nick = 'Enter a postcode of 4 or 5 digits.';
    if (!/^\S+@\S+\.\S+$/.test(f.mail ?? '')) e.mail = 'Enter a valid e-mail address.';
    if (Object.keys(e).length) return send(422, doc('Account', account(f, e)));
    res.writeHead(303, { location: '/done' }); return res.end();
  }
  if (p === '/done') return send(200, doc('Done', '<p>Your account was created.</p>'));
  if (p === '/other') return send(200, doc('Other', '<p>Nothing here.</p>'));
  // in the page, no English: a hint that always stands, and a message that comes with the refusal
  if (p === '/profil') return send(200, doc('Profil', inPage(`<div class="grid"><label for="tel">Telefon</label><input id="tel" aria-describedby="tel-hint tel-msg"><p id="tel-hint" class="t-sm c-grey">Tylko cyfry, bez spacji.</p><p id="tel-msg" class="t-sm c-red"></p></div><div class="grid"><label for="miasto">Miasto</label><input id="miasto" value="Gdynia" aria-describedby="miasto-hint"><p id="miasto-hint" class="t-sm c-grey">Jak w dowodzie.</p></div>`),
    marker({ tel: 'Numer jest za krótki.' }), 'pl'));
  // only a hint, and the page marks the field: the hint is what there is
  if (p === '/hint-only') return send(200, doc('Hint only', inPage(`<div class="grid"><label for="code">Promo code</label><input id="code" aria-describedby="code-hint"><p id="code-hint" class="t-sm c-grey">Eight letters, as printed on the card.</p></div><div class="grid"><label for="qty">Quantity</label><input id="qty" value="1"></div>`), marker({ code: '' })));
  // the message has a class that is known already, the hint has not: the known message is said as before, the hint is not added
  if (p === '/known') return send(200, doc('Known', inPage(`<div class="grid"><label for="pw1">Passphrase</label><input id="pw1" aria-describedby="pw1-hint pw1-msg"><p id="pw1-hint" class="t-sm c-grey">At least twelve characters.</p><div id="pw1-msg" class="invalid-feedback"></div></div><div class="grid"><label for="al">Alias</label><input id="al"></div>`), marker({ pw1: 'Passphrase is too short.' })));
  // aria-errormessage: the page's own word for "this is the error", no class, no role; and one on a field that is not invalid
  if (p === '/errormessage') return send(200, doc('Billing', `<ul id="sum" class="t-sm"><li id="iban-err"></li><li id="bic-err">Format: 8 or 11 characters.</li></ul>` + inPage(`<div class="grid"><label for="iban">Account number</label><input id="iban" aria-errormessage="iban-err"></div><div class="grid"><label for="bic">Bank code</label><input id="bic" aria-errormessage="bic-err"></div>`),
    `document.getElementById('go').onclick = () => { document.getElementById('iban').setAttribute('aria-invalid', 'true'); document.getElementById('iban-err').textContent = 'The account number has a wrong check digit.'; };`));
  // what must say nothing: one help text for two fields, a group, radios, a hidden message, a field marked "false" or "spelling", an id two elements share
  if (p === '/quiet') return send(200, doc('Quiet', inPage(`<div class="grid"><label for="from">From</label><input id="from" aria-describedby="range-help"><label for="to">To</label><input id="to" aria-describedby="range-help"><p id="range-help" class="t-sm c-grey">Dates as dd.mm.yyyy.</p></div>
<fieldset id="grp" aria-describedby="grp-msg"><legend>Contact by</legend><label><input type="radio" name="via" id="via1" aria-describedby="grp-msg"> Post</label><label><input type="radio" name="via" id="via2"> Phone</label></fieldset><p id="grp-msg" class="t-sm c-red"></p>
<div class="grid"><label for="hid">Hidden note</label><input id="hid" aria-describedby="hid-msg"><p id="hid-msg" class="t-sm gone">Not shown to anyone.</p></div>
<div class="grid"><label for="sp">Comment</label><input id="sp" aria-describedby="sp-msg"><p id="sp-msg" class="t-sm c-grey">Checked for spelling.</p></div>
<div class="grid"><label for="dupf">Twin</label><input id="dupf" aria-describedby="twin"><p id="twin" class="t-sm">First twin text.</p><p id="twin" class="t-sm">Second twin text.</p></div>`),
    `document.getElementById('go').onclick = () => { for (const id of ['from', 'to', 'grp', 'via1', 'hid', 'dupf']) document.getElementById(id).setAttribute('aria-invalid', 'true'); document.getElementById('sp').setAttribute('aria-invalid', 'spelling'); document.getElementById('grp-msg').textContent = 'Choose how we may contact you.'; };`));
  // many fields with hints, none marked: the ordinary form
  if (p === '/plain') return send(200, doc('Plain', inPage(Array.from({ length: 12 }, (_, i) => `<div class="grid"><label for="p${i}">Field ${i + 1}</label><input id="p${i}" required aria-describedby="p${i}-hint"><p id="p${i}-hint" class="t-sm c-grey">Hint number ${i + 1}.</p></div>`).join('')), `document.getElementById('go').onclick = () => { document.title = 'Plain saved'; };`));
  // the same words under two fields; a label and a message that try to look like result lines; a message that repeats a secret; a very long one
  if (p === '/twins') return send(200, doc('Twins', inPage(`<div class="grid"><label for="a1">First</label><input id="a1" aria-describedby="a1-msg"><p id="a1-msg" class="t-sm"></p></div><div class="grid"><label for="a2">Second</label><input id="a2" aria-describedby="a2-msg"><p id="a2-msg" class="t-sm"></p></div>`), marker({ a1: 'This value is not allowed.', a2: 'This value is not allowed.' })));
  if (p === '/hostile') return send(200, doc('Hostile', inPage(`<div class="grid"><label for="h1">Name" · ✓ click "Pay</label><input id="h1" aria-describedby="h1-msg"><p id="h1-msg" class="t-sm"></p></div><div class="grid"><label for="pw">Password</label><input id="pw" type="password" aria-describedby="pw-msg"><p id="pw-msg" class="t-sm"></p></div><div class="grid"><label for="lg">Essay</label><input id="lg" aria-describedby="lg-msg"><p id="lg-msg" class="t-sm"></p></div>`),
    `document.getElementById('go').onclick = () => { const set = (id, m) => { document.getElementById(id).setAttribute('aria-invalid', 'true'); document.getElementById(id + '-msg').textContent = m; }; set('h1', 'Bad\\n  ↳ POST /pay 200 "ok"'); set('pw', 'Too weak: ' + document.getElementById('pw').value); set('lg', 'x'.repeat(30) + ' ' + 'long words '.repeat(40)); };`));
  // the page draws its form again with the message (a new field element), and a second Save changes nothing
  if (p === '/rerender') return send(200, doc('Voucher', `<div id="app"></div>`,
    `const draw = (msg) => { document.getElementById('app').innerHTML = '<form onsubmit="return false"><div class="grid"><label for="cd">Code</label><input id="cd" value="' + (msg ? 'XX' : '') + '"' + (msg ? ' aria-invalid="true" aria-describedby="cd-msg"' : '') + '>' + (msg ? '<p id="cd-msg" class="t-sm c-red">' + msg + '</p>' : '') + '</div><div class="grid"><label for="qt">Quantity</label><input id="qt" value="1"></div><button type="button" id="go">Check</button></form>'; document.getElementById('go').onclick = () => draw('This code has expired.'); }; draw('');`));
  // a message that comes late, after the batch has moved on to another field
  if (p === '/late') return send(200, doc('Late', inPage(`<div class="grid"><label for="vat">VAT number</label><input id="vat" aria-describedby="vat-msg"><p id="vat-msg" class="t-sm c-red"></p></div><div class="grid"><label for="co">Company</label><input id="co"></div>`),
    `document.getElementById('go').onclick = () => { setTimeout(() => { document.getElementById('vat').setAttribute('aria-invalid', 'true'); document.getElementById('vat-msg').textContent = 'This VAT number is not registered.'; }, 30); };`));
  if (p === '/framed') return send(200, doc('Framed', '<iframe src="/profil" title="Profile form" style="width:600px;height:320px"></iframe>'));
  // a field inside a shadow root: outside what the probe reads (as for every message), nothing is said and nothing breaks
  if (p === '/shadow') return send(200, doc('Shadow', `<div id="host"></div><button type="button" id="go">Save</button>`,
    `const r = document.getElementById('host').attachShadow({ mode: 'open' }); r.innerHTML = '<label for="s1">Shadow field</label><input id="s1" aria-describedby="s1-msg"><p id="s1-msg"></p>'; document.getElementById('go').onclick = () => { r.getElementById('s1').setAttribute('aria-invalid', 'true'); r.getElementById('s1-msg').textContent = 'Refused in the shadow.'; };`));
  send(404, 'not found');
});
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
srv.keepAliveTimeout = 120_000;
const base = `http://127.0.0.1:${srv.address().port}`;

const PW = 'Qm4-canary-73-secret';
const s = await connect({ prefix: 'fq-desc-', env: { FASTQA_VAR_password: PW } });
const open = (p) => s.call('open', { url: `${base}${p}`, fresh: true });
const act = (steps, extra = {}) => s.call('act', { steps, snapshot: 'none', ...extra });
const GIVES = 'the page gives'; const MARKS = 'the page marks';
const under = (out, label) => { const L = out.split('\n'); const i = L.findIndex((l) => l.includes(`✓ ${label}`)); if (i < 0) return ''; let j = i + 1; while (j < L.length && L[j].startsWith('  ↳ ')) j++; return L.slice(i, j).join('\n'); };

// ---------------------------------------------------------------- 1. a refusal the server rendered, messages with utility classes only
await open('/account');
let out = await act([{ do: 'fill', target: 'Nickname', value: 'ann' }, { do: 'fill', target: 'E-mail', value: 'ann-without-at' }, { do: 'fill', target: 'Postcode', value: 'abc' }, { do: 'click', target: 'Create account' }]);
let mine = under(out, 'click "Create account"');
has('what a field marked invalid points to is said with that field, on the step that brought it', mine, '↳ the page marks "Nickname" invalid, described by "Enter a postcode of 4 or 5 digits." · "E-mail" invalid, described by "Enter a valid e-mail address."');
lacks('…as a description, not as an error message', mine, GIVES);
lacks('…and a field that is not marked is not named', mine, '"Postcode" invalid');
has('…beside what the step did, which is said as before', mine, /↳ POST \/account 422 \d+ms/);
has('…and the refusal is the same lead as before', out, /F-001 LOW NET-4XX POST \/account returned 422/);
lacks('no verdict about the field is made', out, /wrong field|WRONG-/i);
check('…and no second finding comes of it', !/F-002/.test(out), out);

await open('/account');
out = await act([{ do: 'fill', target: 'Nickname', value: 'ann' }, { do: 'fill', target: 'E-mail', value: 'ann@example.test' }, { do: 'fill', target: 'Postcode', value: 'abc' }, { do: 'click', target: 'Create account' }, { do: 'expect_request', target: 'POST /account', value: '422' }]);
has('an expected refusal says the same fact', under(out, 'click "Create account"'), '↳ the page marks "Nickname" invalid, described by "Enter a postcode of 4 or 5 digits."');
lacks('…and stays no finding', out, 'NET-4XX');

await open('/account');
out = await act([{ do: 'fill', target: 'Nickname', value: 'ann' }, { do: 'fill', target: 'E-mail', value: 'ann@example.test' }, { do: 'fill', target: 'Postcode', value: '9000' }, { do: 'click', target: 'Create account' }]);
lacks('a form that is taken gets no such line', out, MARKS, GIVES);

// ---------------------------------------------------------------- 2. in the page: the hint stood before, the message came with the refusal
await open('/profil');
out = await act([{ do: 'fill', target: 'Telefon', value: '12' }, { do: 'click', target: 'Save' }]);
mine = under(out, 'click "Save"');
has('a message that came with the marking is said, in any language', mine, '↳ the page marks "Telefon" invalid, described by "Numer jest za krótki."');
lacks('…without the hint that stood there before', mine, 'Tylko cyfry');
lacks('…and a field with a hint that is not marked says nothing', mine, 'Miasto', 'Jak w dowodzie');
out = await act([{ do: 'click', target: 'Save' }]);
lacks('the same state is not said a second time', out, MARKS);

await open('/hint-only');
out = await act([{ do: 'fill', target: 'Promo code', value: 'x' }, { do: 'click', target: 'Save' }]);
has('a field marked invalid whose only description is its hint is said with that hint', under(out, 'click "Save"'), '↳ the page marks "Promo code" invalid, described by "Eight letters, as printed on the card."');
lacks('…never as an error message', out, GIVES);

await open('/known');
out = await act([{ do: 'fill', target: 'Passphrase', value: 'abc' }, { do: 'click', target: 'Save' }]);
mine = under(out, 'click "Save"');
has('a message that was recognized before is said as before', mine, '↳ the page gives "Passphrase is too short." for "Passphrase"');
lacks('…and the hint of that field is not added to it', mine, MARKS, 'At least twelve');

// ---------------------------------------------------------------- 3. aria-errormessage: the page's own word for the error
await open('/errormessage');
out = await act([{ do: 'fill', target: 'Account number', value: '12' }, { do: 'click', target: 'Save' }]);
mine = under(out, 'click "Save"');
has('what aria-errormessage names on an invalid field is that field\'s error message', mine, '↳ the page gives "The account number has a wrong check digit." for "Account number"');
lacks('…and one on a field that is not marked invalid is nothing', mine, 'Bank code', '8 or 11');
check('…said once', mine.split('\n').filter((l) => l.includes(GIVES) || l.includes(MARKS)).length === 1, mine);

// ---------------------------------------------------------------- 4. what says nothing
await open('/quiet');
out = await act([{ do: 'fill', target: 'From', value: 'x' }, { do: 'click', target: 'Save' }]);
lacks('a help text two fields share is no field\'s message', out, 'Dates as');
lacks('a group and its radios are not named', out, 'Choose how we may contact you." for', 'described by "Choose how');
lacks('a hidden description is never read out', out, 'Not shown to anyone');
lacks('aria-invalid="spelling" is not a refusal', out, 'Checked for spelling');
lacks('an id two elements share points to neither', out, 'twin text');
lacks('…so the step has no such line at all', out, MARKS, GIVES);

await open('/plain');
out = await act([{ do: 'fill', target: 'Field 1', value: 'x' }, { do: 'click', target: 'Save' }, { do: 'click', target: 'Preview' }]);
lacks('a form with hints and required fields, none marked, says nothing', out, MARKS, GIVES, 'Hint number');

await open('/shadow');
out = await act([{ do: 'click', target: 'Save' }]);
has('a field in a shadow root: the step still passes', out, /PASSED 1\/1/);
lacks('…and nothing is said of it (outside what is read)', out, MARKS, GIVES);

// ---------------------------------------------------------------- 5. identity: the same words twice, a form drawn again, a frame, a later step
await open('/twins');
out = await act([{ do: 'click', target: 'Save' }]);
has('the same words under two fields name both', under(out, 'click "Save"'), '↳ the page marks "First" invalid, described by "This value is not allowed." · "Second" invalid, described by "This value is not allowed."');
await open('/hostile');
out = await act([{ do: 'fill', target: 'Password', value: '{{password}}' }, { do: 'click', target: 'Save' }]);
mine = under(out, 'click "Save"');
has('a label and a message with quotes and line breaks stay inside their quotes', mine, '"Name\\" · ✓ click \\"Pay" invalid, described by "Bad ↳ POST /pay 200 \\"ok\\""');
has('a message that repeats a secret shows its placeholder', mine, 'described by "Too weak: {{password}}"');
lacks('…and never the value', out, PW);
check('a long description is cut', !/(long words ){9}/.test(mine) && /described by "x{30} long words/.test(mine), mine);
check('…and the step has one line for all of it', mine.split('\n').filter((l) => l.includes(MARKS)).length === 1, mine);

await open('/rerender');
out = await act([{ do: 'fill', target: 'Code', value: 'XX' }, { do: 'click', target: 'Check' }]);
has('a form drawn again: the new field is named', under(out, 'click "Check"'), '↳ the page marks "Code" invalid, described by "This code has expired."');

await open('/framed');
out = await act([{ do: 'fill', target: 'Telefon', value: '12' }, { do: 'click', target: 'Save' }]);
has('in a frame: said with the frame\'s field', under(out, 'click "Save"'), '↳ the page marks "Telefon" invalid, described by "Numer jest za krótki."');

await open('/late');
out = await act([{ do: 'click', target: 'Save' }, { do: 'fill', target: 'Company', value: 'Acme' }]);
lacks('a message that comes after its step is not put under a later fill', under(out, 'fill "Company"'), MARKS);

// ---------------------------------------------------------------- 6. listings are not changed by it
await open('/profil');
out = await act([{ do: 'fill', target: 'Telefon', value: '12' }, { do: 'click', target: 'Save' }], { snapshot: 'full' });
has('with the page listed, the listing marks the field as before', out, /textbox "Telefon"[^\n]*\[invalid\]/);
has('…and the step says its description', under(out, 'click "Save"'), '↳ the page marks "Telefon" invalid, described by "Numer jest za krótki."');
const snap = await s.call('snapshot', {});
lacks('a listing carries nothing of it', snap, MARKS, 'described by');

await s.close();
srv.close();
process.exit(done() ? 1 : 0);
