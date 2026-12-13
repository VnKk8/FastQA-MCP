// A strict replay never passes while something it should have judged is unfinished or was not kept (FQA-115):
// a response body still being read at the finalize deadline, and a finding past the limit of findings a session keeps.
// Events the retention budget dropped were judged when they happened: they make coverage partial and fail nothing.
import http from 'node:http';
import { mkdirSync, writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { connect, cli, suite } from './lib.mjs';

const page = (body, script) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Orders</title></head><body><h1>Orders</h1>${body}<p id="msg" role="status"></p><script>${script}</script></body></html>`;
const words = []; for (const a of 'bcdfghjklmnpqrstvwxz') for (const b of 'aeiou') for (const c of 'bcdfghjklmnpqrstvwxz') words.push(a + b + c + 'o');
const srv = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  const json = (code, obj, delay = 0) => {
    const b = Buffer.from(JSON.stringify(obj));
    res.writeHead(code, { 'content-type': 'application/json', 'content-length': b.length });
    res.flushHeaders();
    if (delay) { res.write(b.subarray(0, 1)); setTimeout(() => res.end(b.subarray(1)), delay); } else res.end(b);
  };
  if (u.pathname === '/late') return res.end(page('<button id="b">Save</button>', `
    b.onclick = async () => { const r = await fetch('/api/save?delay=${u.searchParams.get('delay') ?? 0}', { method: 'POST' }); msg.textContent = r.ok ? 'Saved' : 'Failed'; };`));
  if (u.pathname === '/api/save') return json(200, { success: false, id: 7 }, Number(u.searchParams.get('delay') ?? 0));
  if (u.pathname === '/many') return res.end(page('<button id="b">Send</button>', `
    const w = ${JSON.stringify(words.slice(0, Number(u.searchParams.get('n') ?? 520)))};
    (async () => { for (let i = 0; i < w.length; i += 40) await Promise.all(w.slice(i, i + 40).map((x) => fetch('/api/' + x + '/lookup').catch(() => {}))); msg.textContent = 'Ready'; })();
    b.onclick = async () => { await fetch('/api/boom', { method: 'POST' }).catch(() => {}); msg.textContent = 'Sent'; };`));
  if (u.pathname === '/evict') return res.end(page('<button id="b">Send</button>', `
    b.onclick = async () => { ${u.searchParams.get('boom') ? `await fetch('/api/boom', { method: 'POST' }).catch(() => {});` : ''}
      for (let i = 0; i < 12; i++) await Promise.all(Array.from({ length: 25 }, (_, k) => fetch('/api/ok?i=' + i + '-' + k))); msg.textContent = 'Sent'; };`));
  if (u.pathname === '/poll') return res.end(page('<button id="b">Save</button>', `setInterval(() => { fetch('/api/ok?poll=' + Date.now()).then((r) => r.json()).catch(() => {}); }, 40); b.onclick = () => { msg.textContent = 'Saved'; };`));
  if (u.pathname === '/api/boom') return json(500, { error: 'x' });
  if (u.pathname === '/api/ok') return json(200, { ok: true });
  if (/^\/api\/\w+\/lookup$/.test(u.pathname)) return json(404, { missing: true });
  res.writeHead(404); res.end('no');
});
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${srv.address().port}`;
const dir = mkdtempSync(path.join(tmpdir(), 'fq-115-'));
mkdirSync(path.join(dir, 'flows'), { recursive: true });
const flow = (name, steps) => writeFileSync(path.join(dir, 'flows', `${name}.json`), JSON.stringify({ name, created: '2026-12-11T00:00:00.000Z', schema: 2, steps }));
const cfg = (c) => writeFileSync(path.join(dir, 'config.json'), JSON.stringify(c));
const rule = { id: 'SAVE-OK', method: 'POST', path: '/api/save', status: 200, jsonPointer: '/success', equals: true, severity: 'high' };
const capture = { payloads: 'json', allowedOrigins: [base] };
const env = { FASTQA_DIR: dir };
const { has, lacks, check, done } = suite('strict-incomplete');
const run = async (args) => { const r = await cli(args, env); return `exit=${r.code}\n${r.stdout}`; };
const INCOMPLETE = 'observation incomplete: 1 request(s) still pending at finalization';

flow('late0', [{ do: 'goto', value: `${base}/late?delay=0` }, { do: 'click', target: 'Save' }, { do: 'expect_text', value: 'Saved' }]);
flow('late', [{ do: 'goto', value: `${base}/late?delay=3500` }, { do: 'click', target: 'Save' }, { do: 'expect_text', value: 'Saved' }]);
flow('poll', [{ do: 'goto', value: `${base}/poll` }, { do: 'click', target: 'Save' }, { do: 'expect_text', value: 'Saved' }]);
flow('many', [{ do: 'goto', value: `${base}/many?n=520` }, { do: 'expect_text', value: 'Ready', timeout: 20000 }, { do: 'click', target: 'Send' }, { do: 'expect_text', value: 'Sent' }]);
flow('few', [{ do: 'goto', value: `${base}/many?n=20` }, { do: 'expect_text', value: 'Ready', timeout: 20000 }, { do: 'click', target: 'Send' }, { do: 'expect_text', value: 'Sent' }]);
flow('evictboom', [{ do: 'goto', value: `${base}/evict?boom=1` }, { do: 'click', target: 'Send' }, { do: 'expect_text', value: 'Sent', timeout: 20000 }]);
flow('evictclean', [{ do: 'goto', value: `${base}/evict` }, { do: 'click', target: 'Send' }, { do: 'expect_text', value: 'Sent', timeout: 20000 }]);

// ---------------------------------------------------------------- a body still being read when the wait is over
{
  cfg({ quality: { businessRules: [rule], finalizeTimeoutMs: 700 }, capture });
  has('control: the body is there at once and breaks the rule: the run fails on the finding', await run('run late0 --mode=strict'), 'exit=1', 'BUSINESS-ERROR SAVE-OK', '1 finding(s) at or above "high"');
  let out = await run('run late --mode=strict');
  has('a body still being read at the deadline: the strict run fails as incomplete', out, 'exit=1', INCOMPLETE, 'coverage partial (1 pending)');
  lacks('…and is not reported as passed', out, 'QA policy (strict): passed', '1/1 passed');
  cfg({ quality: { businessRules: [rule], finalizeTimeoutMs: 0 }, capture });
  has('the same without a wait (finalizeTimeoutMs 0): the same verdict', await run('run late --mode=strict'), 'exit=1', INCOMPLETE);
  cfg({ quality: { businessRules: [rule], finalizeTimeoutMs: 700, onIncomplete: 'ignore' }, capture });
  has('onIncomplete ignore: the run passes and says that coverage is partial', await run('run late --mode=strict'), 'exit=0', 'coverage partial (1 pending)');
  cfg({ quality: { businessRules: [rule], finalizeTimeoutMs: 700 }, capture });
  has('observe never fails on it', await run('run late'), 'exit=0', 'coverage partial (1 pending)');
  cfg({ quality: { businessRules: [rule], finalizeTimeoutMs: 6000 }, capture });
  has('a deadline after the body: the rule is judged and the run fails on the finding', await run('run late --mode=strict'), 'exit=1', 'BUSINESS-ERROR SAVE-OK');
  // a body left unread on purpose (over the size limit) is a check that did not run: the run passes, nothing is
  // pending, and the replay says which check did not run (the structured content counts it in rulesNotEvaluated)
  cfg({ quality: { businessRules: [rule], finalizeTimeoutMs: 700 }, capture: { ...capture, maxBodyBytes: 8 } });
  out = await run('run late0 --mode=strict');
  has('a body over the size limit: the run passes and says that the check did not run', out, 'exit=0', '1 check not evaluated (SAVE-OK');
  lacks('…and it is not an incomplete observation', out, 'observation incomplete', 'pending');
  {
    const s = await connect({ dir, env: { FASTQA_STRUCTURED: 'true' } });
    const r = await s.raw('flow', { action: 'run', name: 'late0', mode: 'strict' });
    has('flow run: the same in the text', r.content.map((x) => x.text ?? '').join('\n'), /^1\/1 flows passed/, '1 check not evaluated (SAVE-OK');
    check('flow run: …as the structured content counts it', r.structuredContent?.flows?.[0]?.quality?.rulesNotEvaluated === 1, JSON.stringify(r.structuredContent?.flows?.[0]?.quality));
    await s.close();
  }
  // traffic that starts after the last step is not part of the run: a page that polls every 40 ms is not "incomplete"
  cfg({ quality: { finalizeTimeoutMs: 700 }, capture });
  out = await run('run poll --mode=strict');
  has('a page that keeps polling: a strict run passes', out, 'exit=0', '1/1 passed');
  lacks('…and is not called incomplete', out, 'observation incomplete');
  // the same verdict through the MCP tool, in the text and in the structured content
  cfg({ quality: { businessRules: [rule], finalizeTimeoutMs: 700 }, capture });
  const s = await connect({ dir, env: { FASTQA_STRUCTURED: 'true' } });
  const r = await s.raw('flow', { action: 'run', name: 'late', mode: 'strict' });
  has('flow run: the same failure in the text', r.content.map((x) => x.text ?? '').join('\n'), /^0\/1 flows passed/, INCOMPLETE);
  const q = r.structuredContent?.flows?.[0]?.quality;
  check('flow run: the structured content says failed, partial, one pending', q?.policyOutcome === 'failed' && q?.coverage === 'partial' && q?.pendingRequests === 1, JSON.stringify(q));
  await s.close();
}

// ---------------------------------------------------------------- a finding past the limit of findings
{
  cfg({ quality: { finalizeTimeoutMs: 700 } });
  has('control: 20 low findings, then a call answered 500: the run fails', await run('run few --mode=strict'), 'exit=1', 'NET-5XX POST /api/boom returned 500');
  let out = await run('run many --mode=strict');
  has('520 low findings, then a call answered 500: the strict run fails, and says what was not kept', out, 'exit=1', 'QA policy (strict): FAILED', /finding\(s\) at or above "high" over the limit of 500 findings \(not kept\)/);
  lacks('…and is not reported as passed', out, 'QA policy (strict): passed');
  has('observe: the same run passes and says how many findings were not kept', await run('run many'), 'exit=0', 'findings over the limit not kept');
  // a failure over the limit that a known-issue entry explains is no candidate, as it is none below the limit
  cfg({ quality: { finalizeTimeoutMs: 700, suppressions: [{ id: 'K-1', ruleId: 'NET-5XX', path: '/api/boom', reason: 'known issue' }] } });
  has('control: a known issue over the limit fails nothing', await run('run many --mode=strict'), 'exit=0', 'QA policy (strict): passed');
  cfg({ quality: { finalizeTimeoutMs: 700 } });
  const s = await connect({ dir, config: { quality: { mode: 'strict' } } });
  await s.call('open', { url: `${base}/many?n=520`, fresh: true });
  out = await s.call('act', { steps: [{ do: 'expect_text', value: 'Ready', timeout: 20000 }, { do: 'click', target: 'Send' }, { do: 'expect_text', value: 'Sent' }] });
  has('interactive strict: the result that lost the finding fails the policy', out, /QA policy \(strict\): FAILED — .*over the limit of 500 findings \(not kept\)/);
  out = await s.call('act', { steps: [{ do: 'expect_text', value: 'Sent' }] });
  has('interactive strict: a later quiet result is judged on its own', out, 'QA policy (strict): passed');
  await s.close();
}

// ---------------------------------------------------------------- events the retention budget dropped
{
  cfg({ quality: { finalizeTimeoutMs: 700 }, capture: { maxEvents: 100 } });
  has('a finding whose events were dropped still fails the run', await run('run evictboom --mode=strict'), 'exit=1', 'NET-5XX POST /api/boom returned 500', /coverage partial \(\d+ events dropped\)/);
  has('dropped events of calls that were judged clean fail nothing, and are said', await run('run evictclean --mode=strict'), 'exit=0', /coverage partial \(\d+ events dropped\)/, 'QA policy (strict): passed');
}
srv.close(); srv.closeAllConnections?.();
process.exit(done() ? 1 : 0);
