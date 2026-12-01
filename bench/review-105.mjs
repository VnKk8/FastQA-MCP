// 1.0.5: the findings of the second technical review (FQA-10 … FQA-24), end to end over real MCP stdio. Each check
// names the finding it covers. FASTQA_TEST_DIST=<older dist/index.js> runs the same checks against an older build, to
// show which of them fail there.
import http from 'node:http';
import { readFileSync, readdirSync, statSync, writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { connect, suite } from './lib.mjs';

const { check, has, lacks, done } = suite('review-105');

/** A prompt answer that must never leave the run: not in a result, a flow, an export, a report or stderr. */
const ANSWER = 'Qv7-prompt-sentinel';
const html = (title, body, script = '') => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title></head><body>${body}<script>${script}</script></body></html>`;

let ordersLoads = 0;
const row = (id, attr, icon) => `<tr${attr ? ` data-id="${id}"` : ''}><td>Order ${id}</td><td><button type="button" ${icon ? 'data-testid="del" ' : ''}onclick="st.textContent='Deleted ${id}'">${icon ? '<svg width="12" height="12"><rect width="12" height="12"></rect></svg>' : 'Delete'}</button></td></tr>`;
const orders = (attr, icon) => {
  // every second load lists the rows the other way round: a replay meets the records in another order
  const ids = ordersLoads++ % 2 ? ['1003', '1002', '1001'] : ['1001', '1002', '1003'];
  return html('Orders', `<table>${ids.map((id) => row(id, attr, icon)).join('')}</table><p role="status" id="st"></p>`, 'var st = document.getElementById("st");');
};

const pages = {
  // FQA-10: what expect_hidden is asked about
  '/hidden': () => html('Hidden', `<p id="gone">Gone soon</p><p id="hid" style="display:none">Hidden text</p><p id="vis">Visible text</p>
<p id="later">Loading…</p><button type="button" class="dup">Dup</button><button type="button" class="dup">Dup</button>
<span class="hx" style="display:none">x</span><span class="hx" style="visibility:hidden">y</span>
<section><h2>Row A</h2><button type="button">Edit</button></section>`,
  `document.getElementById('gone').remove(); setTimeout(() => { document.getElementById('later').style.display = 'none'; }, 300);`),
  // FQA-11: a prompt whose answer the page shows back
  '/prompt': () => html('Prompt', `<button type="button" id="nm">Set name</button> <button type="button" id="no">Nothing</button><p role="status" id="st"></p>`,
    `const st = document.getElementById('st');
document.getElementById('nm').onclick = () => { const v = prompt('Your name?'); st.textContent = v === null ? 'No name' : 'Got ' + v.length + ' chars'; };
document.getElementById('no').onclick = () => { st.textContent = 'Nothing happened'; };`),
  // FQA-12: two calls of one action to one endpoint; the one that starts later answers later
  '/req': () => html('Requests', `<button type="button" id="a">Fast 200 then slow 500</button> <button type="button" id="b">Fast 500 then slow 200</button> <button type="button" id="c">Very slow</button><p role="status" id="st"></p>`,
    `const go = (d, s) => fetch('/api/item?d=' + d + '&s=' + s, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }).catch(() => {});
document.getElementById('a').onclick = () => { go(0, 200); setTimeout(() => go(2500, 500), 30); };
document.getElementById('b').onclick = () => { go(0, 500); setTimeout(() => go(2500, 200), 30); };
document.getElementById('c').onclick = () => { go(6000, 200); };`),
  // FQA-14: three records, the same Delete button in each; with and without a stable row id
  '/orders': () => orders(true),
  '/orders-plain': () => orders(false),
  '/orders-icons': () => orders(false, true),
  // FQA-22 / FQA-23: a field and a button that does nothing
  '/form': () => html('Form', `<label for="cur">Currency</label><input id="cur" value="GBP"><label for="note">Note</label><input id="note" value=""><button type="button">Idle</button><p>Ready</p>`),
  // FQA-20: a long poll that runs from page load on, and a save that answers after 600 ms
  '/poll': () => html('Poll', `<button type="button" id="g">Go</button> <button type="button" id="s">Save slow</button><p role="status" id="st"></p>`,
    `fetch('/api/stream').catch(() => {});
const st = document.getElementById('st');
document.getElementById('g').onclick = () => { st.textContent = 'Gone'; };
document.getElementById('s').onclick = async () => { await fetch('/api/item?d=600&s=200', { method: 'POST', body: '{}' }); st.textContent = 'Saved slowly'; };`),
  // FQA-15: a first-party iframe whose content is wider than the frame, and a third-party one
  '/framed': () => html('Framed', `<h1>Framed</h1><iframe name="report" src="/frame-wide" width="300" height="150"></iframe> <iframe name="ads" src="${thirdParty}/frame-wide" width="300" height="150"></iframe>`),
  '/frame-wide': () => html('Wide', `<div style="width:2000px;background:#eee">wide content</div>`),
  // a negative test: the submission is rejected, as the assertion expects
  '/neg': () => html('Negative', `<button type="button" id="b">Submit empty</button><p role="status" id="st"></p>`,
    `document.getElementById('b').onclick = async () => { const r = await fetch('/api/item?d=0&s=400', { method: 'POST', body: '{}' }); document.getElementById('st').textContent = 'Rejected ' + r.status; };`),
};
let thirdParty = '';
const app = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  const send = (code, type, body) => { res.writeHead(code, { 'content-type': type, 'content-length': Buffer.byteLength(body) }); res.end(body); };
  if (/^\/orders(-plain|-icons)?$/.test(u.pathname)) return send(200, 'text/html', pages[u.pathname]());
  if (pages[u.pathname]) return send(200, 'text/html', pages[u.pathname]());
  if (u.pathname === '/api/item') return setTimeout(() => send(Number(u.searchParams.get('s')), 'application/json', '{"ok":true}'), Number(u.searchParams.get('d')));
  if (u.pathname === '/api/stream') { const t = setTimeout(() => send(200, 'application/json', '{}'), 20000); req.on('close', () => clearTimeout(t)); return; }
  send(404, 'text/plain', 'not found');
});
await new Promise((r) => app.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${app.address().port}`;
// the same pages from the IPv6 loopback: another host (an IP only matches itself), so a third party for pages of
// 127.0.0.1. Where the host has no IPv6, the third-party check is skipped (said in the output).
const app6 = http.createServer((req, res) => app.emit('request', req, res));
const v6 = await new Promise((r) => { app6.once('error', () => r(false)); app6.listen(0, '::1', () => r(true)); });
thirdParty = v6 ? `http://[::1]:${app6.address().port}` : `http://localhost:${app.address().port}`;

/** every file under dir, read as text */
function treeText(dir) {
  let out = '';
  const walk = (d) => { for (const n of readdirSync(d)) { const p = path.join(d, n); if (statSync(p).isDirectory()) walk(p); else out += `\n--- ${p}\n` + readFileSync(p, 'latin1'); } };
  try { walk(dir); } catch { /* nothing written */ }
  return out;
}

// ---------------------------------------------------------------- FQA-10: expect_hidden proves absence or says it cannot
{
  const s = await connect({ prefix: 'fq-105-10-' });
  await s.call('open', { url: `${base}/hidden` });
  let out = await s.call('act', { steps: [
    { do: 'expect_hidden', target: '#gone' }, { do: 'expect_hidden', target: '#hid' }, { do: 'expect_hidden', target: '#later', timeout: 2000 },
    { do: 'expect_hidden', target: 'css=.hx' }, { do: 'expect_hidden', target: 'No such text anywhere' },
  ] });
  has('FQA-10: removed, hidden, later hidden, all-hidden matches and absent text pass', out, /^PASSED 5\/5/);
  let t = Date.now();
  out = await s.call('act', { steps: [{ do: 'expect_hidden', target: 'css=div[', timeout: 3000 }] });
  has('FQA-10: an invalid selector fails and says why (not "hidden")', out, /^FAILED at step 1\/1/, 'invalid selector');
  check('FQA-10: an invalid selector fails at once, not after the timeout', Date.now() - t < 2500, `${Date.now() - t}ms`);
  out = await s.call('act', { steps: [{ do: 'expect_hidden', target: 'e98765', timeout: 500 }] });
  has('FQA-10: an unknown ref is not proof of absence', out, /^FAILED at step 1\/1/, 'Unknown ref e98765');
  // a frame or container that is not on the page (a dialog that closed) cannot show anything: hidden, and the result
  // says so, so a misspelt name is visible in the answer instead of passing silently
  out = await s.call('act', { steps: [{ do: 'expect_hidden', target: 'Edit', frame: 'no-such-frame', timeout: 400 }] });
  has('FQA-10: inside a frame that is not on the page: hidden, and said', out, /^PASSED 1\/1/, 'no frame matches "no-such-frame": nothing inside it is visible');
  out = await s.call('act', { steps: [{ do: 'expect_hidden', target: 'Edit', within: 'Row Z', timeout: 400 }] });
  has('FQA-10: inside a container that is not on the page: hidden, and said', out, /^PASSED 1\/1/, 'no container shows "Row Z": nothing inside it is visible');
  out = await s.call('act', { steps: [{ do: 'expect_hidden', target: 'Dup', timeout: 300 }] });
  has('FQA-10: two visible matches are reported, never inferred as hidden', out, /^FAILED at step 1\/1/, 'still visible (2 visible matches)');
  out = await s.call('act', { steps: [{ do: 'expect_hidden', target: '#vis', timeout: 300 }] });
  has('FQA-10: a visible element fails after its timeout', out, /^FAILED at step 1\/1/, 'element is still visible');
  out = await s.call('act', { steps: [{ do: 'expect_hidden', target: 'Edit', within: 'Row A', timeout: 300 }] });
  has('FQA-10: a visible control inside its container is still visible', out, /^FAILED at step 1\/1/, 'still visible');
  await s.close();
}

// ---------------------------------------------------------------- FQA-11: a prompt answer never leaves the run
{
  const s = await connect({ prefix: 'fq-105-11-', env: { FASTQA_VAR_who: 'Templ-answer-77' } });
  await s.call('open', { url: `${base}/prompt` });
  let out = await s.call('act', { steps: [{ do: 'dialog', value: `accept:${ANSWER}` }, { do: 'click', target: 'Set name' }, { do: 'expect_text', value: `Got ${ANSWER.length} chars` }] });
  has('FQA-11: the literal answer reaches the dialog unchanged', out, /^PASSED 3\/3/, 'dialog "accept:•••"', 'the answer is not saved');
  await s.call('flow', { action: 'save', name: 'prompt-literal' });
  const shown = await s.call('flow', { action: 'show', name: 'prompt-literal' });
  has('FQA-11: flow show masks the answer the same way', shown, 'accept:{{dialog_answer}}');
  const flowFile = readFileSync(path.join(s.dir, 'flows', 'prompt-literal.json'), 'utf8');
  check('FQA-11: the saved flow keeps a placeholder, not the answer', flowFile.includes('accept:{{dialog_answer}}') && !flowFile.includes(ANSWER), flowFile);
  const exp = await s.call('flow', { action: 'export', name: 'prompt-literal' });
  has('FQA-11: the export reads the answer from the environment', exp, 'process.env.FASTQA_VAR_dialog_answer');
  let run = await s.call('flow', { action: 'run', name: 'prompt-literal' });
  has('FQA-11: a replay without the answer fails and says which variable it needs', run, '0/1 flows passed', '{{dialog_answer}} has no value');
  run = await s.call('flow', { action: 'run', name: 'prompt-literal', vars: { dialog_answer: ANSWER } });
  has('FQA-11: a replay with the answer passes', run, '1/1 flows passed');
  // whitespace is part of the answer
  out = await s.call('act', { steps: [{ do: 'dialog', value: 'accept:  two spaces  ' }, { do: 'click', target: 'Set name' }, { do: 'expect_text', value: 'Got 14 chars' }] });
  has('FQA-11: leading and trailing whitespace of the answer are kept', out, /^PASSED 3\/3/);
  out = await s.call('act', { steps: [{ do: 'dialog', value: 'accept:{{who}}' }, { do: 'click', target: 'Set name' }] });
  has('FQA-11: a templated answer is shown as its placeholder', out, /^PASSED 2\/2/, 'accept:{{who}}');
  lacks('FQA-11: the bound value never appears', out, 'Templ-answer-77');
  out = await s.call('act', { steps: [{ do: 'dialog', value: `acept:${ANSWER}` }] });
  has('FQA-11: a malformed value is refused', out, /^FAILED at step 1\/1/, 'needs value "accept"');
  out += await s.call('act', { steps: [{ do: 'dialog', value: `dismiss:${ANSWER}` }] });
  has('FQA-11: dismiss takes no answer', out, /FAILED at step 1\/1[\s\S]*FAILED at step 1\/1/);
  lacks('FQA-11: an error never echoes the answer', out, ANSWER);
  await s.close();
  const everything = treeText(s.dir) + s.stderr.join('');
  check('FQA-11: no file fastqa wrote and nothing on stderr holds the answer', !everything.includes(ANSWER) && !everything.includes('Templ-answer-77'), everything.split('\n').filter((l) => l.includes(ANSWER) || l.includes('Templ-answer-77')).slice(0, 5).join('\n'));
}

// ---------------------------------------------------------------- FQA-12: the request that started last decides
{
  const s = await connect({ prefix: 'fq-105-12-' });
  await s.call('open', { url: `${base}/req` });
  let out = await s.call('act', { steps: [{ do: 'click', target: 'Fast 200 then slow 500' }, { do: 'expect_request', target: 'POST /api/item', value: '200' }] });
  has('FQA-12: a fast 200 does not pass while the later-started call (a 500) is still running', out, /^FAILED at step 2\/2/, 'status not 200', '500');
  out = await s.call('act', { steps: [{ do: 'click', target: 'Fast 500 then slow 200' }, { do: 'expect_request', target: 'POST /api/item', value: '500' }] });
  has('FQA-12: an earlier answer does not decide when the later-started call answers otherwise', out, /^FAILED at step 2\/2/, 'status not 500');
  out = await s.call('act', { steps: [{ do: 'click', target: 'Fast 200 then slow 500' }, { do: 'expect_request', target: 'POST /api/item', value: '500' }] });
  has('FQA-12: the later-started call is waited for and judged', out, /^PASSED 2\/2/);
  out = await s.call('act', { steps: [{ do: 'click', target: 'Fast 200 then slow 500' }, { do: 'expect_request', target: 'POST /api/item', value: '2xx', scope: 'batch' }] });
  has('FQA-12: scope "batch" keeps its meaning (any matching answer)', out, /^PASSED 2\/2/);
  const t = Date.now();
  out = await s.call('act', { steps: [{ do: 'click', target: 'Very slow' }, { do: 'expect_request', target: 'POST /api/item', value: '200', timeout: 800 }] });
  has('FQA-12: a call that is still running at the timeout fails and says so', out, /^FAILED at step 2\/2/, 'had no response after 800ms');
  check('FQA-12: that wait is bounded by the step timeout', Date.now() - t < 5000, `${Date.now() - t}ms`);
  await s.close();
}

// ---------------------------------------------------------------- FQA-14: a replay never changes another record
for (const [page, anchored] of [['/orders', true], ['/orders-plain', false], ['/orders-icons', false]]) {
  const s = await connect({ prefix: 'fq-105-14-' });
  ordersLoads = 0;
  const snap = await s.call('open', { url: `${base}${page}` });
  // a named Delete button, or an icon button without a name (the same test id in every row)
  const refs = [...snap.matchAll(/(e\d+) button(?: "Delete")?$/gm)].map((m) => m[1]);
  let out = await s.call('act', { steps: [{ do: 'click', target: refs[1] }, { do: 'expect_text', value: 'Deleted 1002' }] });
  has(`FQA-14 ${page}: the ref clicks its own row`, out, /^PASSED 2\/2/);
  if (!anchored) has(`FQA-14 ${page}: a recording without a stable row id is said at once`, out, 'its row has no stable id');
  await s.call('flow', { action: 'save', name: 'del' });
  const run = await s.call('flow', { action: 'run', name: 'del' }); // the second load lists the rows the other way round
  if (anchored) {
    has(`FQA-14 ${page}: the replay finds the same record by its row id after the rows moved`, run, '1/1 flows passed');
    const f = readFileSync(path.join(s.dir, 'flows', 'del.json'), 'utf8');
    check(`FQA-14 ${page}: the recording names the row by its stable attribute, not its text`, f.includes('[data-id=\\"1002\\"]') && !f.includes('Order 1002'), f);
  } else {
    has(`FQA-14 ${page}: the replay refuses instead of deleting another record`, run, '0/1 flows passed', 'Not executed');
    lacks(`FQA-14 ${page}: no other record was deleted`, run, 'Deleted 1001', 'Deleted 1003');
  }
  await s.close();
}
// a 1.0.4 recording of the same ref: a role selector and no row
{
  const s = await connect({ prefix: 'fq-105-14-legacy-' });
  mkdirSync(path.join(s.dir, 'flows'), { recursive: true });
  writeFileSync(path.join(s.dir, 'flows', 'legacy.json'), JSON.stringify({ name: 'legacy', created: '2026-11-01T00:00:00Z', schema: 2, steps: [
    { do: 'goto', value: `${base}/orders-plain` }, { do: 'click', target: 'role=button[name="Delete"]' },
  ] }));
  const run = await s.call('flow', { action: 'run', name: 'legacy' });
  has('FQA-14: an older recording whose role selector now finds several rows is refused', run, '0/1 flows passed', 'Not executed');
  await s.close();
}

// a dataset column that privacy.secretVars marks secret never shows in the run's name (each run has its own redactor)
{
  const s = await connect({ prefix: 'fq-105-ds-', config: { privacy: { secretVars: ['code'] } } });
  mkdirSync(path.join(s.dir, 'data'), { recursive: true });
  writeFileSync(path.join(s.dir, 'data', 'rows.csv'), 'user,code\nalice,Zq-77831-x\n');
  await s.call('open', { url: `${base}/form` });
  await s.call('act', { steps: [{ do: 'expect_text', value: 'Ready' }] });
  await s.call('flow', { action: 'save', name: 'ds' });
  const run = await s.call('flow', { action: 'run', name: 'ds', dataset: 'rows' });
  has('datasets: the run is named by its non-secret values', run, '1/1 flows passed', 'ds [row 1: alice]');
  await s.close();
  const all = run + treeText(path.join(s.dir, 'reports')); // what fastqa wrote, not the CSV the test wrote
  lacks('datasets: a secret column value is not in the result or any report', all, 'Zq-77831-x');
}

// ---------------------------------------------------------------- FQA-22: a guard's verdict comes before counting
{
  const s = await connect({ prefix: 'fq-105-22-' });
  await s.call('open', { url: `${base}/form` });
  const out = await s.call('act', { steps: [{ do: 'dialog', value: 'accept' }, { do: 'expect_text', value: 'Ready' }] });
  has('FQA-22: an assertion failed by the dialog guard is counted as failed', out, /^FAILED at step 2\/2/, 'the armed dialog did not appear', '1 of 1 assertion failed');
  lacks('FQA-22: it is not counted as passed', out, '1/1 assertion passed');
  await s.call('flow', { action: 'save', name: 'guard' });
  const f = readFileSync(path.join(s.dir, 'flows', 'guard.json'), 'utf8');
  check('FQA-22: a step a guard failed is not recorded for replay', !/expect_text/.test(f), f);
  const nr = await s.call('act', { steps: [{ do: 'click', target: 'No such button', timeout: 300 }, { do: 'expect_text', value: 'Ready' }, { do: 'expect_url', value: '/form' }] });
  has('FQA-22: assertions after a failed step are reported as not run', nr, 'no assertion ran (2 not run)');
  await s.close();
}

// ---------------------------------------------------------------- FQA-23: empty means empty; a regex must be valid
{
  const s = await connect({ prefix: 'fq-105-23-' });
  await s.call('open', { url: `${base}/form` });
  let out = await s.call('act', { steps: [{ do: 'expect_value', target: 'Currency', value: '', timeout: 300 }] });
  has('FQA-23: an empty expected value fails on a field that holds a value', out, /^FAILED at step 1\/1/, 'expected an empty field');
  out = await s.call('act', { steps: [{ do: 'expect_value', target: 'Note', value: '' }, { do: 'expect_value', target: 'Currency', value: 'GB' }] });
  has('FQA-23: an empty field passes, and a part of the value still matches', out, /^PASSED 2\/2/);
  await s.call('flow', { action: 'save', name: 'values' });
  const exp = await s.call('flow', { action: 'export', name: 'values' });
  has('FQA-23: the export checks the same thing (empty exactly, otherwise a part of the value)', exp, `toHaveValue("")`, 'toHaveValue(new RegExp("GB"))');
  out = await s.call('act', { steps: [{ do: 'expect_no_text', value: '/[unclosed/' }] });
  has('FQA-23: a negative assertion with an invalid regex fails instead of passing', out, /^FAILED at step 1\/1/, 'not a valid regular expression');
  await s.close();
}

// ---------------------------------------------------------------- FQA-20: settle waits for the action's own requests only
{
  const s = await connect({ prefix: 'fq-105-20-' });
  await s.call('open', { url: `${base}/poll` });
  let t = Date.now();
  let out = await s.call('act', { steps: [{ do: 'click', target: 'Go' }, { do: 'expect_text', value: 'Gone' }] });
  const ms = Date.now() - t;
  has('FQA-20: a click on a page with a long poll passes', out, /^PASSED 2\/2/);
  check('FQA-20: a long poll that was already running does not hold up the action (was 3 s: two full settles)', ms < 1300, `${ms}ms`);
  t = Date.now();
  out = await s.call('act', { steps: [{ do: 'click', target: 'Save slow' }] });
  has('FQA-20: a request the action started is still waited for: its result is in the same answer', out, /^PASSED 1\/1/, 'Saved slowly');
  check('FQA-20: …and that wait is the request\'s own time, not more', Date.now() - t < 2000, `${Date.now() - t}ms`);
  await s.close();
}

// ---------------------------------------------------------------- FQA-15: first-party iframes in the visual check
{
  const s = await connect({ prefix: 'fq-105-15-' });
  await s.call('open', { url: `${base}/framed` });
  const vis = await s.call('evidence', { view: 'visual' });
  has('FQA-15: an issue inside a first-party iframe is reported with its frame', vis, 'frame "report"', 'overflow');
  has('FQA-15: the coverage says which first-party frames were read', vis, '1 first-party iframe');
  if (v6) has('FQA-15: and that a third-party frame was not', vis, '1 third-party iframe'); else console.log('skip FQA-15 third-party count: no IPv6 loopback here');
  lacks('FQA-15: a third-party iframe is never read', vis, 'frame "ads"');
  await s.close();
}

// ---------------------------------------------------------------- negative tests read as passed checks, not leads
{
  const s = await connect({ prefix: 'fq-105-neg-' });
  await s.call('open', { url: `${base}/neg` });
  const out = await s.call('act', { steps: [{ do: 'click', target: 'Submit empty' }, { do: 'expect_request', target: 'POST /api/item', value: '400' }] });
  has('expected failures: an asserted 400 is said as an expected failure', out, /^PASSED 2\/2/, /QA: clean · .*1 expected failure \(400 POST \/api\/item; asserted, not a lead\)/, '1/1 assertion passed');
  lacks('expected failures: it is not a candidate finding', out, 'NET-4XX');
  await s.close();
}

app.close(); if (v6) app6.close();
process.exit(done() ? 1 : 0);
