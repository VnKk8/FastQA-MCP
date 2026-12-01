// The README's "See it in action" example, run for real against the bundled demo shop: the order succeeds, a
// fire-and-forget notification fails, the UI assertion passes, and FastQA reports the failure in the same result.
// Also the variants the README describes: a failure that arrives after the result (late evidence), an asserted
// negative test (no lead) and a clean run (one short line). Checks what the README claims, then prints the transcripts
// (`--print`) with the random port shown as 4321, so the README can quote real output.
import { start } from './demo-server.mjs';
import { connect, suite } from './lib.mjs';

const { check, has, lacks, done } = suite('readme-demo');
const PRINT = process.argv.includes('--print');
const srv = await start(0);
const base = `http://127.0.0.1:${srv.address().port}`;
const norm = (s) => s.split(base).join('http://127.0.0.1:4321').replace(/\d+ms/g, (m) => m); // the port only; timings stay real
const show = (title, s) => { if (PRINT) console.log(`\n===== ${title}\n${norm(s)}`); };

// ---------------------------------------------------------------- the hidden failure behind a passing page: 2 calls
{
  const s = await connect({ prefix: 'fq-readme-1-' });
  let calls = 0;
  const call = (n, a) => { calls++; return s.call(n, a); };
  const opened = await call('open', { url: `${base}/orders?notify=500` });
  const out = await call('act', { steps: [{ do: 'click', target: 'Place order' }, { do: 'expect_text', value: 'Thank you for your order' }] });
  show('hidden failure: act', out);
  check('demo: the whole check takes exactly 2 tool calls (open, act)', calls === 2, String(calls));
  has('demo: the explicit UI assertion passes', out, /^PASSED 2\/2/, '1/1 assertion passed');
  has('demo: the failed notification call is reported in the same result, without asking for logs', out, /F-\d{3} HIGH NET-5XX POST \/api\/notifications returned 500/);
  has('demo: tied to the click that caused it, with the honesty of the link stated', out, /A-\d+ click "Place order" \((inferred|direct)\)/);
  has('demo: the other call of the same action succeeded: a partial success, not a failed order', out, 'POST /api/orders 201', 'partial success');
  has('demo: one safe next check that never resubmits', out, 'Next: check the resulting state', 'without submitting it again');
  has('demo: findings are leads, not confirmed defects', out, 'leads, not confirmed defects');
  check('demo: the open result was a page', /button "Place order"/.test(opened), opened.slice(0, 200));
  const ev = await s.call('evidence', { view: 'findings' });
  show('hidden failure: evidence {view:"findings"}', ev);
  await s.close();
}

// ---------------------------------------------------------------- a failure that arrives after the result
{
  const s = await connect({ prefix: 'fq-readme-2-' });
  await s.call('open', { url: `${base}/orders?notify=500&notifyDelay=4000` });
  const out = await s.call('act', { steps: [{ do: 'click', target: 'Place order' }, { do: 'expect_text', value: 'Thank you for your order' }] });
  show('late failure: act', out);
  has('late: the result says the observation is not complete yet (a call is pending), not "clean"', out, /coverage partial \(1 pending\)/);
  lacks('late: and does not invent the failure before it happened', out, 'NET-5XX');
  // event barrier: ask until the late answer has been observed (bounded), not a blind sleep
  let ev = '';
  for (const end = Date.now() + 8000; Date.now() < end;) { ev = await s.call('evidence', { view: 'findings' }); if (/NET-5XX/.test(ev)) break; await new Promise((r) => setTimeout(r, 200)); }
  show('late failure: evidence {view:"findings"} afterwards', ev);
  has('late: the next look shows it, attributed to the click that started it', ev, 'NET-5XX', 'click "Place order"');
  const next = await s.call('act', { steps: [{ do: 'expect_text', value: 'Thank you for your order' }] });
  show('late failure: the next act', next);
  has('late: the next result also carries it, marked as late', next, /late · A-\d+ click "Place order"/);
  await s.close();
}

// ---------------------------------------------------------------- an asserted negative test, and a clean run
{
  const s = await connect({ prefix: 'fq-readme-3-' });
  await s.call('open', { url: `${base}/orders?notify=off` });
  const neg = await s.call('act', { steps: [{ do: 'fill', target: 'Quantity', value: '0' }, { do: 'click', target: 'Place order' }, { do: 'expect_request', target: 'POST /api/orders', value: '422' }, { do: 'expect_text', value: 'Quantity must be at least 1' }] });
  show('negative test: act', neg);
  has('negative: the rejection is an expected failure, said as such', neg, /^PASSED 4\/4/, '1 expected failure (422 POST /api/orders; asserted, not a lead)', '2/2 assertions passed');
  lacks('negative: not a candidate finding', neg, 'NET-4XX');
  const clean = await s.call('act', { steps: [{ do: 'fill', target: 'Quantity', value: '2' }, { do: 'click', target: 'Place order' }, { do: 'expect_request', target: 'POST /api/orders', value: '201' }, { do: 'expect_text', value: 'Thank you for your order' }] });
  show('clean run: act', clean);
  has('clean: one short QA line', clean, /^PASSED 4\/4/, /QA: clean · \d+ requests? observed · 2\/2 assertions passed/);
  await s.close();
  const all = s.stderr.join('');
  check('diagnostics: results are never written to stderr (stdout carries only the protocol)', !/QA:|PASSED/.test(all), all.slice(0, 300));
}

srv.close();
process.exit(done() ? 1 : 0);
