// Unit tests of the fact helpers (no browser): closest names for a missing target, the page line, the error reason.
// Run with: node --test bench/unit-facts.mjs   (after npm run build)
import test from 'node:test';
import assert from 'node:assert/strict';
import { closest, pageLine, reasonOf, effectLine, eventText, tiedOf, tieLine, describedLine, FACT } from '../dist/facts.js';
import { deadClick, deadClickSent, duplicates, feedback, silentFailures } from '../dist/quality/effects.js';

const snap = ['url: x', 'h1 "Welcome"', 'e12 button "Login"', 'e13 link "Sign in with email"', 'e14 button "Help"', 'e15 textbox "Email" [required] type:email', '  e16 button "Log out"'];

test('closest: a differently written name comes first, unrelated ones are left out', () => {
  assert.deepEqual(closest('Log in', snap), ['button "Login" e12', 'button "Log out" e16']);
  assert.deepEqual(closest('Sign in', snap)[0], 'link "Sign in with email" e13');
  assert.deepEqual(closest('Checkout', snap), []);
  assert.deepEqual(closest('', snap), []);
});

test('page line: forms and fields, a captcha, a bot check instead of the site', () => {
  assert.equal(pageLine({ forms: 1, fields: 5, required: 2, captcha: false }), '\n↳ page: 1 form, 5 fields (2 required)');
  assert.equal(pageLine({ forms: 2, fields: 1, required: 0, captcha: true }), '\n↳ page: 2 forms, 1 field (0 required) · a captcha is shown (fastqa does not solve it)');
  assert.equal(pageLine({ forms: 0, fields: 0, required: 0, captcha: false }), '');
  assert.match(pageLine({ forms: 0, fields: 0, required: 0, captcha: false, botCheck: 'Just a moment...' }), /bot check: this is not the site's own page \("Just a moment\.\.\."\)/);
  assert.equal(pageLine(undefined), '');
});

test('error reason: only a short error field of a captured body, nothing when the body was not captured', () => {
  const rec = (body) => ({ body });
  assert.equal(reasonOf(rec({ state: 'captured', json: { error: 'inventory timeout', detail: 'jane@example.com' } })), 'inventory timeout');
  assert.equal(reasonOf(rec({ state: 'captured', json: { error: { message: 'Card declined' } } })), 'Card declined');
  assert.equal(reasonOf(rec({ state: 'captured', json: { detail: 'only detail' } })), undefined, 'other fields are never shown');
  assert.equal(reasonOf(rec({ state: 'skipped', reason: 'capture-off' })), undefined);
  assert.equal(reasonOf(rec(undefined)), undefined);
});

const action = (doKind = 'click') => ({ actionId: 'A-1', batchId: 'B-1', index: 1, do: doKind, label: `${doKind} "X"`, interactive: true, startedMs: 0, inflight: 0, requests: 0 });
const probe = (o = {}) => ({ mutations: 0, texts: [], messages: [], gone: [], invalid: [], marked: 0, changed: false, click: { tag: 'button', role: '', type: 'button', href: '', download: false }, scrolled: false, images: [], ...o });
const req = (o = {}) => ({ id: 'R-1', method: 'POST', route: '/api/x', path: '/api/x', status: 200, startedMs: 0, responseMs: 5, navigation: false, association: { confidence: 'inferred', reason: '' }, ...o });
const eff = (o = {}) => ({ action: action(), requests: [], bodyKey: () => 'k', newPage: false, events: [], probe: probe(), watchedMs: 150, ...o });
const link = (href, download = false) => probe({ click: { tag: 'a', role: '', type: '', href, download } });

test('dead click: only a control, only when nothing at all happened while it was watched', () => {
  assert.equal(deadClick(eff()), true);
  assert.equal(deadClick(eff({ probe: probe({ mutations: 1 }) })), false, 'a class toggle is an effect');
  assert.equal(deadClick(eff({ probe: probe({ changed: true }) })), false, 'a value, checkbox or popover change is an effect');
  assert.equal(deadClick(eff({ gap: probe({ mutations: 2 }) })), false, 'an effect right after the action counts');
  assert.equal(deadClick(eff({ requests: [req()] })), false);
  assert.equal(deadClick(eff({ events: [{ kind: 'download', text: 'a.csv' }] })), false, 'a download');
  assert.equal(deadClick(eff({ events: [{ kind: 'picker', text: '' }] })), false, 'a file picker');
  for (const href of ['#top', 'mailto:a@b.c', 'tel:123', 'blob:x']) assert.equal(deadClick(eff({ probe: link(href) })), false, href);
  assert.equal(deadClick(eff({ probe: link('/report', true) })), false, 'a download link');
  assert.equal(deadClick(eff({ probe: link('/page') })), true, 'a real link that did nothing');
  assert.equal(deadClick(eff({ probe: probe({ click: { tag: 'input', role: '', type: 'checkbox', href: '', download: false } }) })), false, 'not a button');
  assert.equal(deadClick(eff({ probe: undefined })), false, 'no probe, no judgement');
  assert.equal(deadClick(eff({ action: action('press') })), false);
});

test('silent failure: a failed submission the person was not told about; not reads, not retries', () => {
  const bad = req({ status: 500 });
  assert.deepEqual(silentFailures(eff({ requests: [bad] }), [bad]).map((r) => r.id), ['R-1']);
  assert.equal(silentFailures(eff({ requests: [bad], after: probe({ texts: ['Could not save'] }) }), [bad]).length, 0, 'told later in the batch');
  assert.equal(silentFailures(eff({ requests: [bad], probe: probe({ invalid: [{ name: 'u', message: 'taken' }] }) }), [bad]).length, 0, 'reportValidity');
  const read = req({ method: 'GET', status: 503 });
  assert.equal(silentFailures(eff({ requests: [read] }), [read]).length, 0, 'reads are retried by pages');
  const retry = req({ id: 'R-2', startedMs: 10 });
  assert.equal(silentFailures(eff({ requests: [bad] }), [bad, retry]).length, 0, 'sent again: a retry in progress');
  assert.equal(silentFailures(eff({ requests: [bad], probe: undefined }), [bad]).length, 0, 'no probe, no judgement');
});

test('events read as facts', () => {
  assert.equal(eventText({ kind: 'dialog', type: 'confirm', text: 'Sure?' }), 'confirm "Sure?" was dismissed');
  // what fastqa did with an armed dialog is said once, after the page's own message and apart from it
  assert.equal(eventText({ kind: 'dialog', type: 'prompt', text: 'Name?', handled: 'accepted' }), 'prompt "Name?" was accepted as armed');
  assert.equal(eventText({ kind: 'dialog', type: 'confirm', text: 'Sure?', handled: 'dismissed' }), 'confirm "Sure?" was dismissed as armed');
  assert.equal(eventText({ kind: 'dialog', type: 'confirm', text: 'Sure?', handled: 'unexpected' }), 'confirm "Sure?" was dismissed: not the expected dialog');
  assert.equal(eventText({ kind: 'dialog', type: 'beforeunload', text: '' }), 'the page asked before leaving (beforeunload); accepted');
  assert.equal(eventText({ kind: 'download', text: 'r.csv' }), 'download "r.csv" started');
  assert.equal(eventText({ kind: 'picker', text: '' }), 'a file picker opened (use the upload step)');
});

test('duplicates: same method and key (URL and body); never GETs; never when one failed', () => {
  assert.equal(duplicates(eff({ requests: [req({ id: 'R-1' }), req({ id: 'R-2' })] })).length, 1);
  assert.equal(duplicates(eff({ requests: [req({ id: 'R-1' }), req({ id: 'R-2' })], bodyKey: (r) => r.id })).length, 0, 'different bodies');
  assert.equal(duplicates(eff({ requests: [req({ method: 'GET' }), req({ method: 'GET', id: 'R-2' })] })).length, 0);
  assert.equal(duplicates(eff({ requests: [req({ status: 500 }), req({ id: 'R-2' })] })).length, 0, 'a retry after a failure');
});

test('feedback: unknown without a probe, true for any message, text, field change, event or navigation', () => {
  assert.equal(feedback(eff({ probe: undefined })), undefined);
  assert.equal(feedback(eff()), false);
  assert.equal(feedback(eff({ probe: probe({ texts: ['Saved'] }) })), true);
  assert.equal(feedback(eff({ probe: probe({ marked: 1 }) })), true);
  assert.equal(feedback(eff({ after: probe({ messages: [{ id: 'f:1', kind: 'alert', text: 'Oops' }] }) })), true);
  assert.equal(feedback(eff({ events: [{ kind: 'dialog', type: 'alert', text: 'Oops' }] })), true);
  assert.equal(feedback(eff({ navigatedTo: '/x' })), true);
});

test('effect line: failed calls first, at most three groups, nothing to say means no line', () => {
  assert.equal(effectLine(eff({ probe: probe({ mutations: 3 }) }), [], new Set()), undefined);
  const many = ['a', 'b', 'c', 'd'].map((x, i) => req({ id: `R-${i}`, route: `/api/${x}`, path: `/api/${x}`, status: x === 'd' ? 500 : 200 }));
  assert.match(effectLine(eff({ requests: many, probe: probe({ mutations: 1 }) }), [], new Set()), /^ {2}↳ POST \/api\/d 500 5ms · POST \/api\/a 200 5ms · POST \/api\/b 200 5ms · \+1 more calls$/);
  assert.match(effectLine(eff({ requests: [req(), req({ id: 'R-2' })], probe: probe({ mutations: 1 }) }), [], new Set()), /POST \/api\/x 200 ×2$/);
  const msg = { id: 'f:1', kind: 'status', text: 'Saved' };
  assert.match(effectLine(eff({ probe: probe({ mutations: 2, messages: [msg] }) }), [], new Set(['f:1'])), /status "Saved" came and went/);
  assert.equal(effectLine(eff({ probe: probe({ mutations: 2, messages: [msg] }) }), [], new Set()), undefined, 'still visible: in the snapshot already');
  assert.match(effectLine(eff(), [], new Set()), /no effect within 150ms: no request, no page change$/);
  assert.match(effectLine(eff({ probe: probe({ mutations: 1 }) }), [{ kind: 'download', text: 'r.csv' }], new Set()), /download "r\.csv" started$/);
});

test('dead click: "no request" only when none was sent; requests meanwhile are named, the click is still dead', () => {
  const other = (id, method, resourceType, o = {}) => req({ id, method, resourceType, tracked: false, firstParty: true, ...o });
  const sent = [other('R-9', 'POST', 'ping'), other('R-10', 'GET', 'image'), other('R-11', 'GET', 'image')];
  const line = effectLine(eff({ others: () => sent }), [], new Set());
  assert.match(line, /no effect within 150ms: no call to the site \(fetch, XHR\), no page change; 3 other requests meanwhile \(ping, image\)$/);
  assert.doesNotMatch(line, /no request/);
  assert.match(effectLine(eff({ others: () => [] }), [], new Set()), /no effect within 150ms: no request, no page change$/);
  assert.equal(deadClick(eff({ others: () => sent })), true, 'a beacon or a pixel is not a visible effect');
  // the finding says the same as the line next to the step
  assert.deepEqual(deadClickSent(eff({ others: () => [sent[0]] })), { none: 'no call to the site (fetch, XHR)', meanwhile: '; 1 other request meanwhile (ping)' });
  assert.deepEqual(deadClickSent(eff()), { none: 'no request', meanwhile: '' });
  // a call to another site, a call of another action, and one the observer took for background traffic (this click its
  // only candidate) are named as what the observer judged them
  const third = other('R-12', 'POST', 'fetch', { tracked: true, firstParty: false });
  const theirs = other('R-13', 'POST', 'xhr', { tracked: true, association: { actionId: 'A-0', confidence: 'inferred', reason: '' } });
  const poll = other('R-14', 'GET', 'fetch', { tracked: true, association: { candidateActionIds: ['A-1'], confidence: 'ambiguous', reason: 'endpoint fires periodically' } });
  assert.deepEqual(deadClickSent(eff({ others: () => [third, theirs, poll] })),
    { none: 'no call to the site (fetch, XHR) tied to it', meanwhile: '; 3 other requests meanwhile (third-party fetch, xhr of another action, fetch that looks like background traffic)' });
  assert.equal(deadClick(eff({ others: () => [third, theirs, poll] })), true, 'none of these is the click\'s');
  // a call to the site the click may have sent (another action still had calls in flight, so it was tied to neither
  // alone): the click is not judged dead
  const maybe = other('R-15', 'POST', 'fetch', { tracked: true, association: { candidateActionIds: ['A-1', 'A-0'], confidence: 'ambiguous', reason: 'A-0 still had requests in flight' } });
  assert.equal(deadClick(eff({ others: () => [maybe] })), false);
  assert.equal(effectLine(eff({ others: () => [maybe] }), [], new Set()), undefined);
});

test('effect line: a call is said by the path it was sent to; calls to different paths of one route by the route, and how many paths', () => {
  const to = (id, path, status = 200) => req({ id, method: 'GET', route: '/api/items/{id}', path, status });
  assert.match(effectLine(eff({ requests: [to('R-1', '/api/items/7', 500)] }), [], new Set()), /^ {2}↳ GET \/api\/items\/7 500 5ms$/);
  assert.match(effectLine(eff({ requests: [to('R-1', '/api/items/7')] }), [], new Set()), /^ {2}↳ GET \/api\/items\/7 200 5ms$/);
  assert.match(effectLine(eff({ requests: [to('R-1', '/api/items/7'), to('R-2', '/api/items/7')] }), [], new Set()), /^ {2}↳ GET \/api\/items\/7 200 ×2$/);
  assert.match(effectLine(eff({ requests: [to('R-1', '/api/items/7'), to('R-2', '/api/items/8'), to('R-3', '/api/items/8')] }), [], new Set()), /^ {2}↳ GET \/api\/items\/\{id\} 200 ×3 \(2 different paths\)$/);
  // grouped by route and outcome: a failed one of the same route is its own entry, by its own path, first
  assert.match(effectLine(eff({ requests: [to('R-1', '/api/items/7'), to('R-2', '/api/items/9', 500)] }), [], new Set()), /^ {2}↳ GET \/api\/items\/9 500 5ms · GET \/api\/items\/7 200 5ms$/);
});

test('short path: a long id the route replaced is cut to its first and last 4 characters; a short one, a word and a masked secret are not', async () => {
  const { shortPath } = await import('../dist/util/paths.js');
  assert.equal(shortPath('/orders/550e8400-e29b-41d4-a716-446655440000/items', '/orders/{uuid}/items'), '/orders/550e…0000/items');
  assert.equal(shortPath('/files/9f86d081884c7d659a2feaa0c55ad015', '/files/{hash}'), '/files/9f86…d015');
  assert.equal(shortPath('/events/1733700000000123', '/events/{id}'), '/events/1733…0123');
  assert.equal(shortPath('/bookings/3/cancel', '/bookings/{id}/cancel'), '/bookings/3/cancel', 'a short id stays as sent');
  assert.equal(shortPath('/events/123456789012', '/events/{id}'), '/events/123456789012', '12 characters stay');
  assert.equal(shortPath('/docs/getting-started-guide', '/docs/getting-started-guide'), '/docs/getting-started-guide', 'a segment the route kept is a word');
  assert.equal(shortPath('/codes/{{access_token_value}}', '/codes/{hash}'), '/codes/{{access_token_value}}', 'a masked secret is not cut');
  assert.equal(shortPath('/a/b/c', '/a/{rest}'), '/a/b/c', 'a route of another shape: as sent');
  const to = (id, path) => req({ id, method: 'GET', route: '/api/items/{uuid}', path, status: 200 });
  const U = '/api/items/550e8400-e29b-41d4-a716-446655440000';
  assert.match(effectLine(eff({ requests: [to('R-1', U)] }), [], new Set()), /^ {2}↳ GET \/api\/items\/550e…0000 200 5ms$/);
  assert.match(effectLine(eff({ requests: [to('R-1', U), to('R-2', U)] }), [], new Set()), /^ {2}↳ GET \/api\/items\/550e…0000 200 ×2$/);
});

test('lost line: what the page said to a step and no longer shows when the batch ends; nothing when nothing was lost', async () => {
  const { lostLine } = await import('../dist/exec.js');
  const w = (owner, kind, data) => ({ owner, kind, at: 0, data: probe({ click: undefined, ...data }) });
  const alert = { id: 'B:4', kind: 'alert', text: 'Could not save', tone: 'error', by: 'class' };
  // a form post loaded document B with an alert; a later goto loaded document C
  const posted = [w(-1, 'gap', { doc: 'A' }), w(0, 'own', { doc: 'B', messages: [alert], toned: [{ tone: 'error', text: 'Could not save', by: 'class' }] }), w(0, 'gap', { doc: 'B' }), w(1, 'own', { doc: 'C' }), w(1, 'gap', { doc: 'C' })];
  assert.equal(lostLine(posted, 0), '  ↳ shown after this step, gone when the batch ended: alert "Could not save"');
  assert.equal(lostLine(posted, 1), undefined, 'the goto said nothing');
  assert.equal(lostLine(posted.slice(0, 3), 0), undefined, 'still on the page at the end: the page text says it');
  // in place: a status on document A, gone in a later window of the same document
  const status = { id: 'A:9', kind: 'status', text: 'Draft kept' };
  const inPlace = [w(-1, 'gap', { doc: 'A' }), w(0, 'own', { doc: 'A', messages: [status] }), w(0, 'gap', { doc: 'A' }), w(1, 'own', { doc: 'A', gone: ['A:9'] })];
  assert.equal(lostLine(inPlace, 0), '  ↳ shown after this step, gone when the batch ended: status "Draft kept"');
  // came and went in the step's own window: its effect line says that, this line does not repeat it
  assert.equal(lostLine([w(-1, 'gap', { doc: 'A' }), w(0, 'own', { doc: 'A', messages: [status], gone: ['A:9'] }), w(1, 'own', { doc: 'C' })], 0), undefined);
  // a new document's own status line without a tone (a header counter) is no answer to the step
  const counter = { id: 'B:1', kind: 'status', text: 'Cart (0)' };
  assert.equal(lostLine([w(-1, 'gap', { doc: 'A' }), w(0, 'own', { doc: 'B', messages: [counter] }), w(1, 'own', { doc: 'C' })], 0), undefined);
  // bounded: three, then a count; page text is quoted on one line and passed through the redactor
  const many = ['a', 'b', 'c', 'd', 'e'].map((t, i) => ({ id: `B:${i}`, kind: 'alert', text: `Error ${t}` }));
  assert.equal(lostLine([w(-1, 'gap', { doc: 'A' }), w(0, 'own', { doc: 'B', messages: many }), w(1, 'own', { doc: 'C' })], 0, (t) => t.replace('a', '***')),
    '  ↳ shown after this step, gone when the batch ended: alert "Error ***" · alert "Error b" · alert "Error c" (+2 more)');
});

test('coast line: a touch swipe that moved the page clearly farther than the finger says so, the slow drag once; nothing for a drag', async () => {
  const { coastLine } = await import('../dist/gesture.js');
  const g = { touch: true, distance: 332, dir: 'up', axis: 'y' };
  const page = (a, b, o = {}) => [{ name: 'the page', y: [a, b], ...o }];
  assert.equal(coastLine(g, page(0, 1155), true), 'the page moved 1155px for the finger\'s 332px: it went on after the finger lifted; "up 332 in 600ms" drags about as far as the finger');
  assert.equal(coastLine(g, page(0, 1155), false), 'the page moved 1155px for the finger\'s 332px: it went on after the finger lifted');
  assert.equal(coastLine(g, page(0, 378), true), undefined, 'about as far as the finger');
  assert.equal(coastLine(g, page(0, 497), true), undefined, 'less than half as far again');
  assert.equal(coastLine({ ...g, distance: 40 }, page(0, 85), true), undefined, 'less than 50 px more');
  assert.equal(coastLine({ ...g, touch: false }, page(0, 1155), true), undefined, 'the mouse does not fling');
  assert.equal(coastLine(g, page(0, 1155, { snap: true }), true), undefined, 'a scroller that snaps');
  assert.equal(coastLine({ ...g, wantMs: 600 }, page(0, 1155), true), 'the page moved 1155px for the finger\'s 332px: it went on after the finger lifted', 'already slow: no advice');
  assert.equal(coastLine({ ...g, dir: 'left', axis: 'x' }, [{ name: '"Photo strip"', x: [0, 900] }], true), '"Photo strip" moved 900px for the finger\'s 332px: it went on after the finger lifted; "left 332 in 600ms" drags about as far as the finger');
  assert.equal(coastLine(g, [{ name: '"Photo strip"', x: [0, 900] }], true), undefined, 'nothing moved along the swipe');
});

// What a field marked invalid points to (ProbeData.described). The record comes from the page: untrusted data.
const fx = (probe, gap) => ({ probe: { messages: [], texts: [], invalid: [], ...probe }, ...(gap ? { gap: { messages: [], texts: [], invalid: [], ...gap } } : {}) });
const named = (names) => (t) => (names[t.id] ? `"${names[t.id]}"` : undefined);

test('described: what aria-errormessage names is the field\'s error message, what aria-describedby names a description', () => {
  const said = tiedOf(fx({ described: [{ text: 'Wrong check digit.', by: 'errormessage', field: 'e3', fieldId: '0:f1' }, { text: 'Digits only.', by: 'describedby', field: 'e4', fieldId: '0:f2' }] }));
  assert.deepEqual(said, [{ text: 'Wrong check digit.', ref: 'e3', id: '0:f1' }, { text: 'Digits only.', ref: 'e4', id: '0:f2', described: true }]);
  const name = named({ '0:f1': 'Account', '0:f2': 'Phone' });
  assert.equal(tieLine(said, name), `${FACT}the page gives "Wrong check digit." for "Account"`);
  assert.equal(describedLine(said, name), `${FACT}the page marks "Phone" invalid, described by "Digits only."`);
});

test('described: a field that has its error message does not get its description beside it, in either window', () => {
  const said = tiedOf(fx({ described: [{ text: 'At least 8 characters.', by: 'describedby', field: 'e3', fieldId: '0:f1' }] }, { messages: [{ id: 1, kind: 'alert', text: 'Too short.', tone: 'error', by: 'class', field: 'e3', fieldId: '0:f1' }] }));
  assert.deepEqual(said, [{ text: 'Too short.', ref: 'e3', id: '0:f1' }]);
  assert.equal(describedLine(said, named({ '0:f1': 'Passphrase' })), undefined);
});

test('described: two texts of one field are said together, the same text once, a field without a name not at all', () => {
  const d = (text, n) => ({ text, by: 'describedby', field: `e${n}`, fieldId: `0:f${n}` });
  const said = tiedOf(fx({ described: [d('Hint.', 1), d('Too long.', 1), d('Hint.', 1), d('Lost.', 9)] }, { described: [d('Too long.', 1)] }));
  assert.equal(describedLine(said, named({ '0:f1': 'Name' })), `${FACT}the page marks "Name" invalid, described by "Hint." and "Too long."`);
  assert.equal(describedLine(said, () => undefined), undefined);
});

test('described: more fields than the line holds are counted, and the words go through the redactor', () => {
  const said = tiedOf(fx({ described: Array.from({ length: 6 }, (_, i) => ({ text: `Bad value ${i}.`, by: 'describedby', field: `e${i}`, fieldId: `0:f${i}` })) }));
  const line = describedLine(said, (t) => `"F${t.id.slice(3)}"`, (t) => t.replace('Bad', '•••'));
  assert.match(line, /^\s*↳ the page marks "F0" invalid, described by "••• value 0\." · "F1" invalid/);
  assert.match(line, / · "F3" invalid, described by "••• value 3\." \(\+2 more\)$/);
});

test('tiedOf: the label read with a message is kept for a field that had no ref, cut at 60, and only when it is text', () => {
  const m = (label, n = 1) => ({ id: n, kind: 'status', text: `Bad value ${n}.`, tone: 'error', by: 'class', field: '', fieldId: `0:f${n}`, label });
  const said = tiedOf(fx({ messages: [m('Postcode', 1), m('', 2), m(7, 3), m({ toString: () => 'x' }, 4), m('  A   label\n with breaks ', 5), m('L'.repeat(200), 6)] }));
  assert.deepEqual(said.map((x) => x.label), ['Postcode', undefined, undefined, undefined, 'A label with breaks', 'L'.repeat(59) + '…']);
  const d = tiedOf(fx({ described: [{ text: 'Hint.', by: 'describedby', field: '', fieldId: '0:f1', label: 'E-mail' }, { text: 'Short.', by: 'errormessage', field: '', fieldId: '0:f2', label: ['Phone'] }] }));
  assert.deepEqual(d.map((x) => [x.label, !!x.described]), [['E-mail', true], [undefined, false]]);
  const toned = tiedOf(fx({ toned: [{ tone: 'error', text: 'Required.', by: 'class', field: '', fieldId: '0:f1', label: 'Name' }] }));
  assert.equal(toned[0].label, 'Name');
});

test('described: a record the page tampered with says nothing and breaks nothing', () => {
  for (const described of [null, 'x', 7, {}, [null, 3, 'x', {}, { text: 'A', by: 'describedby', field: 'e1' }, { text: 'A', by: 'describedby', field: 3, fieldId: '0:f1' }, { text: 'A', by: 'describedby', field: 'e1', fieldId: 9 }, { text: '', by: 'describedby', field: 'e1', fieldId: '0:f1' }]]) {
    assert.deepEqual(tiedOf(fx({ described })), [], JSON.stringify(described));
  }
  const long = tiedOf(fx({ described: [{ text: 'x'.repeat(500), by: 'describedby', field: 'e1', fieldId: '0:f1' }] }));
  assert.ok(long[0].text.length <= 81, String(long[0].text.length));
  assert.equal(tiedOf(fx({ described: Array.from({ length: 40 }, (_, i) => ({ text: `T${i}`, by: 'describedby', field: 'e1', fieldId: `0:f${i}` })) })).length, 12);
});
