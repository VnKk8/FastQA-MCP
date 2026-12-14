// What the person decides about what failed (marks.ts): a failed check gets an id (C-1) and a count of how often it
// failed when run; the person marks a check or a QA finding as a bug, expected or a question for the owner (evidence
// {mark}, or the client's form with evidence {view: "review", ask: true}); bug reports in the usual shape are drawn from
// what the session recorded (evidence {view: "review", report: true}); act {recheck} runs a failed check again on the
// page as it is, never on another page. A client that shows MCP Apps gets the same in the result's _meta for its panel.
import http from 'node:http';
import { mkdtempSync, readFileSync, existsSync, chmodSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { Client } from '@modelcontextprotocol/client';
import { suite, server as serverCmd } from './lib.mjs';

const { check, has, done } = suite('marks');
const UI = 'io.modelcontextprotocol/ui';
const KEY = 'io.github.vnkk8.fastqa/run';
let fixed = false;
const srv = http.createServer((q, s) => {
  s.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  if (q.url === '/other') { s.end('<!doctype html><html lang="en"><title>Other</title><h1>Other</h1></html>'); return; }
  s.end(`<!doctype html><html lang="en"><head><title>Order summary</title></head><body><h1>Order summary</h1>
<table><tbody><tr><td>Notebook</td><td>12.00 €</td></tr><tr><td>Pen set</td><td>8.50 €</td></tr><tr><td>Desk lamp</td><td>24.00 €</td></tr><tr><td>Total</td><td>${fixed ? '44.50' : '42.50'} €</td></tr></tbody></table>
<label>Email <input id="email" type="email"></label><button onclick="document.getElementById('msg').textContent='Order placed'">Place order</button><p id="msg" role="status"></p><a href="/other">Other</a></body></html>`);
});
srv.keepAliveTimeout = 60_000;
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${srv.address().port}/`;
const textOf = (r) => (r.content ?? []).map((x) => x.text ?? '').join('\n');

async function client({ ui = false, modern = false, elicit, action = 'accept', dir: given } = {}) {
  const asked = [];
  const c = new Client({ name: 'marks-test', version: '0' }, {
    ...(modern ? { versionNegotiation: { mode: { pin: '2026-07-28' } } } : {}),
    capabilities: { ...(ui ? { extensions: { [UI]: { mimeTypes: ['text/html;profile=mcp-app'] } } } : {}), ...(elicit ? { elicitation: { form: {} } } : {}) },
  });
  if (elicit) c.setRequestHandler('elicitation/create', async (r) => { asked.push(r.params); return action === 'accept' ? { action, content: elicit(r.params) } : { action }; });
  const dir = given ?? mkdtempSync(path.join(tmpdir(), 'fq-marks-'));
  await c.connect(new StdioClientTransport({ ...serverCmd(), env: { ...process.env, FASTQA_DIR: dir }, stderr: 'ignore' }));
  return { c, asked, dir };
}
const call = async (c, name, args) => c.callTool({ name, arguments: args });
const ORDER = [{ do: 'fill', target: 'Email', value: 'ana@example.com' }, { do: 'click', target: 'Place order' }, { do: 'expect_text', value: 'Total 44.50 €', timeout: 400 }];

// 1. a failed check gets an id and counts; the hint where the person marks is said once
{
  fixed = false;
  const { c, dir } = await client();
  await call(c, 'open', { url: base });
  let r = await call(c, 'act', { steps: ORDER });
  has('a failed check gets an id, its count and, once, where the person marks it', textOf(r), 'FAILED at step 3/3', '↳ C-1 · failed 1 of 1 time in this session · evidence {view: "review"} lists what failed, for the person to mark (bug, expected, not sure)');
  check('…a client without the panel gets no view data', !r._meta?.[KEY], JSON.stringify(r._meta ?? null));
  r = await call(c, 'act', { steps: [{ do: 'expect_text', value: 'Total 44.50 €', timeout: 400 }] });
  has('the same check again counts under the same id, without the hint', textOf(r), '↳ C-1 · failed 2 of 2 times in this session');
  check('…the hint is not said again', !/lists what failed/.test(textOf(r)), textOf(r).slice(-300));
  r = await call(c, 'act', { steps: [{ do: 'expect_text', value: 'Free shipping', timeout: 400 }] });
  has('another failed check gets the next id', textOf(r), '↳ C-2 · failed 1 of 1 time in this session');

  r = await call(c, 'evidence', { view: 'review' });
  has('the review lists the failed checks with their words and counts, none marked', textOf(r),
    'review: 2 failed checks, 0 QA findings · marked 0 bugs, 0 expected, 0 questions · not marked 2',
    'not marked C-1 "Order summary": the page does not show "Total 44.50 €" · failed 2 of 2',
    'not marked C-2 "Order summary": the page does not show "Free shipping" · failed 1 of 1',
    '↳ the person marks them: evidence {mark: {id, as: "bug" | "expected" | "question", note}}');

  r = await call(c, 'evidence', { mark: { id: 'C-1', as: 'bug', note: 'The total must add up to the items' } });
  has('the person marks a check a bug, with a note', textOf(r), 'C-1 marked a bug as the call said (FastQA did not see who decided): "The total must add up to the items".');
  r = await call(c, 'evidence', { mark: { id: 'C-9', as: 'bug' } });
  has('an id the session does not have is refused', textOf(r), 'No C-9 in this session. Nothing was marked.');
  r = await call(c, 'evidence', { mark: { id: 'e5', as: 'bug' } });
  has('a ref is not an id of a failure', textOf(r), '"e5" is not an id of a failed check (C-1) or a QA finding (F-001). Nothing was marked.');
  await call(c, 'evidence', { mark: { id: 'C-2', as: 'expected' } });
  r = await call(c, 'evidence', { mark: { id: 'C-2', as: 'none' } });
  has('a mark is taken back', textOf(r), 'C-2: the mark is taken back, it is not marked.');
  r = await call(c, 'evidence', { mark: [{ id: 'C-2', as: 'question', note: 'Is free shipping planned for this order?' }] });
  has('several marks in one call (a list), a question with what the person asks', textOf(r), 'C-2 a question for the owner (not sure), as the call said (FastQA did not see who decided): "Is free shipping planned for this order?".');
  r = await call(c, 'evidence', { view: 'review' });
  has('the review groups them by mark, the person\'s words with them', textOf(r), 'marked 1 bug, 0 expected, 1 question · not marked 0',
    'bug        C-1 "Order summary": the page does not show "Total 44.50 €" · failed 2 of 2 · passed in a call · note: "The total must add up to the items"',
    'question   C-2', '↳ bug reports for what is marked a bug: evidence {view: "review", report: true}');

  // reports: one file per check marked a bug, and one with all of them, in the usual shape
  r = await call(c, 'evidence', { view: 'review', report: true });
  const said = textOf(r);
  has('report: true writes a bug report for each check marked a bug, and all.md', said, 'Wrote 1 bug report', 'C-1.md', 'all.md');
  const file = /(\S+C-1\.md)/.exec(said)?.[1] ?? '';
  const md = existsSync(file) ? readFileSync(file, 'utf8') : '';
  has('…in the usual shape: title, severity left to the person, status, reproduced, environment', md,
    '# Order summary: the page does not show "Total 44.50 €"', '- **ID:** C-1',
    '- **Severity:** not set: FastQA does not judge business impact, set it in your tracker',
    '- **Status:** marked a bug as the call said (FastQA did not see who decided)', '- **Reproduced:** failed 2 of 2 times in this session', `- **Environment:** ${base}`, '- **Found with:** FastQA ');
  has('…steps to reproduce from what the session recorded, the failed check last', md,
    '## Steps to reproduce', `1. Open ${base}`, '2. Fill "Email" with "ana@example.com"', '3. Click "Place order"', '4. Check that the page shows "Total 44.50 €"');
  has('…the expected and the actual result, the evidence, the person\'s note, no cause claimed', md,
    '## Expected result\nThe page shows "Total 44.50 €"', '## Actual result', 'Nearest on the page: "Total 42.50 €"',
    '## Evidence', 'Screenshot at the failure: ', 'Note with the mark: The total must add up to the items', 'The cause was not checked.');
  check('…with no ref and no tool syntax in it', !/\be\d+\b|expect_text|"do"/.test(md), (md.match(/.*(\be\d+\b|expect_text).*/) ?? [''])[0]);
  check('…and all.md holds every report', existsSync(path.join(path.dirname(file), 'all.md')) && /C-1: Order summary/.test(readFileSync(path.join(path.dirname(file), 'all.md'), 'utf8')), '');
  check('…in the project\'s .fastqa folder (reports/)', file.startsWith(path.join(dir, 'reports')), file);
  r = await call(c, 'evidence', { report: true, finding: 'C-2' });
  has('a report for one check by id, whatever its mark', textOf(r), /Wrote \S+C-2\.md/, 'a question for the owner (not sure), as the call said (FastQA did not see who decided)');

  // a check that passes on a later run: the count says it failed 2 of 3 times
  fixed = true;
  r = await call(c, 'act', { steps: [{ do: 'goto', value: base }, { do: 'expect_text', value: 'Total 44.50 €', timeout: 400 }] });
  has('a failed check that passes on a later run says so, with its count', textOf(r), 'PASSED 2/2', '↳ C-1 passed this time · failed 2 of 3 times in this session');

  // act {recheck}: the check again on the page as it is; never on another page
  r = await call(c, 'act', { recheck: 'C-2' });
  has('act {recheck} runs a failed check again on its page and counts it', textOf(r), 'FAILED at step 1/1', '✗ expect_text "Free shipping"', '↳ C-2 · failed 2 of 2 times in this session');
  await call(c, 'act', { steps: [{ do: 'click', target: 'Other' }] });
  r = await call(c, 'act', { recheck: 'C-2' });
  has('…refused on another page: nothing runs', textOf(r), /C-2 failed on http:\/\/127\.0\.0\.1:\d+\/; the page is now http:\/\/127\.0\.0\.1:\d+\/other/, 'Nothing ran.');
  r = await call(c, 'act', { recheck: 'C-7' });
  has('…and an id the session does not have is refused', textOf(r), 'No failed check C-7 in this session. Nothing ran.');
  r = await call(c, 'close', {});
  has('close says what failed and how much of it is marked', textOf(r), /^closed/, 'review: 2 failed checks, 0 QA findings · marked 1 bug, 0 expected, 1 question · not marked 0');
  check('a client without the panel leaves no review file on disk (it is kept only for a panel another process may serve)', !existsSync(path.join(dir, 'review')), '');
  await c.close();
}

// 2. the scope from the plan: which items ran, which failed, which are left
{
  fixed = false;
  const { c } = await client();
  await call(c, 'open', { url: base, plan: ['The total adds up', 'An empty email is refused'] });
  await call(c, 'act', { steps: [{ do: 'expect_text', value: 'Total 44.50 €', timeout: 400 }], plan_item: 1 });
  const r = await call(c, 'evidence', { view: 'review' });
  has('the review gives the scope: what ran, what is left', textOf(r), 'scope: 1 of 2 run (1 failed) · not run: 2 "An empty email is refused"');
  await call(c, 'close', {}); await c.close();
}

// 3. the client's form (a terminal client): the person marks each failure there; both protocol eras
for (const [era, modern] of [['2026-07-28', true], ['2025', false]]) {
  fixed = false;
  const { c, asked } = await client({ modern, elicit: (p) => ({ 'C-1': 'bug', 'C-2': 'not sure', note: 'Free shipping starts at 50 €' }) });
  await call(c, 'open', { url: base });
  await call(c, 'act', { steps: [{ do: 'expect_text', value: 'Total 44.50 €', timeout: 400 }] });
  await call(c, 'act', { steps: [{ do: 'expect_text', value: 'Free shipping', timeout: 400 }] });
  const r = await call(c, 'evidence', { view: 'review', ask: true });
  const props = asked[0]?.requestedSchema?.properties ?? {};
  check(`${era}: the form asks once, one choice per failure and a note`, asked.length === 1 && JSON.stringify(props['C-1']?.enum) === '["bug","expected","not sure","skip"]' && !!props['C-2'] && props.note?.type === 'string', JSON.stringify(asked[0] ?? null).slice(0, 400));
  check(`${era}: …each choice titled with the failure in words`, /C-1 .*does not show "Total 44\.50 €"/.test(props['C-1']?.title ?? ''), props['C-1']?.title);
  has(`${era}: the answers are the marks; not sure is a question with the note`, textOf(r), 'bug        C-1', 'question   C-2', 'the person, in the form · note: "Free shipping starts at 50 €"');
  await call(c, 'close', {}); await c.close();
}
{
  const { c } = await client({ elicit: () => ({}), action: 'decline' });
  await call(c, 'open', { url: base });
  await call(c, 'act', { steps: [{ do: 'expect_text', value: 'Total 44.50 €', timeout: 400 }] });
  const r = await call(c, 'evidence', { view: 'review', ask: true });
  has('a declined form marks nothing and says so', textOf(r), 'The person did not answer the form: nothing was marked.', 'not marked C-1');
  await call(c, 'close', {}); await c.close();
}
{
  const { c } = await client();
  await call(c, 'open', { url: base });
  await call(c, 'act', { steps: [{ do: 'expect_text', value: 'Total 44.50 €', timeout: 400 }] });
  const r = await call(c, 'evidence', { view: 'review', ask: true });
  has('a client that cannot ask: the review, and how the agent passes the person\'s words', textOf(r), 'This client cannot show a form: ask the person in the chat and pass their words with evidence {mark}.', 'not marked C-1');
  await call(c, 'close', {}); await c.close();
}

// 4. a client that shows MCP Apps: the panel's data in _meta (the failed check's id at its step, the screenshot, the scope)
{
  fixed = false;
  const { c } = await client({ ui: true, modern: true });
  const tools = (await c.listTools()).tools;
  check('close names the run view too (the summary at the end)', tools.find((t) => t.name === 'close')?._meta?.ui?.resourceUri === 'ui://fastqa/run.html', '');
  await call(c, 'open', { url: base, plan: ['The total adds up', 'An empty email is refused'] });
  let r = await call(c, 'act', { steps: ORDER, plan_item: 1 });
  const m = r._meta?.[KEY] ?? {};
  check('the failed check is in the view data at its step, with its counts and whether it can run again', JSON.stringify(m.checks) === JSON.stringify([{ id: 'C-1', at: 2, ok: false, runs: 1, fails: 1, again: true }]), JSON.stringify(m.checks));
  check('…the screenshot of the failure, as an image the panel shows', /^data:image\/jpeg;base64,[A-Za-z0-9+/]{100,}/.test(m.shot ?? ''), String(m.shot).slice(0, 60));
  check('…and the scope: item 1 failed, item 2 not run', JSON.stringify(m.scope) === JSON.stringify([{ n: 1, text: 'The total adds up', state: 'failed' }, { n: 2, text: 'An empty email is refused', state: 'open' }]), JSON.stringify(m.scope));
  r = await call(c, 'evidence', { mark: { id: 'C-1', as: 'bug' } });
  check('a mark answers the panel with the item as it stands', r._meta?.[KEY]?.marked?.id === 'C-1' && r._meta[KEY].marked.mark?.as === 'bug', JSON.stringify(r._meta?.[KEY]));
  r = await call(c, 'evidence', { view: 'review', report: true });
  const rep = r._meta?.[KEY]?.reports?.[0];
  check('the reports reach the panel as fields and steps', rep?.id === 'C-1' && rep.fields.some(([k]) => k === 'Expected') && rep.steps.length === 4 && !!r._meta[KEY].files?.length, JSON.stringify(r._meta?.[KEY] ?? null).slice(0, 300));
  r = await call(c, 'close', {});
  const sum = r._meta?.[KEY]?.review;
  check('close gives the panel the summary: the items with their marks, the scope', sum?.items?.[0]?.id === 'C-1' && sum.items[0].mark?.as === 'bug' && sum.scope?.length === 2, JSON.stringify(sum ?? null).slice(0, 300));
  await c.close();
}

// 5. a host that sends the panel's calls to another server process (Claude Desktop runs one per connection): that
// process marks the session and drafts its reports through what the session's process kept on disk, by session id
{
  fixed = false;
  const A = await client({ ui: true, modern: true });
  await call(A.c, 'open', { url: base });
  const r = await call(A.c, 'act', { steps: [{ do: 'expect_text', value: 'Total 44.50 €', timeout: 400 }] });
  const sid = r._meta?.[KEY]?.session;
  check('the panel\'s data names the session, so its calls reach it from any process', /^S-\w+$/.test(sid ?? ''), String(sid));
  const B = await client({ dir: A.dir });
  let t = textOf(await call(B.c, 'evidence', { mark: { id: 'C-1', as: 'bug', note: 'The total is wrong' }, session: sid }));
  has('another process marks the session\'s failed check by its session id', t, 'C-1 marked a bug as the call said (FastQA did not see who decided): "The total is wrong".');
  t = textOf(await call(A.c, 'act', { steps: [{ do: 'read', target: 'h1' }] }));
  has('…the session\'s own process says that mark in its next result', t, '↳ marked since the last result: C-1 bug ("The total is wrong")');
  t = textOf(await call(A.c, 'evidence', { view: 'review' }));
  has('…and its review has it', t, 'bug        C-1');
  t = textOf(await call(B.c, 'evidence', { view: 'review', report: true, session: sid }));
  has('…and the other process writes the bug report from what was kept', t, 'Wrote 1 bug report', 'C-1.md');
  // two other processes mark different checks at the same time: both marks are kept (FQA-218: the file is written
  // under a lock, each process adding only what it changed)
  await call(A.c, 'act', { steps: [{ do: 'expect_text', value: 'Free shipping', timeout: 400 }] });
  const C = await client({ dir: A.dir });
  const file = path.join(A.dir, 'review', `${sid}.json`);
  let lost = 0;
  for (let i = 0; i < 10; i++) {
    await Promise.all([call(B.c, 'evidence', { session: sid, mark: { id: 'C-1', as: i % 2 ? 'bug' : 'expected' } }), call(C.c, 'evidence', { session: sid, mark: { id: 'C-2', as: i % 2 ? 'question' : 'bug' } })]);
    const k = JSON.parse(readFileSync(file, 'utf8')).marks ?? {};
    if (k['C-1']?.as !== (i % 2 ? 'bug' : 'expected') || k['C-2']?.as !== (i % 2 ? 'question' : 'bug')) lost++;
  }
  check('two other processes marking different checks at once keep both marks', lost === 0, `${lost} of 10 rounds lost a mark`);
  // a review file that cannot be written: the process that could not keep the mark does not say it was made
  // (the file is replaced by a rename: on Windows a read-only file cannot be replaced, elsewhere a rename replaces it
  // in a folder that can be written, so there the folder is made read-only and the lock file cannot be made)
  const win = process.platform === 'win32'; const reviewDir = path.dirname(file);
  if (win) execFileSync('attrib', ['+R', file]); else chmodSync(reviewDir, 0o555);
  t = textOf(await call(B.c, 'evidence', { session: sid, mark: { id: 'C-1', as: 'question' } }));
  if (win) execFileSync('attrib', ['-R', file]); else chmodSync(reviewDir, 0o755);
  if (!win && process.getuid?.() === 0) console.log('skip: a mark another process could not write (run as root, a read-only folder is still written)');
  else has('a mark another process could not write is not said to be made', t, 'Nothing was marked', 'could not be written');
  await C.c.close();
  await call(A.c, 'close', {}); await A.c.close(); await B.c.close();
}

srv.close(); srv.closeAllConnections?.();
process.exit(done() ? 1 : 0);
