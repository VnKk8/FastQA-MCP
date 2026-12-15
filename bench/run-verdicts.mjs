// What a script run says it proved (FQA-216, 217, 219, 222, 227). A run over several segments has one verdict: a check
// that failed in any segment, or one that could not be evaluated, fails the run, whatever later segments do; a paused
// run sets no plan verdict, a finished one does, passed or failed. A failed check in a script gets its C-id like one in
// a batch, with one screenshot. A check is the same check only on the same record: the same steps on ?id=101 and on
// ?id=102 are two checks (tracking parameters do not make a new one), and a recheck never runs on the other record.
// One command id is one resume. A control names the session of its run: a control or a journal read that reaches
// another FastQA process, or the lane opened again, is refused and nothing runs.
import http from 'node:http';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { Client } from '@modelcontextprotocol/client';
import { connect, suite, server as serverCmd } from './lib.mjs';

const { check, has, lacks, done } = suite('run-verdicts');
let saves = 0;
const page = (t, m) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${t}</title></head><body><main>${m}</main></body></html>`;
const srv = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  if (u.pathname === '/save') { saves++; res.writeHead(200); return res.end('ok'); }
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  if (u.pathname === '/customer') { const id = u.searchParams.get('id'); return res.end(page(`Customer ${id}`, `<h1>Customer ${id}</h1><p id="bal">Balance ${id === '101' ? '10.00' : '20.00'}</p>`)); }
  if (u.pathname === '/accounts') return res.end(page('Accounts', `
    <button onclick="const m=document.querySelector('main');m.append(m.querySelector('article'))">Reorder</button>
    <article>Account A <input aria-label="Status" value="pending"></article>
    <article>Account B <input aria-label="Status" value="pending"></article>`));
  if (u.pathname === '/twins') return res.end(page('Twins', '<p class="x">same</p><p class="x">same</p>'));
  res.end(page('Account', '<h1>Account</h1><p id="bal">Balance 10.00</p><button onclick="fetch(\'/save\')">Save</button>'));
});
srv.keepAliveTimeout = 60_000;
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${srv.address().port}`;
const textOf = (r) => (r.content ?? []).map((x) => x.text ?? '').join('\n');
const scope = (rv) => rv.split('\n').find((l) => l.startsWith('scope')) ?? '';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- one verdict over the whole run (216) ----
{
  const s = await connect({ prefix: 'fq-rv1-', env: { FASTQA_STRUCTURED: '1' } });
  await s.call('open', { url: `${base}/`, plan: ['balance shows 99', 'other'] });
  const p = await s.raw('act', { plan_item: 1, script: `await expect(page.locator('#bal')).toHaveText('Balance 10.00'); try { await expect(page.locator('#bal')).toHaveText('Balance 99.00', {timeout: 300}); } catch (e) { log('caught'); } await qa.checkpoint('mid'); await expect(page.locator('h1')).toHaveText('Account'); return 'end';` });
  const t1 = textOf(p);
  check('a paused run with a failed check it caught says it does not pass, whatever follows', /^PAUSED script R-\d+ at C-1/.test(t1) && /does not pass, whatever follows/.test(t1) && p.structuredContent?.ok === false, `${t1.split('\n').slice(0, 4).join(' | ')} · ok=${p.structuredContent?.ok}`);
  check('…and sets no plan verdict while it waits', /scope: 0 of 2 run/.test(scope(await s.call('evidence', { view: 'review' }))));
  const id = /PAUSED script (R-\d+)/.exec(t1)?.[1];
  const r = await s.raw('act', { run: { op: 'resume', id } });
  const t2 = textOf(r);
  check('a clean last segment does not make the run pass: FAILED, counted over the whole run', /^FAILED script/.test(t2) && /2 checks passed, 1 failed over 2 segments/.test(t2) && r.structuredContent?.ok === false && r.structuredContent?.assertions?.failed === 1, `${t2.split('\n')[0]} · ${JSON.stringify(r.structuredContent?.assertions)}`);
  const rv = await s.call('evidence', { view: 'review' });
  check('…the plan item it tested reads failed', /scope: 1 of 2 run \(1 failed\)/.test(scope(rv)), scope(rv));
  check('a failed check in a script gets its C-id in the review (217)', /1 failed check/.test(rv.split('\n')[0]) && /C-1/.test(rv), rv.split('\n').slice(0, 3).join(' | '));
  await s.close();
}
{
  const s = await connect({ prefix: 'fq-rv2-' });
  await s.call('open', { url: `${base}/`, plan: ['balance 99', 'heading', 'save'] });
  const f = await s.call('act', { plan_item: 1, script: `await expect(page.locator('#bal')).toHaveText('Balance 99.00', {timeout: 300});` });
  check('a failing one-segment script fails its plan item', /^FAILED script/.test(f) && /\(1 failed\)/.test(scope(await s.call('evidence', { view: 'review' }))), f.split('\n')[0]);
  has('…and saves one screenshot of the failure', f, 'screenshot saved');
  await s.call('act', { plan_item: 2, script: `await expect(page.locator('h1')).toHaveText('Account');` });
  check('a passing script passes its plan item', /scope: 2 of 3 run \(1 passed, 1 failed\)/.test(scope(await s.call('evidence', { view: 'review' }))), scope(await s.call('evidence', { view: 'review' })));
  await s.call('act', { plan_item: 3, script: `await expect(page.locator('h1')).toHaveText('Account'); await qa.checkpoint('before save'); await page.getByRole('button', {name:'Save'}).click();` });
  check('a run paused after passing checks has not run its plan item yet', /scope: 2 of 3 run \(1 passed, 1 failed\) · not run: 3/.test(scope(await s.call('evidence', { view: 'review' }))), scope(await s.call('evidence', { view: 'review' })));
  await s.call('act', { run: { op: 'cancel', id: 'R-3' } });
  // a batch failure and a script failure are both registered
  await s.call('act', { steps: [{ do: 'expect_text', target: '#bal', value: 'Balance 77.00', timeout: 300 }] });
  check('a batch failure and script failures are all in the review', /^review: 2 failed checks/.test(await s.call('evidence', { view: 'review' })));
  await s.close();
}
{
  const s = await connect({ prefix: 'fq-rv3-' });
  await s.call('open', { url: `${base}/twins` });
  const t = await s.call('act', { script: `try { await expect(page.locator('.x')).toBeVisible(); } catch (e) { log('caught'); } return 1;` });
  check('a check that could not be evaluated (two matches), caught, fails the script', /^FAILED script/.test(t) && /1 not evaluated/.test(t), t.split('\n')[0]);
  await s.call('open', { url: `${base}/` });
  await s.call('act', { script: `try { await page.getByRole('button', {name: 'Nope'}).click({timeout: 300}); } catch (e) {} await qa.checkpoint('x'); return 2;` });
  const rest = await s.call('act', { run: { op: 'resume', id: 'R-2' } });
  check('a failed operation the script caught before its checkpoint is still said after the resume', /over the whole run/.test(rest) && /1 failed operation the script caught/.test(rest), rest.split('\n').slice(0, 3).join(' | '));
  await s.close();
}

// ---- a check is the same check only on the same record (219) ----
{
  const s = await connect({ prefix: 'fq-rv4-' });
  await s.call('open', { url: `${base}/customer?id=101` });
  const a = await s.call('act', { steps: [{ do: 'expect_text', value: 'Balance 30.00', timeout: 300 }] });
  await s.call('open', { url: `${base}/customer?id=102&utm_source=mail` });
  const b = await s.call('act', { steps: [{ do: 'expect_text', value: 'Balance 30.00', timeout: 300 }] });
  check('the same check on two records is two checks, each failed once', /C-1 · failed 1 of 1/.test(a) && /C-2 · failed 1 of 1/.test(b), `${a.split('\n').find((l) => /C-\d/.test(l))} → ${b.split('\n').find((l) => /C-\d/.test(l))}`);
  await s.call('open', { url: `${base}/customer?id=102&gclid=abc` });
  const c = await s.call('act', { steps: [{ do: 'expect_text', value: 'Balance 30.00', timeout: 300 }] });
  check('…a tracking parameter does not make another record', /C-2 · failed 2 of 2/.test(c), c.split('\n').find((l) => /C-\d/.test(l)));
  const rc = await s.call('act', { recheck: 'C-1' });
  has('a recheck of the check that failed on the other record runs nothing', rc, 'Nothing ran', 'id=101');
  await s.close();
}

// Same URL, same field and expected value. Only a stable, explicit row
// identifies the record. Changing the order preserves the original id.
{
  const s = await connect({ prefix: 'fq-records-' });
  await s.call('open', { url: base + '/accounts' });
  const status = within => s.call('act', { steps: [{ do: 'expect_value', target: 'Status', within, value: 'ready', timeout: 300 }] });
  has('first explicitly scoped record', await status('Account A'), 'C-1 · failed 1 of 1');
  has('second record at the same address', await status('Account B'), 'C-2 · failed 1 of 1');
  await s.call('act', {steps:[{do:'click',target:'Reorder'}]});
  has('same record after list reorder', await status('Account A'), 'C-1 · failed 2 of 2');
  await s.close();
}

// ---- one command id is one resume; a reopened lane's run is not the old one (222) ----
{
  const s = await connect({ prefix: 'fq-rv5-' });
  await s.call('open', { url: `${base}/`, lane: 'x' });
  await s.call('act', { lane: 'x', script: `const v = await qa.checkpoint('one'); await page.getByRole('button', {name:'Save'}).click(); return v;` });
  const sid = /session (S-[0-9a-f]+)/.exec(await s.call('evidence', { lane: 'x', view: 'summary' }))?.[1];
  saves = 0;
  const r1 = await s.call('act', { lane: 'x', run: { op: 'resume', id: 'R-1', value: 'A', command: 'cmd-1' } });
  await sleep(200);
  const r2 = await s.call('act', { lane: 'x', run: { op: 'resume', id: 'R-1', value: 'B', command: 'cmd-1' } });
  const r3 = await s.call('act', { lane: 'x', run: { op: 'resume', id: 'R-1', value: 'A', command: 'cmd-1' } });
  check('the same command id with another value is refused, nothing runs', /one command id is one resume/.test(r2) && /Nothing ran/.test(r2) && saves === 1, `${r2.split('\n')[0]} · saves=${saves}`);
  check('…the same command again gives the same answer', r3 === r1, r3.split('\n')[0]);
  await s.call('act', { lane: 'x', script: `await qa.checkpoint('old');` });
  await s.call('close', { lane: 'x' });
  await s.call('open', { url: `${base}/`, lane: 'x' });
  await s.call('act', { lane: 'x', script: `await qa.checkpoint('new'); await page.getByRole('button', {name:'Save'}).click(); return 'new run went on';` });
  saves = 0;
  const stale = await s.call('act', { lane: 'x', run: { op: 'resume', id: 'R-2', checkpoint: 'C-1', session: sid } });
  await sleep(300);
  check('a control of the closed lane\'s run does not resume the reopened lane\'s run', /is not here/.test(stale) && /Nothing ran/.test(stale) && saves === 0, `${stale.split('\n')[0]} · saves=${saves}`);
  const noId = await s.call('act', { lane: 'x', run: { op: 'resume', id: 'R-1' } });
  check('…run ids are not used again in a process', /no run "R-1"/.test(noId) && saves === 0, noId.split('\n')[0]);
  await s.close();
}

// ---- a control that reaches another FastQA process (227) ----
{
  const UI = 'io.modelcontextprotocol/ui';
  const ui = async (dir) => {
    const c = new Client({ name: 'rv', version: '0' }, { capabilities: { extensions: { [UI]: { mimeTypes: ['text/html;profile=mcp-app'] } } } });
    await c.connect(new StdioClientTransport({ ...serverCmd(), env: { ...process.env, FASTQA_DIR: dir }, stderr: 'ignore' }));
    return { c, call: async (name, args = {}) => textOf(await c.callTool({ name, arguments: args })) };
  };
  const dir = mkdtempSync(path.join(tmpdir(), 'fq-rv6-'));
  const A = await ui(dir); const B = await ui(dir);
  await A.call('open', { url: `${base}/` }); await B.call('open', { url: `${base}/` });
  const ra = await A.call('act', { script: `await qa.checkpoint('A waits'); return 'A';` });
  await B.call('act', { script: `await qa.checkpoint('B waits'); await page.getByRole('button', {name:'Save'}).click(); return 'B went on';` });
  const sidA = /session (S-[0-9a-f]+)/.exec(await A.call('evidence', { view: 'summary' }))?.[1];
  const idA = /(R-\d+)/.exec(ra)?.[1];
  saves = 0;
  const r = await B.call('act', { run: { op: 'resume', id: idA, command: 'panel-1', session: sidA } });
  await sleep(300);
  check('a control of A\'s run that reaches process B is refused there, nothing runs', /is not here/.test(r) && /Nothing ran/.test(r) && saves === 0, `${r.split('\n')[0]} · saves=${saves}`);
  const j = await B.call('evidence', { view: 'run', run: idA, session: sidA });
  check('…a journal read of A\'s run in B shows no run of B', /is not here/.test(j) && !/B waits/.test(j), j.split('\n')[0]);
  const own = await A.call('act', { run: { op: 'resume', id: idA, session: sidA } });
  check('…in A the same control goes on', /^PASSED script/.test(own), own.split('\n')[0]);
  await A.c.close(); await B.c.close();
}

srv.close(); srv.closeAllConnections?.();
process.exit(done() ? 1 : 0);
