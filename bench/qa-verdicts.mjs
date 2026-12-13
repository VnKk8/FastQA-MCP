// QA verdicts and communication (FQA-32 … FQA-40, 1.0.7): what one result says must be true in its own scope, keep
// apart assertions, leads, expected failures, earlier leads and checks that did not run, and give one safe next check.
// Real MCP results over stdio against the bundled demo shop, one scenario per row of the addendum's matrix.
// Run: npm run build && node bench/qa-verdicts.mjs   (FASTQA_TEST_DIST=<other build>/dist/index.js to compare builds)
import { copyFileSync, mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { start } from './demo-server.mjs';
import { connect, suite } from './lib.mjs';

const { check, has, lacks, done } = suite('qa-verdicts');
const srv = await start(0);
const base = `http://127.0.0.1:${srv.address().port}`;
const place = [{ do: 'click', target: 'Place order' }, { do: 'expect_text', value: 'Thank you for your order' }];
const qaLine = (out) => out.split('\n').find((l) => l.startsWith('QA:')) ?? '';
const LEGACY = '⚠';

// ---------------------------------------------------------------- one session: clean, actions only, failed batch
{
  const s = await connect({ prefix: 'fq-verdict-1-' });
  await s.call('open', { url: `${base}/orders?notify=off`, fresh: true });
  let out = await s.call('act', { steps: place });
  has('clean happy path: one short line, the assertion counted', out, 'QA: clean · 1 request observed · 1/1 assertion passed');
  lacks('clean happy path: no lead, no next check, no instruction to read evidence', out, 'Next:', 'evidence {', LEGACY);
  out = await s.call('act', { steps: [{ do: 'click', target: 'Check stock' }] });
  has('actions only: nothing is claimed as verified', out, /QA: clean · .* · no assertions · session time (\d+m)?\d+s$/m);
  lacks('actions only: no "passed" assertion count', out, 'assertion passed');
  out = await s.call('act', { steps: [{ do: 'expect_text', value: 'Order cancelled' }, { do: 'click', target: 'Check stock' }, { do: 'expect_text', value: 'In stock' }] });
  has('failed batch: failed and not-run assertions are told apart', out, /^FAILED at step 1\/3/, '1 of 1 assertion failed, 1 not run');
  check('failed batch: the QA line never says "clean" next to a failed assertion', /^QA: no findings · /.test(qaLine(out)), qaLine(out));
  await s.close();
}

// ---------------------------------------------------------------- a lead, then a quiet batch: the lead stays in view
{
  const s = await connect({ prefix: 'fq-verdict-2-' });
  await s.call('open', { url: `${base}/orders?notify=500`, fresh: true });
  let out = await s.call('act', { steps: place });
  has('partial success: the failed notification is a lead, the order call is said to have succeeded', out, /F-001 HIGH NET-5XX POST \/api\/notifications returned 500/, 'POST /api/orders 201', 'partial success');
  has('partial success: impact is a possibility, the next check never resubmits', out, 'may be missing (not verified)', 'without submitting it again');
  lacks('partial success: no claim of a confirmed defect, no 0.3 summary line', out, 'confirmed defect.', 'is a defect', LEGACY);
  out = await s.call('act', { steps: [{ do: 'click', target: 'Check stock' }, { do: 'expect_text', value: 'In stock' }] });
  check('quiet batch: no global "clean" while an earlier lead is open', qaLine(out).startsWith('QA: no new findings · 1 earlier candidate still open (F-001 HIGH)'), qaLine(out));
  lacks('quiet batch: the earlier lead is not repeated in detail', out, 'NET-5XX', 'returned 500', 'Next:', LEGACY);
  out = await s.call('act', { steps: [{ do: 'click', target: 'Check stock' }, { do: 'expect_text', value: 'In stock' }] });
  check('quiet batch: the next quiet result still counts the open lead, and names it only when that changed', qaLine(out).startsWith('QA: no new findings · 1 earlier candidate still open · '), qaLine(out));
  out = await s.call('evidence', { view: 'findings', finding: 'F-001' });
  has('quiet batch: the earlier lead is still queryable, with its own safe next check', out, 'F-001', 'safe next check: check the resulting state');
  await s.close();
}

// ---------------------------------------------------------------- FQA-46: what structured content can and cannot say
{
  const s = await connect({ prefix: 'fq-verdict-sc-', config: { mcp: { structuredContent: true } } });
  await s.raw('open', { url: `${base}/orders?notify=500`, fresh: true });
  let r = await s.raw('act', { steps: place });
  let q = r.structuredContent?.quality;
  check('structured: a lead is a finding with its explanation, the call itself is not an error', q?.status === 'findings' && q.newCount === 1 && q.findings[0].ruleId === 'NET-5XX' && !!q.findings[0].explanation?.next && !r.isError, JSON.stringify(q)?.slice(0, 300));
  check('structured: the step result is separate from QA', r.structuredContent?.execution?.status === 'passed' && r.structuredContent?.assertions?.passed === 1, JSON.stringify(r.structuredContent?.execution));
  r = await s.raw('act', { steps: [{ do: 'click', target: 'Check stock' }, { do: 'expect_text', value: 'In stock' }] });
  q = r.structuredContent?.quality;
  const text = r.content.map((c) => c.text ?? '').join('\n');
  // per result, as documented: "clean" with no new finding; the open earlier lead is in the text (and in evidence), not
  // in a structured field. A structured-only client must not read status "clean" as "the session is clean".
  check('structured: a quiet result after a lead is status "clean" (per result, documented)', q?.status === 'clean' && q.newCount === 0 && q.findings.length === 0, JSON.stringify(q)?.slice(0, 200));
  check('structured: ...while the text says the earlier lead is still open', /QA: no new findings · 1 earlier candidate still open \(F-001 HIGH\)/.test(text), text);
  const ev = await s.call('evidence', { view: 'findings' });
  has('structured: ...and evidence still lists it as a candidate', ev, /F-001 HIGH NET-5XX candidate/);
  await s.close();
}

// ---------------------------------------------------------------- expected negative next to an unrelated failure
{
  const s = await connect({ prefix: 'fq-verdict-3-' });
  await s.call('open', { url: `${base}/orders?notify=500`, fresh: true });
  const out = await s.call('act', { steps: [
    { do: 'fill', target: 'Quantity', value: '0' }, { do: 'click', target: 'Place order' }, { do: 'expect_request', target: 'POST /api/orders', value: '422' },
    { do: 'fill', target: 'Quantity', value: '1' }, ...place] });
  has('negative test: the asserted 422 is an expected failure, not a lead', out, '1 expected failure (422 POST /api/orders; asserted, not a lead)', '2/2 assertions passed');
  has('negative test: an unrelated 500 in the same batch is still a lead', out, /F-\d{3} HIGH NET-5XX POST \/api\/notifications returned 500/);
  lacks('negative test: the 422 is never reported as a finding, and no 0.3 line counts it', out, /F-\d{3} \w+ NET-4XX/, LEGACY);
  await s.close();
}

// ---------------------------------------------------------------- contracts: not evaluated, schema, status
{
  const dir = mkdtempSync(path.join(tmpdir(), 'fq-verdict-4-'));
  mkdirSync(path.join(dir, 'contracts'), { recursive: true });
  copyFileSync('bench/fixtures/openapi-shop.json', path.join(dir, 'contracts', 'shop.json'));
  const quality = { contracts: [{ spec: 'contracts/shop.json' }] };
  const n = await connect({ dir, config: { quality } });
  await n.call('open', { url: `${base}/orders?notify=off&order=contract`, fresh: true });
  let out = await n.call('act', { steps: place });
  check('schema not captured: never "clean" while the schema check did not run', qaLine(out).startsWith('QA: no findings in the checks that ran · '), qaLine(out));
  has('schema not captured: which check, and why', out, '1 check not evaluated (CONTRACT-SCHEMA: response body not available (capture-off))');
  await n.call('open', { url: `${base}/orders?notify=off&slow=30`, fresh: true });
  const history = [{ do: 'click', target: 'Load history' }, { do: 'expect_text', value: 'History loaded' }]; // GET /api/slow: not in the contract
  out = await n.call('act', { steps: history });
  // before any response matched a contract operation, a route outside it is said: a wrong basePath would match nothing
  has('a contract that has matched nothing yet: the route outside it is said', out, '1 check not evaluated (CONTRACT:GET /api/slow: no matching operation in the contract)');
  await n.call('act', { steps: [{ do: 'click', target: 'Check stock' }, { do: 'expect_text', value: 'In stock' }] }); // GET /api/stock/v2: in the contract
  await n.call('act', { steps: [{ do: 'fill', target: 'Quantity', value: '2' }] });
  out = await n.call('act', { steps: history });
  check('once the contract matched, a route that no contract describes is not a gap', qaLine(out).startsWith('QA: clean · ') && !out.includes('not evaluated'), qaLine(out));
  out = await n.call('evidence', { view: 'summary' });
  has('...and it stays visible in evidence as outside the contract', out, 'CONTRACT:GET /api/slow — no matching operation in the contract');
  await n.close();

  const c = await connect({ dir, config: { quality, capture: { payloads: 'json', allowedOrigins: [base] } } });
  await c.call('open', { url: `${base}/orders?notify=off&order=contract`, fresh: true });
  out = await c.call('act', { steps: place });
  has('schema mismatch: a lead with paths and types', out, /F-001 MEDIUM CONTRACT-SCHEMA POST \/api\/orders: response body does not match the schema: .*\/orderId must be string/);
  has('schema mismatch: a contract-specific explanation, with this finding\'s own evidence query', out, 'code that relies on these fields may misbehave', 'evidence {finding:"F-001"} lists every violation', 'without submitting it again');
  // a finding never carries a value of the response body. What the page itself shows the person ("Order 1001") is page
  // text: since 1.0.8 the "↳ text" line says it, as a snapshot of the page always could
  lacks('schema mismatch: no response value in the finding', out.slice(out.indexOf('\nQA:')), '1001', '19.99');
  lacks('schema mismatch: no generic "read the details" step', out, 'read the details in evidence');
  await c.call('open', { url: `${base}/orders?notify=off&order=undoc`, fresh: true });
  out = await c.call('act', { steps: place });
  has('undocumented status: the documented statuses are given, no extra call needed', out, /F-001 MEDIUM CONTRACT-STATUS .*status 202 is not documented/, 'compare it with the documented statuses (200, 201, 422)');
  lacks('undocumented status: no generic "read the details" step', out, 'read the details in evidence');
  await c.close();
}

// ---------------------------------------------------------------- two lanes: each result speaks for its own session
{
  const s = await connect({ prefix: 'fq-verdict-5-' });
  const a = await s.call('open', { url: `${base}/orders?notify=500`, fresh: true, lane: 'checkout' });
  const b = await s.call('open', { url: `${base}/orders?notify=off`, fresh: true, lane: 'browse' });
  const sid = (out) => /· lane \w+ \((S-[0-9a-f]+)\)/.exec(out)?.[1];
  check('lanes: two sessions, two session ids', !!sid(a) && !!sid(b) && sid(a) !== sid(b), `${sid(a)} ${sid(b)}`);
  const [ra, rb] = await Promise.all([s.call('act', { steps: place, lane: 'checkout' }), s.call('act', { steps: place, lane: 'browse' })]);
  has('lanes: the checkout lead belongs to the checkout lane', ra, /· lane checkout \(S-/, /F-001 HIGH NET-5XX/);
  has('lanes: the browse lane is clean in its own scope', rb, /· lane browse \(S-/, 'QA: clean');
  const qa = await s.call('act', { steps: [{ do: 'expect_text', value: 'Thank you' }], lane: 'browse' });
  lacks('lanes: another lane\'s open lead never appears as an "earlier candidate"', qa, 'earlier candidate', 'F-001');
  await s.close();
}

// ---------------------------------------------------------------- the text and the structured content say the same (FQA-121)
// One result, read twice: each thing the text says of the steps, the assertions, the findings, the coverage and the
// policy is in the structured fields too, and the verdict a CI job derives from the documented fields alone (the
// example in docs/REFERENCE.md) agrees with the text. quality.status is one of these dimensions, never the verdict.
{
  const ciVerdict = (sc) => {
    const why = [];
    if (sc.execution.status !== 'passed') why.push('steps');
    if (sc.assertions.failed) why.push('assertions');
    const q = sc.quality;
    if (q) {
      if (q.policyOutcome === 'failed') why.push('policy');
      if (q.status === 'findings') why.push('findings');
      if (q.coverage !== 'complete') why.push('coverage');
      if (q.rulesNotEvaluated) why.push('not evaluated');
    }
    return why.join(', ') || 'ok';
  };
  const row = async (name, s, args, want) => {
    const r = await s.raw('act', args);
    const t = r.content.map((x) => x.text ?? '').join('\n'); const sc = r.structuredContent; const q = sc?.quality;
    const said = {
      steps: /^PASSED/.test(t) ? 'passed' : /^Cancelled/.test(t) ? 'cancelled' : 'failed',
      assertionsFailed: Number(/(\d+) of \d+ assertions? failed/.exec(t)?.[1] ?? 0),
      newFindings: Number(/(\d+) new candidate finding/.exec(t)?.[1] ?? 0),
      partial: /coverage partial/.test(t),
      policy: /QA policy \(\w+\): FAILED/.test(t) ? 'failed' : /QA policy \(\w+\): passed/.test(t) ? 'passed' : /QA policy \(\w+\): provisional/.test(t) ? 'provisional' : 'not_enforced',
      notEvaluated: Number(/(\d+) checks? not evaluated/.exec(t)?.[1] ?? 0),
    };
    const same = sc?.execution?.status === said.steps && (sc?.assertions?.failed ?? 0) === said.assertionsFailed
      && (!q || ((q.newCount ?? 0) === said.newFindings && (q.coverage === 'partial') === said.partial && q.policyOutcome === said.policy && (q.rulesNotEvaluated ?? 0) === said.notEvaluated));
    check(`parity: ${name}: the structured fields say what the text says`, same, `${JSON.stringify(said)}\n${JSON.stringify({ execution: sc?.execution, assertions: sc?.assertions, quality: q && { status: q.status, policyOutcome: q.policyOutcome, coverage: q.coverage, newCount: q.newCount, rulesNotEvaluated: q.rulesNotEvaluated } })}\n${t}`);
    check(`parity: ${name}: the verdict from the documented fields is "${want}"`, sc && ciVerdict(sc) === want, sc ? ciVerdict(sc) : 'no structured content');
    return { t, sc };
  };
  const env = { FASTQA_STRUCTURED: 'true' };
  const fresh = (s, q = 'notify=off') => s.call('open', { url: `${base}/orders?${q}`, fresh: true });
  let s = await connect({ prefix: 'fq-verdict-par-', env });
  await fresh(s); await row('assertion passes, nothing found', s, { steps: place }, 'ok');
  await fresh(s); await row('an assertion fails and stops the batch', s, { steps: [{ do: 'expect_text', value: 'No such text', timeout: 300 }, { do: 'click', target: 'Place order' }] }, 'steps, assertions');
  await fresh(s); await row('a check fails, the batch goes on', s, { keep_going: true, steps: [{ do: 'expect_text', value: 'No such text', timeout: 300 }, { do: 'expect_text', value: 'Place order' }] }, 'steps, assertions');
  await fresh(s); await row('a step that is not a check fails', s, { steps: [{ do: 'click', target: 'No such button', timeout: 300 }] }, 'steps');
  await fresh(s, 'notify=500'); await row('a new finding beside a passing assertion', s, { steps: place }, 'findings');
  const later = await row('a quiet batch after it: judged on its own', s, { steps: [{ do: 'expect_text', value: 'Thank you' }] }, 'ok');
  has('parity: …the text names the earlier candidate; the structured content of this result does not carry it', later.t, '1 earlier candidate still open');
  await fresh(s, 'notify=500&notifyDelay=4200'); await row('a request still pending', s, { steps: place }, 'coverage');
  await s.close();
  s = await connect({ prefix: 'fq-verdict-par-s-', env, config: { quality: { mode: 'strict', expectedResponses: [{ method: 'POST', path: '/api/orders', statuses: [422], scope: 'neg', reason: 'negative test' }] } } });
  await fresh(s, 'notify=500'); await row('strict: the steps pass and the policy fails', s, { steps: place }, 'policy, findings');
  await fresh(s); await row('strict: an expected failure is no finding', s, { scope: 'neg', steps: [{ do: 'fill', target: 'Quantity', value: '0' }, { do: 'click', target: 'Place order' }, { do: 'expect_text', value: 'Quantity must be at least 1' }] }, 'ok');
  await s.close();
  s = await connect({ prefix: 'fq-verdict-par-n-', env, config: { quality: { businessRules: [{ id: 'ORDER-OK', method: 'POST', path: '/api/orders', jsonPointer: '/success', equals: true }] } } });
  await fresh(s); await row('a configured check that could not run', s, { steps: place }, 'not evaluated');
  await s.close();
  s = await connect({ prefix: 'fq-verdict-par-o-', env: { ...env, FASTQA_QUALITY: 'off' } });
  await fresh(s, 'notify=500'); const off = await row('QA off: steps and assertions only', s, { steps: place }, 'ok');
  check('parity: QA off: no quality object and no QA line', off.sc && !off.sc.quality && !/^QA/m.test(off.t), off.t);
  await s.close();
}

srv.close();
process.exit(done() ? 1 : 0);
