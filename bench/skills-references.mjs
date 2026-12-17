// The skills' reference files (1.3.0) carry literal FastQA calls. Every block must be a call the server accepts and
// does what the text around it says: each ```json <tool> block is checked against that tool's live input schema, and
// the blocks are run in order against a small app here; each ```js script block runs as an act script.
import http from 'node:http';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import path from 'node:path';
import Ajv2020 from 'ajv/dist/2020.js';
import { connect, suite } from './lib.mjs';

const SKILLS = path.resolve('skills');
const blocksOf = (file) => [...readFileSync(file, 'utf8').replace(/\r/g, '').matchAll(/```(json|js) (\w+)\n([\s\S]*?)\n```/g)].map((m) => ({ lang: m[1], tool: m[2], body: m[3] }));
const refs = Object.fromEntries(readdirSync(SKILLS).flatMap((s) => {
  const dir = path.join(SKILLS, s, 'references');
  return existsSync(dir) ? readdirSync(dir).map((f) => [`${s}/${f}`, blocksOf(path.join(dir, f))]) : [];
}));

// the app: orders with one wrong total, two order pages, a search that calls an API, a recalculate button
const page = (title, main) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title></head><body><main>${main}</main></body></html>`;
const rows = [['1001', '2', '4.50', '9.00'], ['1002', '3', '2.00', '6.00'], ['1003', '1', '7.25', '7.52']];
let recalculations = 0;
const srv = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  if (u.pathname === '/api/search') { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ hits: [u.searchParams.get('q')] })); }
  if (u.pathname === '/api/recalculate') { recalculations++; res.writeHead(200); return res.end('{}'); }
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  const one = /^\/orders\/(\d+)$/.exec(u.pathname);
  if (one) return res.end(page(`Order ${one[1]}`, `<h1>Order ${one[1]}</h1><table><tr><th>Field</th><th>Value</th></tr><tr><td>Status</td><td>Open</td></tr></table>`));
  if (u.pathname === '/orders') return res.end(page('Orders', `<h1>Orders</h1>
    <table id="orders"><thead><tr><th>Order</th><th>Qty</th><th>Price</th><th>Total</th></tr></thead>
    <tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join('')}</tr>`).join('')}</tbody></table>
    <button onclick="fetch('/api/recalculate').then(() => { document.getElementById('st').textContent = 'Recalculated'; })">Recalculate</button>
    <a href="/orders/1001" target="_blank">Open order 1001</a>
    <div role="status" id="st"></div>`));
  if (u.pathname === '/search') return res.end(page('Search', `<h1>Search</h1>
    <label>Search <input id="q" onkeydown="if (event.key === 'Enter') fetch('/api/search?q=' + encodeURIComponent(this.value)).then(r => r.json()).then(j => { document.getElementById('res').textContent = 'Found: ' + j.hits.join(', '); })"></label>
    <section aria-label="Results" id="res"></section>`));
  res.end(page('Home', '<h1>Home</h1>'));
});
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${srv.address().port}`;
const local = (s) => s.replaceAll('http://localhost:3000', base);

const { check, has, lacks, done } = suite('skills-references');
const s = await connect({ prefix: 'fq-skillref-', config: { browser: { allowedOrigins: [base] } } });
const schemas = Object.fromEntries((await s.c.listTools()).tools.map((t) => [t.name, t.inputSchema]));
const ajv = new Ajv2020({ strict: false, allErrors: true });

// 1. every block parses and fits its tool's schema
let count = 0;
for (const [file, blocks] of Object.entries(refs)) {
  check(`${file}: holds call examples`, blocks.length > 0);
  for (const b of blocks) {
    count++;
    if (b.lang === 'js') { check(`${file}: a js block is an act script`, b.tool === 'script'); continue; }
    let args; try { args = JSON.parse(b.body); } catch (e) { check(`${file}: ${b.tool} block is JSON`, false, String(e)); continue; }
    check(`${file}: ${b.tool} is one of the eight tools`, !!schemas[b.tool], b.tool);
    const valid = schemas[b.tool] && ajv.validate(schemas[b.tool], args);
    check(`${file}: ${b.tool} ${b.body.slice(0, 60).replace(/\s+/g, ' ')}… fits the schema`, !!valid, JSON.stringify(ajv.errors));
  }
}
check('the references hold at least 15 examples', count >= 15, String(count));

const run = (tool, body) => s.call(tool, JSON.parse(local(body)));
const script = (body) => s.call('act', { script: body });

// 2. scripts-and-batches.md
{
  const [batch, reads, loop] = refs['fastqa-execution/scripts-and-batches.md'];
  await s.call('open', { url: `${base}/search`, fresh: true });
  has('the batch example passes and proves its outcome', await run('act', batch.body), /PASSED 4\/4 steps/);
  const r = await run('act', reads.body);
  has('the read example reads each order page', r, /read .*\/orders\/1001[\s\S]*Status \| Open[\s\S]*read .*\/orders\/1002/);
  await s.call('open', { url: `${base}/orders` });
  const out = await script(loop.body);
  has('the script example returns coverage and the one discrepancy', out, /returned: \{"rows":3,"checked":3,"mismatches":\[\{"id":"1003","expected":"7.25","shown":"7.52"\}\],"unreadable":\[\]\}/);
  // the window examples: a link opens a second window, the batch acts in it and goes back; the next call closes it
  const [goBack, closeIt] = refs['fastqa-execution/scripts-and-batches.md'].filter((b) => b.lang === 'json' && /"do": "window"/.test(b.body));
  check('the reference holds the two window examples', !!goBack && !!closeIt);
  await s.call('open', { url: `${base}/orders`, fresh: true });
  has('the window example acts in the window a link opened and goes back to the first', await run('act', goBack.body), /PASSED 4\/4 steps/, /window 1 \/orders is acted on now/);
  has('…and the close example closes the other window', await run('act', closeIt.body), /closed window 2 \/orders\/1001/, /window 1 \/orders is acted on/);
}

// 3. runs-and-questions.md
{
  const [cp, resume, journal, ask, review] = refs['fastqa-interactive/runs-and-questions.md'];
  await s.call('open', { url: `${base}/orders` });
  const paused = await script(cp.body);
  const m = /^PAUSED script (R-\d+) at (C-\d+)/.exec(paused);
  check('the checkpoint example pauses with a run and checkpoint id', !!m, paused);
  const before = recalculations;
  const resumed = await s.call('act', JSON.parse(resume.body.replace('R-1', m?.[1] ?? 'R-1').replace('"C-1"', `"${m?.[2] ?? 'C-1'}"`)));
  has('…the resume example finishes the run', resumed, /^PASSED script R-\d+/);
  check('…and the recalculation ran once', recalculations === before + 1, String(recalculations - before));
  const again = await s.call('act', JSON.parse(resume.body.replace('R-1', m?.[1] ?? 'R-1').replace('"C-1"', `"${m?.[2] ?? 'C-1'}"`)));
  check('…the same command id again runs nothing more', recalculations === before + 1, again);
  has('the journal example reads the run', await s.call('evidence', JSON.parse(journal.body.replace('R-1', m?.[1] ?? 'R-1').replace('"after": 6', '"after": 1'))), /run R-\d+ \(completed\)/);
  const asked = await script(ask.body);
  has('the ask example shows the question to a client without forms', asked, /Recalculate totals for all orders\?/);
  check('…and nothing was recalculated before an answer', recalculations === before + 1);
  await s.call('act', { run: { op: 'cancel' } });
  const rv = await s.raw('evidence', JSON.parse(review.body));
  check('the review example is answered', !rv.isError, JSON.stringify(rv.content).slice(0, 300));
}

// 4. lanes.md
{
  const [open, act, close] = refs['fastqa-parallelism/lanes.md'];
  has('the lane example opens a lane', await run('open', open.body), /lane orders-readonly \(S-/);
  has('…acts in it', await run('act', act.body), /PASSED/);
  has('…and closes it', await run('close', close.body), /orders-readonly/);
}

// 5. flows-and-reports.md
{
  const [start, save, replay, exp, finding, report] = refs['fastqa-reproducibility/flows-and-reports.md'];
  await s.call('open', { url: `${base}/orders`, fresh: true });
  has('the start example starts a recording', await run('flow', start.body), /Recording from/);
  await s.call('act', { steps: [{ do: 'expect_text', target: '#orders', value: '1003' }] });
  has('the save example saves the flow', await run('flow', save.body), /order-total-recalculation/);
  has('the run example replays it without a model', await run('flow', replay.body), /PASS/);
  has('the export example writes a spec', await run('flow', exp.body), /\.spec\.ts/);
  const f = await s.raw('evidence', JSON.parse(finding.body));
  check('the finding example is a call the server answers', Array.isArray(f.content), JSON.stringify(f).slice(0, 200));
  const rp = await s.raw('evidence', JSON.parse(report.body));
  check('the report example is answered', !rp.isError, JSON.stringify(rp.content).slice(0, 300));
}

await s.close();
srv.close();
done();
